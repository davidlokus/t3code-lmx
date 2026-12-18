import { ProviderDriverKind, type ServerProvider, TextGenerationError } from "@t3tools/contracts";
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
import {
  mergeMcodeProviderModels,
  parseMcodeLiveConfiguration,
  partitionMcodeAvailableCommands,
} from "./modelCatalog.ts";
import { buildMcodeAcpArgs, resolveMcodeDataDir, sanitizeMcodeEnvironment } from "./paths.ts";
import {
  buildInitialMcodeProviderSnapshot,
  checkMcodeProviderStatus,
  EMPTY_MCODE_LIVE_CATALOG,
  type McodeLiveCatalogState,
  readMcodeOAuthFingerprint,
  refreshMcodeProviderCatalog,
} from "./status.ts";

const DRIVER_KIND = ProviderDriverKind.make("mcode");
const decodeMcodeSettings = Schema.decodeSync(McodeSettings);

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
  const { modelsIncomplete: _oldIncomplete, ...currentWithoutIncomplete } = current;
  const baseUpdated: ServerProvider = {
    ...currentWithoutIncomplete,
    ...(hasAuthoritativeCatalog ? {} : { modelsIncomplete: true }),
    models: nextModels,
    ...(liveState.slashCommands !== undefined
      ? { slashCommands: [...liveState.slashCommands] }
      : {}),
    ...(liveState.skills !== undefined ? { skills: [...liveState.skills] } : {}),
  };
  if (liveState.authRejection !== undefined && current.enabled) {
    return {
      ...baseUpdated,
      status: "error",
      auth: { status: "unauthenticated" },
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

export const McodeDriver: ProviderDriver<McodeSettings, McodeDriverEnv> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "MiniMax Code",
    supportsMultipleInstances: true,
  },
  configSchema: McodeSettings,
  defaultConfig: (): McodeSettings => decodeMcodeSettings({}),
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
    const liveUpdates = yield* Queue.sliding<void, Cause.Done>(1);
    yield* Effect.addFinalizer(() => Queue.end(liveUpdates));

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
        // Clear any stale ACP auth rejection once a passive probe observes fresh valid credentials,
        // so the subsequent enrichment generation does not re-apply the retired rejection.
        Effect.tap((draft) =>
          draft.auth.status === "authenticated"
            ? Ref.update(liveCatalogRef, (previous) => {
                if (previous.authRejection === undefined) return previous;
                const { authRejection: _cleared, ...rest } = previous;
                return rest;
              })
            : Effect.void,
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

    const refreshModels = Effect.fn("McodeDriver.refreshModels")(function* () {
      const outcome = yield* refreshMcodeProviderCatalog(effectiveConfig, processEnv).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(SecureRandom.SecureRandom, crypto),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, pathService),
      );
      if (!outcome.ok) {
        if (outcome.unauthenticated) {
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
          yield* Ref.update(liveCatalogRef, (previous) => ({
            ...previous,
            models: [],
            hasAuthoritativeCatalog: false,
            currentModelId: undefined,
            authRejection: { oauthFingerprint, message: outcome.message },
          }));
          // Publish immediately because ws.ts skips refreshInstance when refreshModels fails.
          yield* Queue.offer(liveUpdates, undefined).pipe(Effect.ignore);
          yield* Effect.yieldNow;
        }
        return yield* new ProviderDriverError({
          driver: DRIVER_KIND,
          instanceId,
          detail: outcome.message,
        });
      }
      yield* Ref.update(liveCatalogRef, (previous) => {
        const { authRejection: _cleared, ...rest } = previous;
        if (outcome.models.length === 0) {
          return rest;
        }
        return {
          ...rest,
          currentModelId: outcome.currentModelId,
          models: outcome.models,
          hasAuthoritativeCatalog: true,
        };
      });
      yield* Queue.offer(liveUpdates, undefined).pipe(Effect.ignore);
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
      ...(enabled ? { refreshModels } : {}),
    } satisfies ProviderInstance;
  }),
};
