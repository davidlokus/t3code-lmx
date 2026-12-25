import type { ResolvedProviderInstanceEnvironment } from "@t3tools/contracts/providerInstance";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { tokenizeCliArgs } from "@t3tools/shared/cliArgs";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import type { McodeApiKeyRegion, McodeSettings } from "../settings.ts";

export const DEFAULT_MCODE_BINARY = "mcode";
export const MCODE_API_KEY_ENV = "MCODE_PROVIDER_API_KEY";

export const MCODE_PROFILE_OVERRIDE_ENV_KEYS = [
  "MINIMAX_PROFILE",
  "MAVIS_PROFILE",
  "MINIMAX_DATA_DIR",
  "MAVIS_DATA_DIR",
] as const;

// Matches MiniMax Code 0.8.9 profile validation (`chunk-KF6TL5QL.js`).
const PROFILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const WINDOWS_RESERVED_NAME_PATTERN = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export function isValidMcodeProfileName(name: string): boolean {
  return (
    PROFILE_NAME_PATTERN.test(name) &&
    !name.includes("..") &&
    !name.endsWith(".") &&
    !WINDOWS_RESERVED_NAME_PATTERN.test(name)
  );
}

export type McodeAcpArgsResult =
  | {
      readonly ok: true;
      readonly args: ReadonlyArray<string>;
      /** Effective configured profile name (preserving explicit `"default"`), or undefined when unset. */
      readonly profile: string | undefined;
      /** True when `settings.profile` (including `"default"`) or `--profile` in `launchArgs` was explicitly configured. */
      readonly hasExplicitProfile: boolean;
    }
  | {
      readonly ok: false;
      readonly message: string;
    };

function invalidProfileMessage(profile: string): string {
  return `Invalid MiniMax Code profile name "${profile}". Use 1-64 letters, digits, ".", "_", or "-" without "..", a trailing dot, or Windows reserved device names.`;
}

/**
 * Validates MiniMax Code first-class settings (`profile`, `ptcMode`) together with manual
 * `launchArgs` and builds the final `mcode acp ...` argument vector.
 */
export function buildMcodeAcpArgs(
  settings: Pick<Partial<McodeSettings>, "profile" | "ptcMode" | "launchArgs">,
  environment?: NodeJS.ProcessEnv,
): McodeAcpArgsResult {
  const settingsProfile = settings.profile?.trim() ?? "";
  if (settingsProfile.length > 0 && !isValidMcodeProfileName(settingsProfile)) {
    return { ok: false, message: invalidProfileMessage(settingsProfile) };
  }

  const extraArgs = tokenizeCliArgs(settings.launchArgs);
  const ptcMode = settings.ptcMode ?? "";
  let launchProfile: string | undefined;

  for (let index = 0; index < extraArgs.length; index++) {
    const token = extraArgs[index];
    if (token === undefined || token === "--") break;

    if (token === "--profile" || token.startsWith("--profile=")) {
      if (settingsProfile.length > 0) {
        return {
          ok: false,
          message:
            "Conflicting MiniMax Code settings: remove --profile from Launch arguments when Profile is configured.",
        };
      }
      const value = token === "--profile" ? extraArgs[index + 1] : token.slice("--profile=".length);
      if (token === "--profile") index++;
      const trimmed = value?.trim() ?? "";
      if (trimmed.length === 0) {
        return {
          ok: false,
          message: "Missing profile name after --profile in MiniMax Code Launch arguments.",
        };
      }
      if (!isValidMcodeProfileName(trimmed)) {
        return { ok: false, message: invalidProfileMessage(trimmed) };
      }
      launchProfile = trimmed;
      continue;
    }

    if (token === "--ptc" || token === "--no-ptc") {
      if (ptcMode === "enabled" || ptcMode === "disabled") {
        return {
          ok: false,
          message:
            "Conflicting MiniMax Code settings: remove --ptc/--no-ptc from Launch arguments when Programmatic tool calling is configured.",
        };
      }
    }
  }

  const effectiveRawProfile = settingsProfile || launchProfile;
  const hasExplicitProfile = effectiveRawProfile !== undefined && effectiveRawProfile.length > 0;
  const effectiveProfile = hasExplicitProfile ? effectiveRawProfile : undefined;
  const hasEnvProfile = Boolean(environment?.MINIMAX_PROFILE?.trim());

  const args: Array<string> = ["acp"];
  // Omit `--profile default` in the common case (no MINIMAX_PROFILE env); pass it explicitly when
  // MINIMAX_PROFILE is present so mcode stays on ~/.minimax rather than inheriting the env profile.
  if (settingsProfile.length > 0 && (settingsProfile !== "default" || hasEnvProfile)) {
    args.push("--profile", settingsProfile);
  }
  if (ptcMode === "enabled") {
    args.push("--ptc");
  } else if (ptcMode === "disabled") {
    args.push("--no-ptc");
  }
  args.push(...extraArgs);

  return { ok: true, args, profile: effectiveProfile, hasExplicitProfile };
}

export function buildMcodeProfileCliArgs(
  profile: string | undefined,
  environment?: NodeJS.ProcessEnv,
): ReadonlyArray<string> {
  const trimmed = profile?.trim() ?? "";
  if (trimmed.length === 0) return [];
  if (trimmed === "default" && !environment?.MINIMAX_PROFILE?.trim()) return [];
  return ["--profile", trimmed];
}

/**
 * Returns MiniMax Code's ACP `authenticate` method ID only when both an explicit `apiKeyRegion`
 * and a non-empty `MCODE_PROVIDER_API_KEY` are present on the instance.
 */
export function resolveMcodeAuthMethodId(
  apiKeyRegion: McodeApiKeyRegion | undefined,
  environment: NodeJS.ProcessEnv | undefined,
): "minimax-code-api-key" | "minimax-code-api-key-global" | undefined {
  if (!environment?.[MCODE_API_KEY_ENV]?.trim()) return undefined;
  if (apiKeyRegion === "cn") return "minimax-code-api-key";
  if (apiKeyRegion === "global") return "minimax-code-api-key-global";
  return undefined;
}

/**
 * Isolates a MiniMax Code instance environment from ambient host keys and profile overrides:
 * strips ambient `MCODE_PROVIDER_API_KEY`, and strips inherited `MINIMAX_PROFILE`,
 * `MINIMAX_DATA_DIR`, and `MAVIS_DATA_DIR` when this instance selects an explicit profile
 * (including `"default"`), unless explicitly set in the instance's own environment entries.
 */
export const sanitizeMcodeEnvironment = Effect.fn("McodePaths.sanitizeEnvironment")(function* (
  instanceEnvironment: ResolvedProviderInstanceEnvironment,
  hostEnvironment: NodeJS.ProcessEnv,
  settings: Pick<Partial<McodeSettings>, "profile" | "ptcMode" | "launchArgs">,
) {
  const platform = yield* HostProcess.Platform;
  const normalizeKey = (key: string) => (platform === "win32" ? key.toUpperCase() : key);
  const instanceKeys = new Set(instanceEnvironment.map((entry) => normalizeKey(entry.name)));
  const argsResult = buildMcodeAcpArgs(settings);
  const stripProfileEnv = argsResult.ok && argsResult.hasExplicitProfile;

  const baseEnv: NodeJS.ProcessEnv = { ...hostEnvironment };
  for (const key of Object.keys(baseEnv)) {
    const normalized = normalizeKey(key);
    if (normalized === normalizeKey(MCODE_API_KEY_ENV) && !instanceKeys.has(normalized)) {
      delete baseEnv[key];
      continue;
    }
    if (
      stripProfileEnv &&
      MCODE_PROFILE_OVERRIDE_ENV_KEYS.some((override) => normalizeKey(override) === normalized) &&
      !instanceKeys.has(normalized)
    ) {
      delete baseEnv[key];
    }
  }

  return yield* mergeProviderInstanceEnvironment(instanceEnvironment, baseEnv);
});

const resolveMcodeHomeDir = Effect.fn("McodePaths.resolveHomeDir")(function* (
  environment?: NodeJS.ProcessEnv,
  homeDirOverride?: string,
) {
  if (homeDirOverride !== undefined && homeDirOverride.trim().length > 0) {
    return homeDirOverride;
  }
  const platform = yield* HostProcess.Platform;
  const envHome =
    platform === "win32"
      ? environment?.USERPROFILE?.trim() || environment?.HOME?.trim()
      : environment?.HOME?.trim();
  return envHome && envHome.length > 0 ? envHome : yield* HostProcess.HomeDirectory;
});

/**
 * Canonicalizes a path even when its leaf directory has not been created yet by resolving
 * the nearest existing ancestor through `realPath` and reattaching the uncreated suffix.
 */
export const resolveCanonicalMcodePath = Effect.fn("McodePaths.resolveCanonicalPath")(function* (
  targetPath: string,
): Effect.fn.Return<string, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const resolved = path.resolve(targetPath);
  const tail: string[] = [];
  let current = resolved;
  while (true) {
    const real = yield* fileSystem.realPath(current).pipe(Effect.option);
    if (Option.isSome(real)) {
      return tail.length === 0 ? real.value : path.join(real.value, ...tail.reverse());
    }
    const parent = path.dirname(current);
    if (parent === current) return resolved;
    tail.push(path.basename(current));
    current = parent;
  }
});

/**
 * Mirrors MiniMax Code 0.8.9 data-directory precedence (`chunk-KF6TL5QL.js`):
 * `MINIMAX_DATA_DIR` / `MAVIS_DATA_DIR` -> explicit `profile` -> `MINIMAX_PROFILE` -> `~/.minimax`.
 */
export const resolveMcodeDataDir = Effect.fn("McodePaths.resolveDataDir")(function* (
  profile: string | undefined,
  options?: { readonly environment?: NodeJS.ProcessEnv; readonly homeDir?: string },
): Effect.fn.Return<string | null, never, Path.Path> {
  const path = yield* Path.Path;
  const home = yield* resolveMcodeHomeDir(options?.environment, options?.homeDir);
  const explicitDataDir =
    options?.environment?.MINIMAX_DATA_DIR?.trim() || options?.environment?.MAVIS_DATA_DIR?.trim();
  if (explicitDataDir) {
    return path.resolve(expandHomePath(explicitDataDir, home));
  }

  const trimmed = profile?.trim() ?? "";
  if (trimmed.length > 0) {
    if (!isValidMcodeProfileName(trimmed)) return null;
    return trimmed === "default"
      ? path.join(home, ".minimax")
      : path.join(home, `.minimax-${trimmed}`);
  }

  const envProfile = options?.environment?.MINIMAX_PROFILE?.trim() ?? "";
  if (envProfile.length > 0) {
    if (!isValidMcodeProfileName(envProfile)) return null;
    return envProfile === "default"
      ? path.join(home, ".minimax")
      : path.join(home, `.minimax-${envProfile}`);
  }

  return path.join(home, ".minimax");
});

/**
 * Resolves `mcode` via explicit `binaryPath`, then `PATH`, then the POSIX
 * `~/.minimax-code/bin/mcode` shim without guessing versioned release paths.
 */
export const resolveMcodeExecutable = Effect.fn("McodePaths.resolveExecutable")(function* (
  binaryPath: string | undefined,
  options?: { readonly environment?: NodeJS.ProcessEnv; readonly homeDir?: string },
): Effect.fn.Return<string, never, FileSystem.FileSystem | Path.Path> {
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = options?.environment ?? (yield* HostProcess.Environment);
  const home = yield* resolveMcodeHomeDir(environment, options?.homeDir);
  const rawBinary = binaryPath?.trim() ?? "";

  if (rawBinary.length > 0 && rawBinary !== DEFAULT_MCODE_BINARY) {
    return expandHomePath(rawBinary, home);
  }

  const onPath = yield* resolveCommandPath(DEFAULT_MCODE_BINARY, { env: environment });
  if (onPath !== null) {
    return onPath;
  }

  if (platform !== "win32") {
    const shimPath = path.join(home, ".minimax-code", "bin", DEFAULT_MCODE_BINARY);
    const resolvedShim = yield* resolveCommandPath(shimPath, { env: environment });
    if (resolvedShim !== null) {
      return resolvedShim;
    }
  }

  return DEFAULT_MCODE_BINARY;
});
