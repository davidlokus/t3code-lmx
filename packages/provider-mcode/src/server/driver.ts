import { TextGenerationError } from "@t3tools/contracts/git";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import type * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { McodeSettings } from "../settings.ts";
import { makeMcodeAdapterDriver, type McodeAdapterDriverEnv } from "./adapter.ts";
import { makeMcodeAuth } from "./auth.ts";
import {
  mergeMcodeProviderModels,
  parseMcodeLiveConfiguration,
  partitionMcodeAvailableCommands,
} from "./modelCatalog.ts";
import {
  buildMcodeAcpArgs,
  resolveCanonicalMcodePath,
  resolveMcodeDataDir,
  sanitizeMcodeEnvironment,
} from "./paths.ts";
import { makeMcodeSessionManagement } from "./sessions.ts";
import {
  buildInitialMcodeProviderSnapshot,
  checkMcodeProviderStatus,
  DEFAULT_MCODE_NATIVE_SESSIONS,
  EMPTY_MCODE_LIVE_CATALOG,
  type McodeLiveCatalogState,
  readMcodeOAuthFingerprint,
  refreshMcodeProviderCatalog,
} from "./status.ts";
import { mcodeUsageReader, type McodeUsageReaderEnv } from "./usage.ts";

const DRIVER_KIND = ProviderDriverKind.make("mcode");
const decodeMcodeSettings = Schema.decodeSync(McodeSettings);

// Coordinates auth refreshes across sibling MiniMax Code instances sharing one canonical data dir.
const siblingAuthRefreshersByKey = new Map<string, Set<() => Effect.Effect<void>>>();

const MAINTENANCE = makeManualOnlyProviderMaintenanceCapabilities({
  provider: DRIVER_KIND,
  packageName: null,
  manualCommand: "mcode update",
});

const unsupportedTextGeneration: ProviderTextGeneration = (() => {
  const unsupported = (operation: string) =>
    Effect.fail(
      new TextGenerationError({
        operation,
        detail: "MiniMax Code does not provide application text generation.",
      }),
    );
  return {
    generateCommitMessage: () => unsupported("generateCommitMessage"),
    generatePrContent: () => unsupported("generatePrContent"),
    generateBranchName: () => unsupported("generateBranchName"),
    generateThreadTitle: () => unsupported("generateThreadTitle"),
    generateReviewGuide: () => unsupported("generateReviewGuide"),
    generateTranscriptionPostProcessing: () => unsupported("generateTranscriptionPostProcessing"),
  };
})();

function applyMcodeLiveCatalogState(
  current: ServerProvider,
  liveState: McodeLiveCatalogState,
  customModels: McodeSettings["customModels"],
): ServerProvider {
  const hasAuthoritativeCatalog = liveState.hasAuthoritativeCatalog === true;
  const nextModels = mergeMcodeProviderModels({
    liveModels: liveState.models,
    ...(hasAuthoritativeCatalog
      ? {}
      : {
          passiveModels: current.models.filter(
            (model) => !model.isCustom && model.slug !== "default",
          ),
        }),
    customModels,
    currentModelId: liveState.currentModelId,
  });
  const {
    modelsIncomplete: _oldIncomplete,
    nativeSessions: _oldNativeSessions,
    ...currentBase
  } = current;
  const nativeSessions =
    current.enabled && current.installed && current.auth.status === "authenticated"
      ? (liveState.nativeSessions ?? current.nativeSessions ?? DEFAULT_MCODE_NATIVE_SESSIONS)
      : undefined;
  const baseUpdated: ServerProvider = {
    ...currentBase,
    ...(hasAuthoritativeCatalog ? {} : { modelsIncomplete: true }),
    ...(nativeSessions === undefined ? {} : { nativeSessions }),
    models: nextModels,
    ...(liveState.slashCommands !== undefined
      ? { slashCommands: [...liveState.slashCommands] }
      : {}),
    ...(liveState.skills !== undefined ? { skills: [...liveState.skills] } : {}),
  };
  if (liveState.authRejection !== undefined && current.enabled) {
    const { nativeSessions: _droppedNativeSessions, ...unauthenticatedBase } = baseUpdated;
    return {
      ...unauthenticatedBase,
      status: "error",
      auth: { status: "unauthenticated", canLogout: false },
      message: liveState.authRejection.message,
    };
  }
  return baseUpdated;
}

export type McodeDriverEnv =
  | McodeAdapterDriverEnv
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | Path.Path
  | ProviderHost.ProviderHost;

export const McodeDriver: ProviderDriver<McodeSettings, McodeDriverEnv, McodeUsageReaderEnv> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "MiniMax Code",
    supportsMultipleInstances: true,
  },
  configSchema: McodeSettings,
  defaultConfig: (): McodeSettings => decodeMcodeSettings({}),
  usage: mcodeUsageReader,
  create: Effect.fn("McodeDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const crypto = yield* SecureRandom.SecureRandom;
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    const effectiveConfig = {
      ...config,
      enabled,
      binaryPath: expandHomePath(config.binaryPath, yield* HostProcess.HomeDirectory),
    } satisfies McodeSettings;
    const processEnv = yield* sanitizeMcodeEnvironment(
      environment,
      yield* HostProcess.Environment,
      effectiveConfig,
    );
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER_KIND,
      instanceId,
    });
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: DRIVER_KIND,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });

    // Instance-scoped live cache so multiple profiles never bleed models or commands across instances.
    const liveCatalogRef = yield* Ref.make<McodeLiveCatalogState>(EMPTY_MCODE_LIVE_CATALOG);
    const authGenerationRef = yield* Ref.make(0);
    const observedAuthIdentityRef = yield* Ref.make<string | null>(null);
    const liveUpdates = yield* Queue.sliding<void, Cause.Done>(1);
    yield* Effect.addFinalizer(() => Queue.end(liveUpdates));

    const readCurrentOAuthFingerprint = () => {
      const args = buildMcodeAcpArgs(effectiveConfig, processEnv);
      if (!args.ok) return Effect.succeed<string | null>(null);
      return resolveMcodeDataDir(args.profile, { environment: processEnv }).pipe(
        Effect.flatMap(readMcodeOAuthFingerprint),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, pathService),
      );
    };

    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<McodeSettings>>({
      resolveMaintenance: () => Effect.succeed(MAINTENANCE),
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (settings) =>
        buildInitialMcodeProviderSnapshot(settings.provider).pipe(Effect.map(stampIdentity)),
      checkProvider: checkMcodeProviderStatus(
        effectiveConfig,
        processEnv,
        Ref.get(liveCatalogRef),
      ).pipe(
        // Clear stale ACP auth rejections, advance authGeneration ONLY when credentials actually
        // changed (including external terminal `mcode logout`/`mcode login`), and stamp an opaque
        // generation revision onto `auth.profileId` so Settings resets stale session rows on switch.
        Effect.flatMap(
          Effect.fn("McodeDriver.reconcileObservedAuth")(function* (draft) {
            const oauthFingerprint = yield* readCurrentOAuthFingerprint();
            const nextIdentity = `${draft.auth.status}\0${draft.auth.type ?? ""}\0${draft.auth.label ?? ""}\0${oauthFingerprint ?? ""}`;
            const identityChanged = yield* Ref.modify(observedAuthIdentityRef, (previous) => [
              previous !== null && previous !== nextIdentity,
              nextIdentity,
            ]);
            const clearedRejection =
              draft.auth.status === "authenticated"
                ? yield* Ref.modify(liveCatalogRef, (previous) => {
                    if (previous.authRejection === undefined) return [false, previous] as const;
                    const { authRejection: _cleared, ...rest } = previous;
                    return [true, rest] as const;
                  })
                : false;
            const generation =
              identityChanged || clearedRejection
                ? yield* Ref.updateAndGet(authGenerationRef, (gen) => gen + 1)
                : yield* Ref.get(authGenerationRef);
            return {
              ...draft,
              auth: { ...draft.auth, profileId: `mcode-g${generation}` },
            };
          }),
        ),
        Effect.map(stampIdentity),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, pathService),
      ),
      enrichSnapshot: ({ getSnapshot, publishSnapshot, signalEnriched }) => {
        const publishCurrentLiveState = Effect.gen(function* () {
          const current = yield* getSnapshot;
          const liveState = yield* Ref.get(liveCatalogRef);
          const next = applyMcodeLiveCatalogState(current, liveState, effectiveConfig.customModels);
          if (!Equal.equals(current, next)) {
            yield* publishSnapshot(next);
          }
        });
        // Seed every new enrichment generation from current live state before watching future updates
        // so live session data observed during an in-flight passive probe is never lost.
        return publishCurrentLiveState.pipe(
          Effect.andThen(signalEnriched),
          Effect.andThen(
            Stream.fromQueue(liveUpdates).pipe(Stream.runForEach(() => publishCurrentLiveState)),
          ),
        );
      },
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Failed to build MiniMax Code snapshot.",
            cause,
          }),
      ),
    );

    const orchestrationAdapter = yield* makeMcodeAdapterDriver({
      onSessionConfigurationUpdate: Effect.fn("McodeDriver.onSessionConfigurationUpdate")(
        function* (configOptions, _modeState, modelState, options) {
          const parsed = parseMcodeLiveConfiguration(configOptions, modelState);
          if (parsed === undefined) return options?.lastCatalogKey ?? null;
          if (options?.lastCatalogKey === parsed.catalogKey) return parsed.catalogKey;
          yield* Ref.update(liveCatalogRef, (previous) => {
            const { authRejection: _cleared, ...rest } = previous;
            return {
              ...rest,
              currentModelId: parsed.currentModelId,
              models: parsed.models,
              hasAuthoritativeCatalog: true,
            };
          });
          yield* Queue.offer(liveUpdates, undefined).pipe(Effect.ignore);
          return parsed.catalogKey;
        },
      ),
      onAvailableCommandsUpdate: Effect.fn("McodeDriver.onAvailableCommandsUpdate")(
        function* (commands) {
          const partitioned = partitionMcodeAvailableCommands(commands);
          yield* Ref.update(liveCatalogRef, (previous) => ({
            ...previous,
            slashCommands: partitioned.slashCommands,
            skills: partitioned.skills,
          }));
          yield* Queue.offer(liveUpdates, undefined).pipe(Effect.ignore);
        },
      ),
    })
      .create({
        instanceId,
        displayName,
        accentColor,
        environment,
        enabled,
        config: effectiveConfig,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER_KIND,
              instanceId,
              detail: "Failed to build MiniMax Code orchestration adapter.",
              cause,
            }),
        ),
      );

    const captureAuthProbeContext = Effect.fn("McodeDriver.captureAuthProbeContext")(function* () {
      const argsResult = buildMcodeAcpArgs(effectiveConfig, processEnv);
      const dataDir = argsResult.ok
        ? yield* resolveMcodeDataDir(argsResult.profile, { environment: processEnv }).pipe(
            Effect.provideService(Path.Path, pathService),
          )
        : null;
      const oauthFingerprint = yield* readMcodeOAuthFingerprint(dataDir).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, pathService),
      );
      // Read generation AFTER filesystem stat so any invalidation that landed during the stat
      // is reflected in the returned probe context.
      const generation = yield* Ref.get(authGenerationRef);
      return { generation, oauthFingerprint };
    });

    const recordAuthRejection = Effect.fn("McodeDriver.recordAuthRejection")(function* (
      message: string,
      probeContext?: { readonly generation: number; readonly oauthFingerprint: string | null },
    ) {
      const context = probeContext ?? (yield* captureAuthProbeContext());
      // Discard rejections from a superseded auth generation so an in-flight probe cannot
      // attach its failure to newly signed-in credentials.
      if ((yield* Ref.get(authGenerationRef)) !== context.generation) return;
      yield* Ref.update(liveCatalogRef, (previous) => ({
        ...previous,
        models: [],
        hasAuthoritativeCatalog: false,
        currentModelId: undefined,
        nativeSessions: undefined,
        authRejection: { oauthFingerprint: context.oauthFingerprint, message },
      }));
      yield* Queue.offer(liveUpdates, undefined).pipe(Effect.ignore);
      yield* Effect.yieldNow;
    });

    const refreshModels = Effect.fn("McodeDriver.refreshModels")(function* () {
      const probeContext = yield* captureAuthProbeContext();
      const outcome = yield* refreshMcodeProviderCatalog(effectiveConfig, processEnv).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(SecureRandom.SecureRandom, crypto),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, pathService),
      );
      if (!outcome.ok) {
        if (outcome.unauthenticated) {
          // Publish immediately because ws.ts skips refreshInstance when refreshModels fails.
          yield* recordAuthRejection(outcome.message, probeContext);
        }
        return yield* new ProviderDriverError({
          driver: DRIVER_KIND,
          instanceId,
          detail: outcome.message,
        });
      }
      if ((yield* Ref.get(authGenerationRef)) !== probeContext.generation) return;
      yield* Ref.update(liveCatalogRef, (previous) => {
        const { authRejection: _cleared, ...rest } = previous;
        const withSessions = { ...rest, nativeSessions: outcome.nativeSessions };
        if (outcome.models.length === 0) {
          return withSessions;
        }
        return {
          ...withSessions,
          currentModelId: outcome.currentModelId,
          models: outcome.models,
          hasAuthoritativeCatalog: true,
        };
      });
      yield* Queue.offer(liveUpdates, undefined).pipe(Effect.ignore);
    });

    const initialArgsResult = buildMcodeAcpArgs(effectiveConfig, processEnv);
    const initialDataDir = initialArgsResult.ok
      ? yield* resolveMcodeDataDir(initialArgsResult.profile, { environment: processEnv })
      : null;
    const siblingBindingKey =
      initialDataDir === null ? null : yield* resolveCanonicalMcodePath(initialDataDir);

    const invalidateLocalAuthState = () =>
      Ref.update(authGenerationRef, (gen) => gen + 1).pipe(
        Effect.andThen(Ref.set(liveCatalogRef, EMPTY_MCODE_LIVE_CATALOG)),
        Effect.andThen(Queue.offer(liveUpdates, undefined).pipe(Effect.ignore)),
      );

    const resetLocalStateAndRefresh = () =>
      invalidateLocalAuthState().pipe(Effect.andThen(snapshot.refresh.pipe(Effect.asVoid)));

    if (siblingBindingKey !== null) {
      const group = siblingAuthRefreshersByKey.get(siblingBindingKey) ?? new Set();
      group.add(resetLocalStateAndRefresh);
      siblingAuthRefreshersByKey.set(siblingBindingKey, group);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          group.delete(resetLocalStateAndRefresh);
          if (group.size === 0) siblingAuthRefreshersByKey.delete(siblingBindingKey);
        }),
      );
    }

    const resetLiveStateAndRefresh = () => {
      const targets =
        siblingBindingKey === null
          ? [resetLocalStateAndRefresh]
          : [...(siblingAuthRefreshersByKey.get(siblingBindingKey) ?? [resetLocalStateAndRefresh])];
      return Effect.forEach(targets, (refresh) => refresh(), {
        concurrency: "unbounded",
        discard: true,
      });
    };

    const auth = yield* makeMcodeAuth({
      instanceId,
      enabled,
      settings: effectiveConfig,
      processEnv,
      canLogout: () =>
        snapshot.getSnapshot.pipe(Effect.map((current) => current.auth.canLogout === true)),
      onInvalidate: resetLocalStateAndRefresh,
      onChanged: resetLiveStateAndRefresh,
    });

    const acpSessionManagement = yield* makeMcodeSessionManagement({
      settings: effectiveConfig,
      processEnv,
      spawner,
      crypto,
      fileSystem,
      pathService,
      onChanged: resetLiveStateAndRefresh,
      getAuthGeneration: () => Ref.get(authGenerationRef),
      captureProbeContext: captureAuthProbeContext,
      onCapabilities: Effect.fn("McodeDriver.onSessionCapabilities")(
        function* (nativeSessions, probeContext) {
          if (
            probeContext !== undefined &&
            (yield* Ref.get(authGenerationRef)) !== probeContext.generation
          ) {
            return;
          }
          yield* Ref.update(liveCatalogRef, (previous) => ({ ...previous, nativeSessions }));
          yield* Queue.offer(liveUpdates, undefined).pipe(Effect.ignore);
        },
      ),
      onAuthRejection: recordAuthRejection,
    });

    return {
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      orchestrationAdapter,
      textGeneration: unsupportedTextGeneration,
      auth,
      acpSessionManagement,
      ...(enabled ? { refreshModels } : {}),
    } satisfies ProviderInstance;
  }),
};
