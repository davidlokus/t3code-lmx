import type { RuntimeMode } from "@t3tools/contracts";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { McodeSettings } from "../settings.ts";
import { MCODE_PERMISSION_MODE_CONFIG_ID } from "./modelCatalog.ts";
import { buildMcodeAcpArgs, resolveMcodeAuthMethodId, resolveMcodeExecutable } from "./paths.ts";

/**
 * MiniMax Code ACP exposes three process-scoped `permissionMode` values (`default`, `auto`,
 * `bypassPermissions`) that map directly onto T3's three runtime postures without mutating
 * `~/.minimax/permission.json`.
 */
export const MCODE_SUPPORTED_RUNTIME_MODES = [
  "approval-required",
  "auto-accept-edits",
  "full-access",
] as const satisfies ReadonlyArray<RuntimeMode>;

export type McodePermissionMode = "default" | "auto" | "bypassPermissions";

/**
 * Maps a T3 runtime policy to MiniMax Code's process-scoped `permissionMode`. Any explicit
 * approval or sandbox override keeps `mcode` in `"default"` (Ask) so T3's client boundary
 * retains final say on every tool request.
 */
export function mcodePermissionModeValue(policy: {
  readonly runtimeMode: RuntimeMode;
  readonly approvalPolicy?: unknown;
  readonly sandboxPolicy?: unknown;
}): McodePermissionMode {
  if (policy.approvalPolicy !== undefined || policy.sandboxPolicy !== undefined) {
    return "default";
  }
  switch (policy.runtimeMode) {
    case "full-access":
      return "bypassPermissions";
    case "auto-accept-edits":
      return "auto";
    case "approval-required":
    case "auto":
      return "default";
  }
}

export function mcodeSessionConfigForPolicy(policy: {
  readonly runtimeMode: RuntimeMode;
  readonly approvalPolicy?: unknown;
  readonly sandboxPolicy?: unknown;
}): ReadonlyArray<{ readonly id: string; readonly value: McodePermissionMode }> {
  return [{ id: MCODE_PERMISSION_MODE_CONFIG_ID, value: mcodePermissionModeValue(policy) }];
}

export type McodeAcpRuntimeSettings = Pick<
  Partial<McodeSettings>,
  "binaryPath" | "profile" | "ptcMode" | "apiKeyRegion" | "launchArgs"
>;

export interface McodeAcpRuntimeInput extends Omit<
  AcpSessionRuntime.AcpSessionRuntimeOptions,
  "authMethodId" | "spawn"
> {
  readonly settings: McodeAcpRuntimeSettings | null | undefined;
  readonly environment?: NodeJS.ProcessEnv;
}

export const makeMcodeAcpRuntime = Effect.fn("McodeAcpSupport.makeMcodeAcpRuntime")(function* (
  input: McodeAcpRuntimeInput,
): Effect.fn.Return<
  AcpSessionRuntime.AcpSessionRuntime["Service"],
  EffectAcpErrors.AcpError,
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | Path.Path
  | Scope.Scope
> {
  const { settings, environment, ...runtimeOptions } = input;
  const argsResult = buildMcodeAcpArgs(settings ?? {}, environment);
  if (!argsResult.ok) {
    return yield* new EffectAcpErrors.AcpTransportError({
      operation: "call-rpc",
      detail: argsResult.message,
      cause: new Error(argsResult.message),
    });
  }

  const command = yield* resolveMcodeExecutable(
    settings?.binaryPath,
    environment === undefined ? undefined : { environment },
  );
  const authMethodId = resolveMcodeAuthMethodId(settings?.apiKeyRegion, environment);
  const context = yield* Layer.build(
    AcpSessionRuntime.layer({
      ...runtimeOptions,
      ...(authMethodId === undefined
        ? {}
        : {
            authMethodId,
            // Eagerly apply configured API key + region even when the profile already has OAuth or an older key.
            authenticateEagerly: true,
            authenticateOnAuthRequired: true,
          }),
      spawn: {
        command,
        args: argsResult.args,
        cwd: input.cwd,
        ...(environment === undefined ? {} : { env: environment }),
      },
    }),
  );
  return yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(Effect.provide(context));
});
