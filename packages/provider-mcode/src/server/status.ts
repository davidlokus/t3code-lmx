import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type {
  ServerProvider,
  ServerProviderAuth,
  ServerProviderModel,
  ServerProviderSkill,
  ServerProviderSlashCommand,
} from "@t3tools/contracts/server";
import {
  AUTH_PROBE_TIMEOUT_MS,
  buildServerProvider,
  COMPACT_SLASH_COMMAND,
  isCommandMissingCause,
  parseCliVersionResult,
  type ProviderProbeResult,
  providerProbeEnvironment,
  resolveProviderProbeTimeoutMs,
  type ServerProviderDraft,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { McodeApiKeyRegion, McodeSettings } from "../settings.ts";
import { makeMcodeAcpRuntime, MCODE_SUPPORTED_RUNTIME_MODES } from "./acpSupport.ts";
import { MCODE_CLIENT_CAPABILITIES_META } from "./adapter.ts";
import {
  mergeMcodeProviderModels,
  parseMcodeLiveConfiguration,
  parseMcodeProviderListJson,
  type ParsedMcodeProviderList,
} from "./modelCatalog.ts";
import {
  buildMcodeAcpArgs,
  buildMcodeProfileCliArgs,
  resolveMcodeAuthMethodId,
  resolveMcodeDataDir,
  resolveMcodeExecutable,
} from "./paths.ts";

const MCODE_DRIVER_KIND = ProviderDriverKind.make("mcode");
const VERSION_PROBE_TIMEOUT_MS = 10_000;
const REFRESH_MODELS_TIMEOUT = Duration.seconds(25);
const MCODE_OAUTH_REGIONS = ["cn", "global", "en"] as const;

const MCODE_PRESENTATION = {
  displayName: "MiniMax Code",
  showInteractionModeToggle: true,
  reportsContextWindow: true,
  supportedRuntimeModes: MCODE_SUPPORTED_RUNTIME_MODES,
  supportsConversationRollback: false,
} as const;

export const DEFAULT_MCODE_NATIVE_SESSIONS = {
  canList: true,
  canLoad: true,
  canResume: true,
} as const satisfies NonNullable<ServerProvider["nativeSessions"]>;

const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);

export interface McodeLiveCatalogState {
  readonly currentModelId?: string | undefined;
  readonly models: ReadonlyArray<ServerProviderModel>;
  /** True once a live ACP session or explicit `refreshModels` returned the full managed + custom catalog. */
  readonly hasAuthoritativeCatalog?: boolean;
  readonly slashCommands?: ReadonlyArray<ServerProviderSlashCommand>;
  readonly skills?: ReadonlyArray<ServerProviderSkill>;
  readonly nativeSessions?: ServerProvider["nativeSessions"];
  /**
   * When an explicit ACP handshake failed with `-32000`, stores the OAuth file fingerprint seen at
   * rejection time so passive probes only preserve rejection until credentials change on disk.
   */
  readonly authRejection?: {
    readonly oauthFingerprint: string | null;
    readonly message: string;
  };
}

export const EMPTY_MCODE_LIVE_CATALOG: McodeLiveCatalogState = {
  models: [],
};

function mcodePassiveProbeEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...providerProbeEnvironment(environment),
    MCODE_DISABLE_TELEMETRY: "1",
    DO_NOT_TRACK: "1",
  };
}

function buildMcodeSnapshot(input: {
  readonly settings: McodeSettings;
  readonly checkedAt: string;
  readonly probe: ProviderProbeResult;
  readonly liveState?: McodeLiveCatalogState;
  readonly passiveModels?: ReadonlyArray<ServerProviderModel>;
  readonly canAuthenticate?: boolean;
  readonly validLaunchArgs?: boolean;
}): ServerProviderDraft {
  const hasAuthoritativeCatalog = input.liveState?.hasAuthoritativeCatalog === true;
  const canUseNativeSessions =
    input.settings.enabled &&
    input.probe.installed &&
    input.validLaunchArgs === true &&
    input.probe.auth.status === "authenticated";
  const nativeSessions = canUseNativeSessions
    ? (input.liveState?.nativeSessions ?? DEFAULT_MCODE_NATIVE_SESSIONS)
    : undefined;
  const draft = buildServerProvider({
    driver: MCODE_DRIVER_KIND,
    presentation: MCODE_PRESENTATION,
    enabled: input.settings.enabled,
    checkedAt: input.checkedAt,
    models: mergeMcodeProviderModels({
      ...(input.liveState?.models !== undefined ? { liveModels: input.liveState.models } : {}),
      ...(!hasAuthoritativeCatalog && input.passiveModels !== undefined
        ? { passiveModels: input.passiveModels }
        : {}),
      customModels: input.settings.customModels,
      currentModelId: input.liveState?.currentModelId,
    }),
    slashCommands: input.liveState?.slashCommands ?? [COMPACT_SLASH_COMMAND],
    skills: input.liveState?.skills ?? [],
    probe: input.probe,
  });
  return {
    ...draft,
    setup: { canInstall: false, canAuthenticate: input.canAuthenticate === true },
    ...(hasAuthoritativeCatalog ? {} : { modelsIncomplete: true }),
    ...(nativeSessions === undefined ? {} : { nativeSessions }),
  };
}

export const buildInitialMcodeProviderSnapshot = Effect.fn(
  "McodeProvider.buildInitialMcodeProviderSnapshot",
)(function* (settings: McodeSettings): Effect.fn.Return<ServerProviderDraft> {
  const now = yield* DateTime.now;
  return buildMcodeSnapshot({
    settings,
    checkedAt: DateTime.formatIso(now),
    probe: {
      installed: settings.enabled,
      version: null,
      status: "warning",
      auth: { status: "unknown", canLogout: false },
      message: settings.enabled
        ? "Checking MiniMax Code CLI availability..."
        : "MiniMax Code is disabled in T3 Code settings.",
    },
  });
});

/**
 * Checks for a non-empty OAuth auth file in the profile's MiniMax data directory and returns
 * a metadata fingerprint (`mtimeMs:size`) without reading secret contents. Follows symlinks via
 * `fs.stat` and fails closed on broken symlinks.
 */
export const readMcodeOAuthFingerprint = Effect.fn("McodeProvider.readOAuthFingerprint")(function* (
  dataDir: string | null,
): Effect.fn.Return<string | null, never, FileSystem.FileSystem | Path.Path> {
  if (dataDir === null) return null;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const candidates = [
    ...MCODE_OAUTH_REGIONS.map((region) =>
      path.join(dataDir, "auth", "prod", region, "mcode-public", "auth.json"),
    ),
    path.join(dataDir, "auth", "prod", "mcode-public", "auth.json"),
  ];
  for (const candidate of candidates) {
    const stat = yield* fs.stat(candidate).pipe(Effect.option);
    if (Option.isSome(stat) && stat.value.type === "File" && Number(stat.value.size) > 0) {
      const mtimeMs = Option.isSome(stat.value.mtime) ? stat.value.mtime.value.getTime() : 0;
      return `${candidate}:${mtimeMs}:${String(stat.value.size)}`;
    }
  }
  return null;
});

export interface ResolvedMcodePassiveAuth {
  readonly auth: ServerProviderAuth;
  /** True when an instance-configured API key + region is ready to authenticate via ACP `authenticate`. */
  readonly pendingApiKeySignIn: boolean;
}

/**
 * Derives passive authentication status from `mcode provider list --json` and symlink-following
 * OAuth file presence without invoking `session/new` or reading secrets.
 * Bare `MCODE_PROVIDER_API_KEY` env presence never implies authenticated until `mcode` persists it.
 */
export function resolveMcodePassiveAuth(input: {
  readonly environment: NodeJS.ProcessEnv;
  readonly apiKeyRegion?: McodeApiKeyRegion;
  readonly parsedList: ParsedMcodeProviderList | undefined;
  readonly oauthFingerprint: string | null;
  readonly authRejection?: McodeLiveCatalogState["authRejection"];
}): ResolvedMcodePassiveAuth {
  const hasOAuthFile = input.oauthFingerprint !== null;
  const hasConfiguredApiKeyAuth =
    resolveMcodeAuthMethodId(input.apiKeyRegion, input.environment) !== undefined;
  const rejectionStillCurrent =
    input.authRejection !== undefined &&
    input.authRejection.oauthFingerprint === input.oauthFingerprint;

  const providers = input.parsedList?.providers;
  if (providers !== undefined) {
    const activeProvider = providers.find((provider) => provider.active === true);
    if (activeProvider !== undefined) {
      if (activeProvider.kind === "minimax-api-key" || activeProvider.kind === "custom") {
        if (activeProvider.hasApiKey === true) {
          return {
            auth: {
              status: "authenticated",
              type: "api_key",
              label: activeProvider.name.trim() || "MiniMax API key",
              canLogout: false,
            },
            pendingApiKeySignIn: false,
          };
        }
        if (hasConfiguredApiKeyAuth) {
          return {
            auth: {
              status: "unknown",
              type: "api_key",
              label: "MiniMax API key",
              canLogout: false,
            },
            pendingApiKeySignIn: true,
          };
        }
        return {
          auth: { status: "unauthenticated", canLogout: false },
          pendingApiKeySignIn: false,
        };
      }

      if (activeProvider.kind === "minimax-oauth") {
        if (hasOAuthFile && !rejectionStillCurrent) {
          return {
            auth: {
              status: "authenticated",
              type: "oauth",
              label: "MiniMax account",
              canLogout: !hasConfiguredApiKeyAuth,
            },
            pendingApiKeySignIn: false,
          };
        }
        if (hasConfiguredApiKeyAuth) {
          return {
            auth: {
              status: "unknown",
              type: "api_key",
              label: "MiniMax API key",
              canLogout: false,
            },
            pendingApiKeySignIn: true,
          };
        }
        return {
          auth: { status: "unauthenticated", canLogout: false },
          pendingApiKeySignIn: false,
        };
      }
    }

    const configuredApiKeyProvider = providers.find(
      (provider) => provider.enabled !== false && provider.hasApiKey === true,
    );
    if (configuredApiKeyProvider !== undefined) {
      return {
        auth: {
          status: "authenticated",
          type: "api_key",
          label: configuredApiKeyProvider.name.trim() || "MiniMax API key",
          canLogout: false,
        },
        pendingApiKeySignIn: false,
      };
    }
    if (hasOAuthFile && !rejectionStillCurrent) {
      return {
        auth: {
          status: "authenticated",
          type: "oauth",
          label: "MiniMax account",
          canLogout: !hasConfiguredApiKeyAuth,
        },
        pendingApiKeySignIn: false,
      };
    }
    if (hasConfiguredApiKeyAuth) {
      return {
        auth: { status: "unknown", type: "api_key", label: "MiniMax API key", canLogout: false },
        pendingApiKeySignIn: true,
      };
    }
    return {
      auth: { status: "unauthenticated", canLogout: false },
      pendingApiKeySignIn: false,
    };
  }

  if (hasOAuthFile && !rejectionStillCurrent) {
    return {
      auth: {
        status: "authenticated",
        type: "oauth",
        label: "MiniMax account",
        canLogout: !hasConfiguredApiKeyAuth,
      },
      pendingApiKeySignIn: false,
    };
  }
  if (hasConfiguredApiKeyAuth) {
    return {
      auth: { status: "unknown", type: "api_key", label: "MiniMax API key", canLogout: false },
      pendingApiKeySignIn: true,
    };
  }
  if (rejectionStillCurrent) {
    return {
      auth: { status: "unauthenticated", canLogout: false },
      pendingApiKeySignIn: false,
    };
  }
  return { auth: { status: "unknown", canLogout: false }, pendingApiKeySignIn: false };
}

const runMcodeCli = Effect.fn("McodeProvider.runMcodeCli")(function* (
  executable: string,
  args: ReadonlyArray<string>,
  environment: NodeJS.ProcessEnv,
) {
  const spawnCommand = yield* resolveSpawnCommand(executable, args, { env: environment });
  return yield* spawnAndCollect(
    executable,
    ChildProcess.make(spawnCommand.command, spawnCommand.args, {
      env: environment,
      shell: spawnCommand.shell,
    }),
  );
});

export const checkMcodeProviderStatus = Effect.fn("checkMcodeProviderStatus")(function* (
  settings: McodeSettings,
  environment: NodeJS.ProcessEnv,
  readLiveState:
    | McodeLiveCatalogState
    | Effect.Effect<McodeLiveCatalogState> = EMPTY_MCODE_LIVE_CATALOG,
): Effect.fn.Return<
  ServerProviderDraft,
  never,
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
> {
  const getLiveState = Effect.isEffect(readLiveState)
    ? readLiveState
    : Effect.succeed(readLiveState);
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  if (!settings.enabled) {
    return buildMcodeSnapshot({
      settings,
      checkedAt,
      liveState: yield* getLiveState,
      probe: {
        installed: false,
        version: null,
        status: "warning",
        auth: { status: "unknown", canLogout: false },
        message: "MiniMax Code is disabled in T3 Code settings.",
      },
    });
  }

  const argsResult = buildMcodeAcpArgs(settings, environment);
  if (!argsResult.ok) {
    return buildMcodeSnapshot({
      settings,
      checkedAt,
      liveState: yield* getLiveState,
      probe: {
        installed: true,
        version: null,
        status: "error",
        auth: { status: "unknown", canLogout: false },
        message: argsResult.message,
      },
    });
  }

  const probeEnvironment = mcodePassiveProbeEnvironment(environment);
  const executable = yield* resolveMcodeExecutable(settings.binaryPath, {
    environment: probeEnvironment,
  });

  const versionResult = yield* runMcodeCli(executable, ["--version"], probeEnvironment).pipe(
    Effect.timeoutOption(
      resolveProviderProbeTimeoutMs("mcode", VERSION_PROBE_TIMEOUT_MS, environment),
    ),
    Effect.result,
  );
  if (Result.isFailure(versionResult) || Option.isNone(versionResult.success)) {
    const missing = Result.isFailure(versionResult) && isCommandMissingCause(versionResult.failure);
    return buildMcodeSnapshot({
      settings,
      checkedAt,
      liveState: yield* getLiveState,
      probe: {
        installed: !missing,
        version: null,
        status: "error",
        auth: { status: "unknown", canLogout: false },
        message: missing
          ? "MiniMax Code CLI (`mcode`) is not installed or not on PATH."
          : "Failed to run `mcode --version`.",
      },
    });
  }

  const versionOutput = versionResult.success.value;
  const version = parseCliVersionResult(versionOutput);
  if (versionOutput.code !== 0) {
    return buildMcodeSnapshot({
      settings,
      checkedAt,
      liveState: yield* getLiveState,
      probe: {
        installed: true,
        version,
        status: "error",
        auth: { status: "unknown", canLogout: false },
        message: "MiniMax Code CLI is installed but failed to run.",
      },
    });
  }

  const providerListArgs = [
    "provider",
    "list",
    "--json",
    ...buildMcodeProfileCliArgs(argsResult.profile, probeEnvironment),
  ];
  const providerListResult = yield* runMcodeCli(
    executable,
    providerListArgs,
    probeEnvironment,
  ).pipe(
    Effect.timeoutOption(
      resolveProviderProbeTimeoutMs("mcode", AUTH_PROBE_TIMEOUT_MS, environment),
    ),
    Effect.result,
  );
  const parsedList =
    Result.isSuccess(providerListResult) &&
    Option.isSome(providerListResult.success) &&
    providerListResult.success.value.code === 0
      ? parseMcodeProviderListJson(providerListResult.success.value.stdout)
      : undefined;

  const dataDir = yield* resolveMcodeDataDir(argsResult.profile, { environment });
  const oauthFingerprint = yield* readMcodeOAuthFingerprint(dataDir);
  // Read live state AFTER subprocess I/O so concurrent session updates are never overwritten.
  const liveState = yield* getLiveState;
  const { auth, pendingApiKeySignIn } = resolveMcodePassiveAuth({
    environment,
    apiKeyRegion: settings.apiKeyRegion,
    parsedList,
    oauthFingerprint,
    ...(liveState.authRejection !== undefined ? { authRejection: liveState.authRejection } : {}),
  });

  // Interactive in-app sign-in is disabled while explicit API key region + MCODE_PROVIDER_API_KEY
  // are configured, because ACP launches eagerly apply that override on every session.
  const canAuthenticate =
    resolveMcodeAuthMethodId(settings.apiKeyRegion, environment) === undefined;

  if (pendingApiKeySignIn) {
    return buildMcodeSnapshot({
      settings,
      checkedAt,
      liveState,
      validLaunchArgs: true,
      canAuthenticate,
      ...(parsedList !== undefined ? { passiveModels: parsedList.passiveModels } : {}),
      probe: {
        installed: true,
        version,
        status: "warning",
        auth,
        message:
          "MiniMax API key is configured for this profile. Click Refresh or start a thread to authenticate and save it.",
      },
    });
  }

  if (auth.status === "unauthenticated") {
    return buildMcodeSnapshot({
      settings,
      checkedAt,
      liveState,
      validLaunchArgs: true,
      canAuthenticate,
      ...(parsedList !== undefined ? { passiveModels: parsedList.passiveModels } : {}),
      probe: {
        installed: true,
        version,
        status: "error",
        auth,
        message:
          liveState.authRejection?.message ??
          "MiniMax Code is not authenticated. Sign in via Settings, run `mcode login`, or set API key region and MCODE_PROVIDER_API_KEY.",
      },
    });
  }

  return buildMcodeSnapshot({
    settings,
    checkedAt,
    liveState,
    validLaunchArgs: true,
    canAuthenticate,
    ...(parsedList !== undefined ? { passiveModels: parsedList.passiveModels } : {}),
    probe: {
      installed: true,
      version,
      status: "ready",
      auth,
    },
  });
});

export type RefreshMcodeCatalogResult =
  | {
      readonly ok: true;
      readonly currentModelId: string | undefined;
      readonly models: ReadonlyArray<ServerProviderModel>;
      readonly nativeSessions: ServerProvider["nativeSessions"];
    }
  | {
      readonly ok: false;
      readonly unauthenticated: boolean;
      readonly message: string;
    };

/**
 * Explicit on-demand model catalog refresh (user-triggered only, never called by background probes).
 * Runs an isolated `mcode acp` `initialize` -> `session/new(mcpServers: [])` -> `session/close`
 * handshake in an empty temporary workspace and terminates the process cleanly on scope close.
 */
export const refreshMcodeProviderCatalog = Effect.fn("McodeProvider.refreshCatalog")(function* (
  settings: McodeSettings,
  environment: NodeJS.ProcessEnv,
): Effect.fn.Return<
  RefreshMcodeCatalogResult,
  never,
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | Path.Path
> {
  const argsResult = buildMcodeAcpArgs(settings, environment);
  if (!argsResult.ok) {
    return { ok: false, unauthenticated: false, message: argsResult.message };
  }

  const fs = yield* FileSystem.FileSystem;
  const runProbe = Effect.gen(function* () {
    const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcode-refresh-" });
    const runtime = yield* makeMcodeAcpRuntime({
      settings,
      environment: mcodePassiveProbeEnvironment(environment),
      cwd: tmpDir,
      clientInfo: { name: "t3-code-provider-probe", version: "0.0.0" },
      clientCapabilities: { _meta: MCODE_CLIENT_CAPABILITIES_META },
    });
    const started = yield* runtime.start();
    const live = parseMcodeLiveConfiguration(
      started.sessionSetupResult.configOptions,
      started.sessionSetupResult.models,
    );
    const agentCaps = started.initializeResult.agentCapabilities;
    const nativeSessions: NonNullable<ServerProvider["nativeSessions"]> = {
      canList: agentCaps?.sessionCapabilities?.list != null,
      canLoad: agentCaps?.loadSession === true,
      canResume: agentCaps?.sessionCapabilities?.resume != null,
    };
    yield* runtime.closeSession(started.sessionId).pipe(Effect.ignore);
    return {
      ok: true as const,
      currentModelId: live?.currentModelId,
      models: live?.models ?? [],
      nativeSessions,
    };
  }).pipe(Effect.scoped);

  const result = yield* runProbe.pipe(Effect.timeoutOption(REFRESH_MODELS_TIMEOUT), Effect.result);
  if (Result.isFailure(result)) {
    const cause = result.failure;
    if (isAcpRequestError(cause) && cause.code === -32000) {
      return {
        ok: false,
        unauthenticated: true,
        message: cause.errorMessage || "Authentication required. Run `mcode login`.",
      };
    }
    return {
      ok: false,
      unauthenticated: false,
      message: cause instanceof Error ? cause.message : "Failed to refresh MiniMax Code models.",
    };
  }
  if (Option.isNone(result.success)) {
    return {
      ok: false,
      unauthenticated: false,
      message: "MiniMax Code model refresh timed out.",
    };
  }
  return result.success.value;
});
