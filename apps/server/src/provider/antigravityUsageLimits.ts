import {
  ProviderDriverKind,
  type AntigravitySettings,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import { sortUsageWindows } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import {
  clampPercent,
  makeUnavailableUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";

import {
  antigravityUsageEnvironment,
  resolveAntigravityCaBundle,
} from "./antigravityAuthSupport.ts";
import type { AntigravityInstallationError } from "./AntigravityInstallation.ts";

/** The first release with `agy usage`. */
const ANTIGRAVITY_USAGE_MIN_VERSION = "1.5.22";

const UPDATE_MESSAGE = `Update Antigravity to ${ANTIGRAVITY_USAGE_MIN_VERSION} or newer to see limits.`;
const SIGN_IN_MESSAGE = "Sign in with Google to see Antigravity limits.";
const FAILED_MESSAGE = "Could not read Antigravity limits. Refresh provider status to retry.";

const SESSION_MINS = 5 * 60;
const WEEK_MINS = 7 * 24 * 60;

// fork: verified against agy 1.5.23. Buckets decode one at a time so one malformed entry cannot
// hide the others.
const UsageBucket = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  window: Schema.optional(Schema.String),
  remaining_fraction: Schema.Number,
  reset_time: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
  enabled: Schema.optional(Schema.Boolean),
});
type UsageBucket = typeof UsageBucket.Type;

const UsageGroup = Schema.Struct({
  name: Schema.String,
  buckets: Schema.optional(Schema.Array(Schema.Unknown)),
});

const UsageOutput = Schema.Struct({
  status: Schema.String,
  command: Schema.optional(
    Schema.Struct({
      data: Schema.optional(
        Schema.Struct({ groups: Schema.optional(Schema.Array(Schema.Unknown)) }),
      ),
    }),
  ),
});
const decodeUsageOutput = Schema.decodeUnknownOption(Schema.fromJsonString(UsageOutput));
const decodeGroup = Schema.decodeUnknownOption(UsageGroup);
const decodeBucket = Schema.decodeUnknownOption(UsageBucket);
const decodeTokenEmail = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ id_token_email: Schema.optional(Schema.String) })),
);

// The interactive `agy usage` text when the account is signed out (exit 1, empty stdout).
const SIGN_IN_REQUIRED = /please sign in|not signed in|sign in to view/i;

function poolLabel(groupName: string, bucketId: string): string {
  const text = `${groupName} ${bucketId}`;
  if (/claude|gpt|\b3p\b/i.test(text)) return "Claude/GPT";
  if (/argon/i.test(text)) return "Argon";
  if (/gemini/i.test(text)) return "Gemini";
  return groupName.replace(/\s+models?$/i, "").trim() || groupName;
}

function windowShape(
  bucket: UsageBucket,
): Pick<ServerProviderUsageWindow, "kind" | "windowDurationMins"> & { readonly label: string } {
  const window = (bucket.window ?? "").trim().toLowerCase();
  if (window === "5h" || /(^|-)5h$/.test(bucket.id)) {
    return { kind: "session", windowDurationMins: SESSION_MINS, label: "5h" };
  }
  if (window === "weekly" || /(^|-)weekly$/.test(bucket.id)) {
    return { kind: "weekly", windowDurationMins: WEEK_MINS, label: "weekly" };
  }
  return { kind: "other", label: window || "limit" };
}

/** An idle bucket reports a full allowance and the Unix epoch; it has no reset to show. */
function resetsAtFor(bucket: UsageBucket, remainingFraction: number): string | undefined {
  const text = bucket.reset_time?.trim();
  if (!text) return undefined;
  if (remainingFraction >= 1 && !bucket.description?.trim()) return undefined;
  const parsed = DateTime.make(text);
  if (Option.isNone(parsed) || DateTime.toEpochMillis(parsed.value) <= 0) return undefined;
  return DateTime.formatIso(parsed.value);
}

function bucketWindow(groupName: string, bucket: UsageBucket): ServerProviderUsageWindow | null {
  const id = bucket.id.trim();
  if (!id || bucket.disabled === true || bucket.enabled === false) return null;
  if (!Number.isFinite(bucket.remaining_fraction)) return null;
  const remainingFraction = Math.max(0, Math.min(1, bucket.remaining_fraction));
  const shape = windowShape(bucket);
  const resetsAt = resetsAtFor(bucket, remainingFraction);
  const scopeLabel = groupName.trim();
  return {
    id,
    kind: shape.kind,
    label: `${poolLabel(scopeLabel, id)} ${shape.label}`,
    category: "plan",
    usedPercent: clampPercent((1 - remainingFraction) * 100),
    ...(shape.windowDurationMins === undefined
      ? {}
      : { windowDurationMins: shape.windowDurationMins }),
    ...(scopeLabel ? { scopeLabel } : {}),
    ...(resetsAt ? { resetsAt } : {}),
  };
}

/** Reads `agy usage --json`; anything but a successful report with at least one bucket is undefined. */
export function parseAntigravityUsageOutput(
  raw: string,
  checkedAt: string,
): ServerProviderUsageLimits | undefined {
  const output = decodeUsageOutput(raw.trim());
  if (Option.isNone(output) || output.value.status !== "SUCCESS") return undefined;
  const windows = new Map<string, ServerProviderUsageWindow>();
  for (const rawGroup of output.value.command?.data?.groups ?? []) {
    const group = decodeGroup(rawGroup);
    if (Option.isNone(group)) continue;
    for (const rawBucket of group.value.buckets ?? []) {
      const bucket = decodeBucket(rawBucket);
      if (Option.isNone(bucket)) continue;
      const window = bucketWindow(group.value.name, bucket.value);
      if (window && !windows.has(window.id)) windows.set(window.id, window);
    }
  }
  return windows.size === 0
    ? undefined
    : {
        checkedAt,
        windows: sortUsageWindows(ProviderDriverKind.make("antigravity"), [...windows.values()]),
      };
}

export const makeAntigravityUsageProbe = Effect.fn("makeAntigravityUsageProbe")(function* (input: {
  readonly profileDirectory: string;
  readonly authMethod: AntigravitySettings["authMethod"];
  readonly environment: NodeJS.ProcessEnv;
  /** The executable sessions use, held for the duration of the read. */
  readonly executable: Effect.Effect<
    { readonly executablePath: string; readonly version: string | null },
    AntigravityInstallationError,
    Scope.Scope
  >;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const caBundlePath = yield* resolveAntigravityCaBundle(
    yield* HostProcess.Platform,
    input.environment,
  );
  const tokenPath = path.join(input.profileDirectory, "antigravity-acp", "antigravity-oauth-token");
  const usageHome = path.join(input.profileDirectory, "usage-home");
  const usageTokenPath = path.join(
    usageHome,
    ".gemini",
    "antigravity-cli",
    "antigravity-oauth-token",
  );

  const read = Effect.gen(function* () {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    // API-key and Agent Platform sign-ins have no account quota.
    if (input.authMethod !== "oauth-personal" && input.authMethod !== "oauth-business") {
      return makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
    }
    const hasToken = yield* fs.exists(tokenPath);
    if (!hasToken) {
      yield* fs.remove(usageTokenPath, { force: true });
      // Personal sign-ins only: for Gemini Enterprise, agy reports buckets that ignore the shared quota pool.
      if (input.authMethod !== "oauth-personal") {
        return makeUnavailableUsageLimits({
          checkedAt,
          reason: "unsupported",
          message: SIGN_IN_MESSAGE,
        });
      }
    }
    const executable = yield* input.executable;
    if (
      executable.version !== null &&
      compareSemverVersions(executable.version, ANTIGRAVITY_USAGE_MIN_VERSION) < 0
    ) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: UPDATE_MESSAGE,
      });
    }
    yield* fs.makeDirectory(path.dirname(usageTokenPath), { recursive: true, mode: 0o700 });
    if (hasToken) {
      // Copy each time so the read follows the instance's current sign-in, not an older account.
      yield* fs.copyFile(tokenPath, usageTokenPath);
      yield* fs.chmod(usageTokenPath, 0o600);
    }
    // No token file means the CLI keeps the sign-in itself (the 1.5 CLI prefers an unlocked macOS
    // Keychain), so it reads from the real home. A signed-out CLI answers "Please sign in".
    const env = antigravityUsageEnvironment(
      input.environment,
      hasToken ? usageHome : undefined,
      caBundlePath,
    );
    const resolved = yield* resolveSpawnCommand(executable.executablePath, ["usage", "--json"], {
      env,
    });
    const child = yield* spawner.spawn(
      ChildProcess.make(resolved.command, resolved.args, {
        cwd: usageHome,
        env,
        extendEnv: false,
        shell: resolved.shell,
        stdin: "ignore",
      }),
    );
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        collectUint8StreamText({ stream: child.stdout, maxBytes: 256 * 1024 }),
        collectUint8StreamText({ stream: child.stderr, maxBytes: 16 * 1024 }),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    if (Number(exitCode) === 0) {
      return (
        parseAntigravityUsageOutput(stdout.text, checkedAt) ??
        makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed", message: FAILED_MESSAGE })
      );
    }
    if (SIGN_IN_REQUIRED.test(stderr.text) || SIGN_IN_REQUIRED.test(stdout.text)) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: SIGN_IN_MESSAGE,
      });
    }
    // An unversioned custom or PATH executable has no known version until it rejects the subcommand.
    if (/unexpected argument "usage"/.test(stderr.text)) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: UPDATE_MESSAGE,
      });
    }
    return yield* Effect.logWarning("Antigravity usage read failed.", {
      exitCode: Number(exitCode),
    }).pipe(
      Effect.as(
        makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed", message: FAILED_MESSAGE }),
      ),
    );
  });

  return {
    probe: read.pipe(
      Effect.scoped,
      Effect.timeout("30 seconds"),
      Effect.catch(() =>
        Effect.map(DateTime.now, (now) =>
          makeUnavailableUsageLimits({
            checkedAt: DateTime.formatIso(now),
            reason: "probeFailed",
            message: FAILED_MESSAGE,
          }),
        ),
      ),
    ),
    // Only the address is decoded, so the same account merges across machines and instances.
    accountEmail:
      input.authMethod === "oauth-personal" || input.authMethod === "oauth-business"
        ? fs.readFileString(tokenPath).pipe(
            Effect.map(
              (text) =>
                Option.getOrUndefined(decodeTokenEmail(text))?.id_token_email?.trim() || undefined,
            ),
            Effect.orElseSucceed(() => undefined),
          )
        : Effect.undefined,
    // Sign-out removes the copied credential with the instance's own.
    clear: fs.remove(usageTokenPath, { force: true }).pipe(Effect.ignore),
  };
});
