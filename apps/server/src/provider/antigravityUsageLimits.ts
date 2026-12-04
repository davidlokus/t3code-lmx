import type { ServerProviderUsageLimits, ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import {
  providerProbeEnvironment,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";

const USAGE_PROBE_TIMEOUT = "15 seconds";
const MAX_USAGE_STDOUT_BYTES = 256 * 1024;
const SESSION_MINS = 5 * 60;
const WEEK_MINS = 7 * 24 * 60;

// `agy usage --json`, verified against agy 1.5.23. Buckets decode one at a time so one malformed
// entry cannot hide the others.
const AgyUsageBucket = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  window: Schema.optional(Schema.String),
  remaining_fraction: Schema.Number,
  reset_time: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
  enabled: Schema.optional(Schema.Boolean),
});
type AgyUsageBucket = typeof AgyUsageBucket.Type;

const AgyUsageGroup = Schema.Struct({
  name: Schema.String,
  buckets: Schema.optional(Schema.Array(Schema.Unknown)),
});

const AgyUsageOutput = Schema.fromJsonString(
  Schema.Struct({
    status: Schema.String,
    command: Schema.optional(
      Schema.Struct({
        data: Schema.optional(
          Schema.Struct({ groups: Schema.optional(Schema.Array(Schema.Unknown)) }),
        ),
      }),
    ),
  }),
);

const decodeUsageOutput = Schema.decodeUnknownOption(AgyUsageOutput);
const decodeGroup = Schema.decodeUnknownOption(AgyUsageGroup);
const decodeBucket = Schema.decodeUnknownOption(AgyUsageBucket);

// The interactive `agy usage` text when the account is signed out (exit 1, empty stdout).
const SIGN_IN_REQUIRED = /please sign in|not signed in|sign in to view/i;

// Mirrors the variables the ACP launch removes, so account quota never reads an API key.
const REMOVED_ENVIRONMENT_KEYS = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "GEMINI_HOME",
  "AGY_ACP_FORCE_FILE_STORAGE",
  "AGY_CLI_DISABLE_AUTO_UPDATE",
  "BROWSER",
  "CHROME_CRASHPAD_PIPE_NAME",
]);

function poolLabel(groupName: string, bucketId: string): string {
  const text = `${groupName} ${bucketId}`;
  if (/claude|gpt|\b3p\b/i.test(text)) return "Claude/GPT";
  if (/argon/i.test(text)) return "Argon";
  if (/gemini/i.test(text)) return "Gemini";
  return groupName.replace(/\s+models?$/i, "").trim() || groupName;
}

function windowShape(
  bucket: AgyUsageBucket,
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
function resetsAtFor(bucket: AgyUsageBucket, remainingFraction: number): string | undefined {
  const text = bucket.reset_time?.trim();
  if (!text) return undefined;
  if (remainingFraction >= 1 && !bucket.description?.trim()) return undefined;
  const parsed = DateTime.make(text);
  if (Option.isNone(parsed) || DateTime.toEpochMillis(parsed.value) <= 0) return undefined;
  return DateTime.formatIso(parsed.value);
}

function bucketWindow(groupName: string, bucket: AgyUsageBucket): ServerProviderUsageWindow | null {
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
  return windows.size === 0 ? undefined : makeUsageLimits({ checkedAt, windows: windows.values() });
}

/** The environment `agy usage` runs with: the ACP profile's, without credentials from variables. */
export function antigravityUsageEnvironment(input: {
  readonly baseEnv: NodeJS.ProcessEnv;
  readonly geminiHome: string;
  readonly authMethod: string;
}): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(input.baseEnv)) {
    // Windows treats environment keys as case-insensitive. Remove aliases too.
    if (!REMOVED_ENVIRONMENT_KEYS.has(key.toUpperCase())) environment[key] = value;
  }
  return {
    ...providerProbeEnvironment(environment),
    // The ACP launch stores Google sign-ins in files only when it believes it runs over SSH.
    ...(input.authMethod === "oauth-personal"
      ? { SSH_CONNECTION: input.baseEnv.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0" }
      : {}),
    GEMINI_HOME: input.geminiHome,
    AGY_ACP_FORCE_FILE_STORAGE: "1",
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
  };
}

/**
 * Runs `agy usage --json`. A signed-out account reads as undefined so it never shows as a failure;
 * any other problem is `probeFailed`, which keeps the last good bars. Output never reaches messages.
 */
export const probeAntigravityUsageLimits = Effect.fn("probeAntigravityUsageLimits")(
  function* (input: {
    readonly command: string;
    readonly env: NodeJS.ProcessEnv;
    readonly checkedAt: string;
  }) {
    const failed = makeUnavailableUsageLimits({
      checkedAt: input.checkedAt,
      reason: "probeFailed",
    });
    const result = yield* spawnAndCollect(
      input.command,
      ChildProcess.make(input.command, ["usage", "--json"], {
        env: input.env,
        extendEnv: false,
        shell: false,
        stdin: "ignore",
      }),
      { maxStdoutBytes: MAX_USAGE_STDOUT_BYTES },
    ).pipe(Effect.timeoutOption(USAGE_PROBE_TIMEOUT), Effect.option);
    const collected = Option.flatten(result);
    if (Option.isNone(collected)) {
      yield* Effect.logDebug("Antigravity usage probe did not finish.");
      return failed;
    }
    const { code, stdout, stderr } = collected.value;
    if (code !== 0) {
      if (SIGN_IN_REQUIRED.test(stderr) || SIGN_IN_REQUIRED.test(stdout)) return undefined;
      yield* Effect.logDebug("Antigravity usage probe failed.").pipe(
        Effect.annotateLogs({ exitCode: code }),
      );
      return failed;
    }
    return parseAntigravityUsageOutput(stdout, input.checkedAt) ?? failed;
  },
);
