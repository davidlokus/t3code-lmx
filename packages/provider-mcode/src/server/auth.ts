import * as NodeUtil from "node:util";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderSetupError, type ProviderAuthMethod } from "@t3tools/contracts/providerSetup";
import type { ProviderAuthController } from "@t3tools/provider-core/server/auth";
import * as ProviderAuthFlow from "@t3tools/provider-core/server/providerAuthFlow";
import {
  providerProbeEnvironment,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { McodeSettings } from "../settings.ts";
import {
  buildMcodeAcpArgs,
  buildMcodeProfileCliArgs,
  resolveCanonicalMcodePath,
  resolveMcodeAuthMethodId,
  resolveMcodeDataDir,
  resolveMcodeExecutable,
} from "./paths.ts";

const METHODS: ReadonlyArray<ProviderAuthMethod> = [
  {
    id: "minimax-oauth-cn",
    name: "MiniMax Account (China)",
    description: "Sign in with your MiniMax China account (account.minimax.cn)",
    type: "agent",
  },
  {
    id: "minimax-oauth-global",
    name: "MiniMax Account (Global)",
    description: "Sign in with your MiniMax Global account (account.minimax.io)",
    type: "agent",
  },
  {
    id: "minimax-api-key",
    name: "MiniMax API Key",
    description: "Save a MiniMax API key for this profile",
    type: "credentials",
  },
];

const OUTPUT_BUFFER_LIMIT = 16_384;
const ERROR_DETAIL_LIMIT = 400;
const SHORT_COMMAND_TIMEOUT = Duration.seconds(15);
const LOGIN_API_KEY_ENV_NAME = "T3_MCODE_LOGIN_API_KEY";

const OPEN_URL_LINE_PATTERN = /^\s*Open:\s*(https:\/\/\S+)\s*$/i;
const DEVICE_CODE_LINE_PATTERN = /^\s*Code:\s*([A-Za-z0-9-]{4,64})\s*$/i;
const LOGIN_FORCE_KILL_AFTER = Duration.seconds(2);

function mcodeAuthCliEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...providerProbeEnvironment(environment),
    MCODE_DISABLE_TELEMETRY: "1",
    DO_NOT_TRACK: "1",
  };
}

function lastPrintedLines(output: string): string {
  const detail = NodeUtil.stripVTControlCharacters(output)
    .split("\n")
    .map((line) => line.trimEnd())
    .map((line) => line.slice(line.lastIndexOf("\r") + 1).trim())
    .filter((line) => line.length > 0)
    .slice(-4)
    .join(" ");
  return detail.length > ERROR_DETAIL_LIMIT
    ? `…${detail.slice(-ERROR_DETAIL_LIMIT).trimStart()}`
    : detail;
}

function parseOpenUrlLine(line: string): string | null {
  const clean = NodeUtil.stripVTControlCharacters(line);
  const match = OPEN_URL_LINE_PATTERN.exec(clean);
  if (match === null) return null;
  const rawUrl = match[1]?.trim() ?? "";
  if (rawUrl.length === 0 || rawUrl.length > 2_048) return null;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

function parseDeviceCodeLine(line: string): string | null {
  const clean = NodeUtil.stripVTControlCharacters(line);
  const match = DEVICE_CODE_LINE_PATTERN.exec(clean);
  const code = match?.[1]?.trim() ?? "";
  return code.length > 0 ? code : null;
}

export const runMcodeLogout = Effect.fn("McodeAuth.runLogout")(function* (options: {
  readonly settings: Pick<
    Partial<McodeSettings>,
    "binaryPath" | "profile" | "ptcMode" | "launchArgs"
  >;
  readonly processEnv: NodeJS.ProcessEnv;
}): Effect.fn.Return<
  { readonly ok: true } | { readonly ok: false; readonly message: string },
  never,
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
> {
  const argsResult = buildMcodeAcpArgs(options.settings, options.processEnv);
  if (!argsResult.ok) {
    return { ok: false as const, message: argsResult.message };
  }
  const env = mcodeAuthCliEnvironment(options.processEnv);
  const executable = yield* resolveMcodeExecutable(options.settings.binaryPath, {
    environment: env,
  });
  const cliArgs = ["logout", ...buildMcodeProfileCliArgs(argsResult.profile, env)];
  const spawnCommand = yield* resolveSpawnCommand(executable, cliArgs, { env });
  const collected = yield* spawnAndCollect(
    executable,
    ChildProcess.make(spawnCommand.command, spawnCommand.args, {
      env,
      shell: spawnCommand.shell,
    }),
  ).pipe(Effect.timeoutOption(SHORT_COMMAND_TIMEOUT), Effect.result);

  if (Result.isFailure(collected)) {
    return { ok: false as const, message: "Could not start `mcode logout`." };
  }
  if (Option.isNone(collected.success)) {
    return { ok: false as const, message: "`mcode logout` timed out." };
  }
  if (collected.success.value.code !== 0) {
    const detail = lastPrintedLines(
      `${collected.success.value.stdout}\n${collected.success.value.stderr}`,
    );
    return {
      ok: false as const,
      message: detail || `mcode logout exited with code ${collected.success.value.code}.`,
    };
  }
  return { ok: true as const };
});

export const makeMcodeAuth = Effect.fn("McodeAuth.make")(function* (options: {
  readonly instanceId: ProviderInstanceId;
  readonly enabled: boolean;
  readonly settings: McodeSettings;
  readonly processEnv: NodeJS.ProcessEnv;
  readonly canLogout?: () => Effect.Effect<boolean>;
  readonly onInvalidate?: () => Effect.Effect<void>;
  readonly onChanged: () => Effect.Effect<void>;
}): Effect.fn.Return<
  ProviderAuthController,
  never,
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path
  | Scope.Scope
  | SecureRandom.SecureRandom
> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const argsResult = buildMcodeAcpArgs(options.settings, options.processEnv);
  const dataDir = argsResult.ok
    ? yield* resolveMcodeDataDir(argsResult.profile, { environment: options.processEnv })
    : null;
  const canonicalDataDir =
    dataDir === null ? options.instanceId : yield* resolveCanonicalMcodePath(dataDir);

  const failure = (operation: string, detail: string, cause?: unknown) =>
    new ProviderSetupError({
      instanceId: options.instanceId,
      operation,
      detail,
      ...(cause === undefined ? {} : { cause }),
    });

  const requireReadyProfile = (operation: string) => {
    if (!options.enabled) {
      return Effect.fail(failure(operation, "Enable MiniMax Code before signing in."));
    }
    if (!argsResult.ok) {
      return Effect.fail(failure(operation, argsResult.message));
    }
    if (resolveMcodeAuthMethodId(options.settings.apiKeyRegion, options.processEnv) !== undefined) {
      return Effect.fail(
        failure(
          operation,
          "This instance configures API key region and MCODE_PROVIDER_API_KEY, which override interactive sign-in. Clear API key region or remove MCODE_PROVIDER_API_KEY first.",
        ),
      );
    }
    return Effect.succeed(argsResult.profile);
  };

  const signInWithDeviceCode = Effect.fnUntraced(function* (
    region: "cn" | "global",
    context: ProviderAuthFlow.ProviderAuthFlowContext,
  ) {
    const profile = yield* requireReadyProfile("start");
    const env = mcodeAuthCliEnvironment(options.processEnv);
    const executable = yield* resolveMcodeExecutable(options.settings.binaryPath, {
      environment: env,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    const cliArgs = [
      "login",
      "--no-browser",
      "--region",
      region,
      ...buildMcodeProfileCliArgs(profile, env),
    ];
    const spawnCommand = yield* resolveSpawnCommand(executable, cliArgs, { env });
    const handle = yield* spawner
      .spawn(
        ChildProcess.make(spawnCommand.command, spawnCommand.args, {
          env,
          shell: spawnCommand.shell,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
          forceKillAfter: LOGIN_FORCE_KILL_AFTER,
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          failure("start", "Could not start `mcode login`. Confirm `mcode` is installed.", cause),
        ),
      );

    let buffer = "";
    let parsedUrl: string | null = null;
    let parsedCode: string | null = null;
    let published = false;

    const handleCompleteLine = Effect.fnUntraced(function* (line: string) {
      buffer = `${buffer}${line}\n`.slice(-OUTPUT_BUFFER_LIMIT);
      if (published) return;
      if (parsedUrl === null) {
        const url = parseOpenUrlLine(line);
        if (url !== null) parsedUrl = url;
      }
      if (parsedCode === null) {
        const code = parseDeviceCodeLine(line);
        if (code !== null) parsedCode = code;
      }
      if (parsedUrl !== null && parsedCode !== null) {
        published = true;
        yield* context.setInteraction({
          type: "deviceCode",
          id: "deviceCode",
          url: parsedUrl,
          userCode: parsedCode,
        });
      }
    });

    // Decode and line-frame stdout and stderr independently so partial chunks or interleaved
    // stderr noise never truncate a device code or corrupt a URL.
    const watchStream = (stream: Stream.Stream<Uint8Array, unknown>) =>
      stream.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runForEach(handleCompleteLine),
        Effect.ignore,
        Effect.forkScoped,
      );

    const stdoutFiber = yield* watchStream(handle.stdout);
    const stderrFiber = yield* watchStream(handle.stderr);

    const exitCode = yield* handle.exitCode.pipe(
      Effect.mapError((cause) =>
        failure("start", "MiniMax Code sign-in exited unexpectedly.", cause),
      ),
    );
    yield* Fiber.await(stdoutFiber);
    yield* Fiber.await(stderrFiber);

    if (exitCode !== 0) {
      const detail = lastPrintedLines(buffer);
      return yield* failure(
        "start",
        detail || `MiniMax Code sign-in failed (exit code ${exitCode}).`,
      );
    }

    yield* context.verifying;
    yield* options.onChanged();
  });

  const signInWithApiKey = Effect.fnUntraced(function* (
    context: ProviderAuthFlow.ProviderAuthFlowContext,
  ) {
    const profile = yield* requireReadyProfile("start");
    const submitted = yield* Deferred.make<string>();
    yield* context.setInteraction(
      {
        type: "credentials",
        id: "apiKey",
        fields: [{ name: "apiKey", label: "MiniMax API key", secret: true }],
      },
      (response) => {
        if (response.type !== "credentials") return Effect.void;
        const apiKey = response.values.apiKey?.trim();
        return apiKey
          ? Deferred.succeed(submitted, apiKey).pipe(Effect.asVoid)
          : Effect.fail(failure("respond", "Enter a MiniMax API key."));
      },
    );
    const apiKey = yield* Deferred.await(submitted);
    yield* context.verifying;

    const baseEnv = mcodeAuthCliEnvironment(options.processEnv);
    const executable = yield* resolveMcodeExecutable(options.settings.binaryPath, {
      environment: baseEnv,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    const cliArgs = [
      "provider",
      "set-minimax-key",
      "--api-key-env",
      LOGIN_API_KEY_ENV_NAME,
      ...buildMcodeProfileCliArgs(profile, baseEnv),
    ];
    const secretEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      [LOGIN_API_KEY_ENV_NAME]: apiKey,
    };
    const spawnCommand = yield* resolveSpawnCommand(executable, cliArgs, { env: baseEnv });
    // Secret is passed only through the child environment; do not attach process output or cause.
    const collected = yield* spawnAndCollect(
      executable,
      ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        env: secretEnv,
        shell: spawnCommand.shell,
      }),
    ).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.timeoutOption(SHORT_COMMAND_TIMEOUT),
      Effect.result,
    );
    if (Result.isFailure(collected)) {
      return yield* failure("start", "Could not run `mcode provider set-minimax-key`.");
    }
    if (Option.isNone(collected.success)) {
      return yield* failure("start", "Saving the MiniMax API key timed out.");
    }
    if (collected.success.value.code !== 0) {
      return yield* failure("start", "MiniMax Code rejected the provided API key.");
    }
    yield* options.onChanged();
  });

  const authenticate = Effect.fn("McodeAuth.authenticate")(function* (
    methodId: string,
    context: ProviderAuthFlow.ProviderAuthFlowContext,
  ) {
    if (methodId === "minimax-oauth-cn") {
      return yield* signInWithDeviceCode("cn", context);
    }
    if (methodId === "minimax-oauth-global") {
      return yield* signInWithDeviceCode("global", context);
    }
    if (methodId === "minimax-api-key") {
      return yield* signInWithApiKey(context);
    }
    return yield* failure("start", `Unsupported MiniMax Code sign-in method: ${methodId}.`);
  });

  const logout = Effect.gen(function* () {
    const result = yield* runMcodeLogout({
      settings: options.settings,
      processEnv: options.processEnv,
    }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    if (!result.ok) {
      return yield* failure("logout", result.message);
    }
    yield* options.onChanged();
    return "Signed out of MiniMax Code.";
  });

  const flow = yield* ProviderAuthFlow.make({
    instanceId: options.instanceId,
    credentialBinding: { owner: "provider", key: `mcode:${canonicalDataDir}` },
    methods: Effect.succeed(METHODS),
    defaultMethodId: "minimax-oauth-cn",
    authenticate,
    logout,
  });

  // Enforce preconditions BEFORE ProviderAuthFlow stops active sessions for this credential key.
  return {
    ...flow,
    start: (ownerSessionId, stopSessions, methodId, returnUrl, callbackMode) =>
      requireReadyProfile("start").pipe(
        Effect.andThen(flow.start(ownerSessionId, stopSessions, methodId, returnUrl, callbackMode)),
      ),
    logout: Effect.fn("McodeAuth.logout")(function* (stopSessions) {
      yield* requireReadyProfile("logout");
      if (options.canLogout !== undefined && !(yield* options.canLogout())) {
        return yield* failure(
          "logout",
          "Sign-out is only available when signed in with a MiniMax OAuth account.",
        );
      }
      return yield* flow.logout(stopSessions);
    }),
    invalidate: (flow.invalidate ?? Effect.void).pipe(
      Effect.andThen(options.onInvalidate === undefined ? Effect.void : options.onInvalidate()),
    ),
  };
});
