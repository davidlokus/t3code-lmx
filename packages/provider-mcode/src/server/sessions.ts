import {
  ACP_REGISTRY_LEGACY_SESSION_CURSOR_MAX_LENGTH,
  ACP_REGISTRY_SESSION_CURSOR_MAX_LENGTH,
  AcpRegistryOperationError,
  type AcpRegistryListSessionsResult,
} from "@t3tools/contracts/acpRegistry";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { providerProbeEnvironment } from "@t3tools/provider-core/server/snapshotProbe";
import * as EffectAcpErrors from "effect-acp/errors";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { McodeSettings } from "../settings.ts";
import { makeMcodeAcpRuntime } from "./acpSupport.ts";
import { MCODE_CLIENT_CAPABILITIES_META } from "./adapter.ts";
import { runMcodeLogout } from "./auth.ts";
import { buildMcodeAcpArgs } from "./paths.ts";

const MANAGEMENT_TIMEOUT = Duration.seconds(25);
const MAX_LISTED_SESSIONS = 256;
const MAX_CONTINUATIONS = 16;
const CONTINUATION_TTL_MS = 10 * 60_000;
const CONTINUATION_PREFIX = "t3-mcode-sessions-";
const MAX_SESSION_ID_LENGTH = 1_024;
const MAX_SESSION_PATH_LENGTH = 4_096;
const MAX_SESSION_TITLE_LENGTH = 1_024;
const MAX_SESSION_UPDATED_AT_LENGTH = 128;
const MAX_ADDITIONAL_DIRECTORIES = 32;

function boundedOpaqueValue(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxLength ? trimmed : undefined;
}

function boundedNonBlankPath(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.trim().length > 0 && value.length <= maxLength ? value : undefined;
}

function boundedText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed.length <= maxLength ? trimmed : trimmed.slice(0, maxLength);
}

function mcodeSessionManagementEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...providerProbeEnvironment(environment),
    MCODE_DISABLE_TELEMETRY: "1",
    DO_NOT_TRACK: "1",
  };
}

function toListSessionsError(
  error: EffectAcpErrors.AcpError | AcpRegistryOperationError,
): AcpRegistryOperationError {
  if (error._tag === "AcpRegistryOperationError") return error;
  if (error._tag === "AcpRequestError") {
    if (error.code === -32601) {
      return new AcpRegistryOperationError({
        reason: "session_list_unsupported",
        message: "MiniMax Code does not advertise session listing.",
        cause: error,
      });
    }
    if (error.code === -32000) {
      return new AcpRegistryOperationError({
        reason: "authentication_failed",
        message: error.errorMessage || "Authentication required. Sign in to MiniMax Code first.",
        cause: error,
      });
    }
  }
  return new AcpRegistryOperationError({
    reason: "probe_failed",
    message:
      error instanceof Error && error.message.trim().length > 0
        ? error.message
        : "Could not list MiniMax Code sessions.",
    cause: error,
  });
}

export const listMcodeSessions = Effect.fn("McodeSessions.listSessions")(function* (input: {
  readonly settings: McodeSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly cursor?: string;
  readonly onCapabilities?: (
    nativeSessions: NonNullable<ServerProvider["nativeSessions"]>,
  ) => Effect.Effect<void>;
  readonly onAuthRejection?: (message: string) => Effect.Effect<void>;
}): Effect.fn.Return<
  AcpRegistryListSessionsResult,
  AcpRegistryOperationError,
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | Path.Path
> {
  const argsResult = buildMcodeAcpArgs(input.settings, input.environment);
  if (!argsResult.ok) {
    return yield* new AcpRegistryOperationError({
      reason: "probe_failed",
      message: argsResult.message,
    });
  }

  return yield* Effect.gen(function* () {
    const runtime = yield* makeMcodeAcpRuntime({
      settings: input.settings,
      environment: mcodeSessionManagementEnvironment(input.environment),
      cwd: input.cwd,
      clientInfo: { name: "t3-code-session-manager", version: "0.0.0" },
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        _meta: MCODE_CLIENT_CAPABILITIES_META,
      },
      authenticateOnAuthRequired: false,
    }).pipe(Effect.mapError(toListSessionsError));

    const reportAuthFailure = (error: AcpRegistryOperationError) =>
      error.reason === "authentication_failed" && input.onAuthRejection !== undefined
        ? input.onAuthRejection(error.message)
        : Effect.void;

    const initialized = yield* runtime
      .initialize()
      .pipe(Effect.mapError(toListSessionsError), Effect.tapError(reportAuthFailure));
    const negotiatedNativeSessions: NonNullable<ServerProvider["nativeSessions"]> = {
      canList: initialized.agentCapabilities?.sessionCapabilities?.list != null,
      canLoad: initialized.agentCapabilities?.loadSession === true,
      canResume: initialized.agentCapabilities?.sessionCapabilities?.resume != null,
    };
    if (input.onCapabilities !== undefined) {
      yield* input.onCapabilities(negotiatedNativeSessions);
    }

    const listed = yield* runtime
      .listSessions(input.cursor)
      .pipe(Effect.mapError(toListSessionsError), Effect.tapError(reportAuthFailure));

    if ((listed.nextCursor?.length ?? 0) > ACP_REGISTRY_SESSION_CURSOR_MAX_LENGTH) {
      return yield* new AcpRegistryOperationError({
        reason: "probe_failed",
        message: "MiniMax Code returned a session page cursor that is too long.",
      });
    }

    // Uncapped here: makeMcodeSessionManagement splits pages > 256 behind bounded continuations.
    const sessions = listed.sessions.flatMap((session) => {
      const sessionId = boundedOpaqueValue(session.sessionId, MAX_SESSION_ID_LENGTH);
      const cwd = boundedNonBlankPath(session.cwd, MAX_SESSION_PATH_LENGTH);
      if (sessionId === undefined || cwd === undefined) return [];
      return [
        {
          sessionId,
          cwd,
          additionalDirectories: (session.additionalDirectories ?? [])
            .flatMap((directory) => {
              const bounded = boundedNonBlankPath(directory, MAX_SESSION_PATH_LENGTH);
              return bounded === undefined ? [] : [bounded];
            })
            .slice(0, MAX_ADDITIONAL_DIRECTORIES),
          title:
            session.title === undefined || session.title === null
              ? null
              : boundedText(session.title, MAX_SESSION_TITLE_LENGTH) || null,
          updatedAt:
            session.updatedAt === undefined || session.updatedAt === null
              ? null
              : boundedText(session.updatedAt, MAX_SESSION_UPDATED_AT_LENGTH) || null,
          importedThreadId: null,
        },
      ];
    });

    const nextCursor = listed.nextCursor ?? null;
    const isLong =
      nextCursor !== null && nextCursor.length > ACP_REGISTRY_LEGACY_SESSION_CURSOR_MAX_LENGTH;

    return {
      sessions,
      nextCursor: isLong ? null : nextCursor,
      ...(isLong ? { longNextCursor: nextCursor } : {}),
      canLoad: negotiatedNativeSessions.canLoad,
      canResume: negotiatedNativeSessions.canResume,
      canDelete: false,
    } satisfies AcpRegistryListSessionsResult;
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: MANAGEMENT_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new AcpRegistryOperationError({
            reason: "probe_failed",
            message: "Listing MiniMax Code sessions timed out.",
          }),
        ),
    }),
  );
});

type SessionContinuation =
  | {
      readonly kind: "overflow";
      readonly cwd: string;
      readonly generation: number;
      readonly oauthFingerprint: string | null;
      readonly listed: AcpRegistryListSessionsResult;
      readonly expiresAt: number;
    }
  | {
      readonly kind: "agentCursor";
      readonly cwd: string;
      readonly generation: number;
      readonly oauthFingerprint: string | null;
      readonly agentCursor: string;
      readonly expiresAt: number;
    };

export const makeMcodeSessionManagement = Effect.fn("McodeSessions.makeManagement")(
  function* (options: {
    readonly settings: McodeSettings;
    readonly processEnv: NodeJS.ProcessEnv;
    readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
    readonly crypto: SecureRandom.SecureRandom["Service"];
    readonly fileSystem: FileSystem.FileSystem;
    readonly pathService: Path.Path;
    readonly onChanged: () => Effect.Effect<void>;
    readonly getAuthGeneration?: () => Effect.Effect<number>;
    readonly captureProbeContext?: () => Effect.Effect<{
      readonly generation: number;
      readonly oauthFingerprint: string | null;
    }>;
    readonly onCapabilities?: (
      nativeSessions: NonNullable<ServerProvider["nativeSessions"]>,
      context?: { readonly generation: number; readonly oauthFingerprint: string | null },
    ) => Effect.Effect<void>;
    readonly onAuthRejection?: (
      message: string,
      context?: { readonly generation: number; readonly oauthFingerprint: string | null },
    ) => Effect.Effect<void>;
  }): Effect.fn.Return<NonNullable<ProviderInstance["acpSessionManagement"]>> {
    const continuations = yield* Ref.make<ReadonlyMap<string, SessionContinuation>>(new Map());
    const unsupportedProviders = () =>
      Effect.fail(
        new AcpRegistryOperationError({
          reason: "providers_unsupported",
          message: "MiniMax Code provider settings are managed via `mcode provider`.",
        }),
      );

    return {
      listSessions: Effect.fn("McodeSessions.managementListSessions")(function* ({ cwd, cursor }) {
        const now = yield* Clock.currentTimeMillis;
        const readProbeContext = () =>
          options.captureProbeContext !== undefined
            ? options.captureProbeContext()
            : (options.getAuthGeneration === undefined
                ? Effect.succeed(0)
                : options.getAuthGeneration()
              ).pipe(Effect.map((generation) => ({ generation, oauthFingerprint: null })));

        const preContext = yield* readProbeContext();
        // Every cursor returned by managementListSessions is bound to both auth generation and
        // current OAuth fingerprint so external terminal account switches retire continuations immediately.
        const stored =
          cursor === undefined ? undefined : (yield* Ref.get(continuations)).get(cursor);
        if (
          cursor !== undefined &&
          (stored === undefined ||
            stored.cwd !== cwd ||
            stored.expiresAt <= now ||
            stored.generation !== preContext.generation ||
            stored.oauthFingerprint !== preContext.oauthFingerprint)
        ) {
          return yield* new AcpRegistryOperationError({
            reason: "probe_failed",
            message: "The MiniMax Code session list expired. List sessions again.",
          });
        }

        const cachedOverflow = stored?.kind === "overflow" ? stored : undefined;
        const upstreamCursor = stored?.kind === "agentCursor" ? stored.agentCursor : undefined;

        const listed =
          cachedOverflow?.listed ??
          (yield* listMcodeSessions({
            settings: options.settings,
            environment: options.processEnv,
            cwd,
            ...(upstreamCursor === undefined ? {} : { cursor: upstreamCursor }),
            ...(options.onCapabilities === undefined
              ? {}
              : {
                  onCapabilities: (caps) => options.onCapabilities!(caps, preContext),
                }),
            ...(options.onAuthRejection === undefined
              ? {}
              : {
                  onAuthRejection: (message) => options.onAuthRejection!(message, preContext),
                }),
          }).pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, options.spawner),
            Effect.provideService(SecureRandom.SecureRandom, options.crypto),
            Effect.provideService(FileSystem.FileSystem, options.fileSystem),
            Effect.provideService(Path.Path, options.pathService),
          ));

        const postContext = yield* readProbeContext();
        const expectedGeneration = stored?.generation ?? preContext.generation;
        const expectedFingerprint =
          stored !== undefined ? stored.oauthFingerprint : preContext.oauthFingerprint;
        if (
          postContext.generation !== expectedGeneration ||
          postContext.oauthFingerprint !== expectedFingerprint
        ) {
          return yield* new AcpRegistryOperationError({
            reason: "probe_failed",
            message: "MiniMax Code sign-in changed while listing sessions. List sessions again.",
          });
        }

        const storeContinuation = Effect.fnUntraced(function* (continuation: SessionContinuation) {
          const token = `${CONTINUATION_PREFIX}${yield* options.crypto.uuidV4()}`;
          yield* Ref.update(continuations, (current) => {
            const live = [...current].filter(
              ([, entry]) =>
                entry.expiresAt > now &&
                entry.generation === expectedGeneration &&
                entry.oauthFingerprint === expectedFingerprint,
            );
            return new Map([...live.slice(-(MAX_CONTINUATIONS - 1)), [token, continuation]]);
          });
          return token;
        });

        if (listed.sessions.length > MAX_LISTED_SESSIONS) {
          const token = yield* storeContinuation({
            kind: "overflow",
            cwd,
            generation: expectedGeneration,
            oauthFingerprint: expectedFingerprint,
            listed: { ...listed, sessions: listed.sessions.slice(MAX_LISTED_SESSIONS) },
            expiresAt: now + CONTINUATION_TTL_MS,
          });
          const { longNextCursor: _agentCursor, ...head } = listed;
          return {
            ...head,
            sessions: listed.sessions.slice(0, MAX_LISTED_SESSIONS),
            nextCursor: token,
          };
        }

        const rawAgentCursor = listed.longNextCursor ?? listed.nextCursor;
        if (rawAgentCursor === null) return listed;

        const token = yield* storeContinuation({
          kind: "agentCursor",
          cwd,
          generation: expectedGeneration,
          oauthFingerprint: expectedFingerprint,
          agentCursor: rawAgentCursor,
          expiresAt: now + CONTINUATION_TTL_MS,
        });
        const { longNextCursor: _droppedLong, ...rest } = listed;
        return { ...rest, nextCursor: token };
      }),
      logout: () =>
        runMcodeLogout({
          settings: options.settings,
          processEnv: options.processEnv,
        }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, options.spawner),
          Effect.provideService(FileSystem.FileSystem, options.fileSystem),
          Effect.provideService(Path.Path, options.pathService),
          Effect.flatMap((result) =>
            result.ok
              ? Ref.set(continuations, new Map()).pipe(Effect.andThen(options.onChanged()))
              : Effect.fail(
                  new AcpRegistryOperationError({
                    reason: "logout_failed",
                    message: result.message,
                  }),
                ),
          ),
        ),
      deleteSession: () =>
        Effect.fail(
          new AcpRegistryOperationError({
            reason: "session_delete_unsupported",
            message: "MiniMax Code does not advertise ACP session deletion.",
          }),
        ),
      listProviders: unsupportedProviders,
      setProvider: unsupportedProviders,
      disableProvider: unsupportedProviders,
    };
  },
);
