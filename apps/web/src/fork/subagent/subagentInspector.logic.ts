import type { ThreadStructureTurnItem } from "@t3tools/client-runtime/state/models";
import type { AntigravityRequestTelemetry } from "@t3tools/contracts/antigravityTelemetry";
import type { OmpSubagentMessageEntry } from "@t3tools/contracts/ompLiveControls";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import {
  subagentProcessEntries,
  type OmpSubagentProcessEntry,
} from "~/fork/timeline/ompLiveUi.logic";

export type SubagentStepOutcome =
  | {
      readonly kind: "timeout";
      readonly durationText: string | null;
      readonly durationMs: number | null;
    }
  | {
      readonly kind: "error";
      readonly code: string | null;
      readonly durationMs: number | null;
    }
  | {
      readonly kind: "count";
      readonly unit: "rows" | "lines" | "files" | "commits" | "matches";
      readonly count: number;
      readonly durationMs: number | null;
    }
  | {
      readonly kind: "duration";
      readonly durationMs: number;
    };

export interface SubagentStepRow extends OmpSubagentProcessEntry {
  readonly deltaMs: number | null;
  readonly preview: string | null;
  readonly outcome: SubagentStepOutcome | null;
  readonly isLongOutput: boolean;
}

export interface SubagentRawDiagnostics {
  readonly json: string;
  readonly truncated: boolean;
  readonly totalChars: number;
  readonly retryErrors: ReadonlyArray<string>;
  readonly messageCount: number;
  readonly relatedItemCount: number;
}

const TIMEOUT_PATTERN = /\b(?:timed?\s*out|etimedout|deadline\s+exceeded)\b/iu;
const TIMEOUT_DURATION_PATTERN =
  /(?:after|exceeded|timeout(?:\s+of)?)\s+(\d+(?:\.\d+)?\s*(?:ms|s|m))\b/iu;
const EXIT_CODE_PATTERN = /\bexit(?:ed)?(?:\s+with)?(?:\s+(?:code|status))?\s*[:=]?\s*(-?\d+)\b/iu;
const ERRNO_PATTERN =
  /\b(ENOENT|EACCES|EPERM|EISDIR|ECONNREFUSED|ECONNRESET|ENOTFOUND|HTTP\s*[45]\d{2})\b/u;
const FILES_CHANGED_PATTERN = /\b(\d+)\s+files?\s+changed\b/iu;
const COMMITS_PATTERN = /\b(\d+)\s+commits?\b/iu;
const MATCHES_PATTERN = /\b(\d+)\s+match(?:es)?\b/iu;
const PREVIEW_MAX_CHARS = 96;
const LONG_OUTPUT_LINES = 6;
const LONG_OUTPUT_CHARS = 360;
const MAX_RAW_JSON_CHARS = 200_000;

function firstLinePreview(text: string): string | null {
  const firstLine = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return null;
  return firstLine.length > PREVIEW_MAX_CHARS
    ? `${firstLine.slice(0, PREVIEW_MAX_CHARS - 1)}…`
    : firstLine;
}

function tryJsonArrayLength(text: string): number | null {
  if (!text.startsWith("[") || !text.endsWith("]") || text.length > 65_536) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.length : null;
  } catch {
    return null;
  }
}

function classifyStepOutcome(
  entry: OmpSubagentProcessEntry,
  deltaMs: number | null,
): SubagentStepOutcome | null {
  const text = entry.text;
  if (entry.isError) {
    if (TIMEOUT_PATTERN.test(text)) {
      const explicitDuration =
        TIMEOUT_DURATION_PATTERN.exec(text)?.[1]?.replace(/\s+/gu, "") ?? null;
      return {
        kind: "timeout",
        durationText: explicitDuration,
        durationMs: explicitDuration === null ? deltaMs : null,
      };
    }
    const errno = ERRNO_PATTERN.exec(text)?.[1]?.replace(/\s+/gu, " ") ?? null;
    if (errno !== null) {
      return { kind: "error", code: errno, durationMs: deltaMs };
    }
    const exitCode = EXIT_CODE_PATTERN.exec(text)?.[1] ?? null;
    if (exitCode !== null && exitCode !== "0") {
      return { kind: "error", code: `exit ${exitCode}`, durationMs: deltaMs };
    }
    return { kind: "error", code: null, durationMs: deltaMs };
  }

  if (entry.role === "toolResult" && text.length > 0) {
    const rows = tryJsonArrayLength(text);
    if (rows !== null) {
      return { kind: "count", unit: "rows", count: rows, durationMs: deltaMs };
    }
    const filesMatch = FILES_CHANGED_PATTERN.exec(text)?.[1];
    if (filesMatch !== undefined) {
      return { kind: "count", unit: "files", count: Number(filesMatch), durationMs: deltaMs };
    }
    const commitsMatch = COMMITS_PATTERN.exec(text)?.[1];
    if (commitsMatch !== undefined) {
      return { kind: "count", unit: "commits", count: Number(commitsMatch), durationMs: deltaMs };
    }
    const matchesCount = MATCHES_PATTERN.exec(text)?.[1];
    if (matchesCount !== undefined) {
      return { kind: "count", unit: "matches", count: Number(matchesCount), durationMs: deltaMs };
    }
    const nonEmptyLines = text.split(/\r?\n/u).filter((line) => line.trim().length > 0).length;
    if (nonEmptyLines >= 2) {
      return { kind: "count", unit: "lines", count: nonEmptyLines, durationMs: deltaMs };
    }
  }

  return deltaMs !== null ? { kind: "duration", durationMs: deltaMs } : null;
}

export function deriveSubagentStepRows(
  messages: ReadonlyArray<OmpSubagentMessageEntry>,
): ReadonlyArray<SubagentStepRow> {
  const entries = subagentProcessEntries(messages);
  let previousTimestamp: number | null = null;
  return entries.map((entry) => {
    const deltaMs =
      entry.timestamp !== null && previousTimestamp !== null && entry.timestamp >= previousTimestamp
        ? entry.timestamp - previousTimestamp
        : null;
    if (entry.timestamp !== null) {
      previousTimestamp = entry.timestamp;
    }
    const lineCount = entry.text.length === 0 ? 0 : entry.text.split(/\r?\n/u).length;
    return {
      ...entry,
      deltaMs,
      preview: firstLinePreview(entry.text),
      outcome: classifyStepOutcome(entry, deltaMs),
      isLongOutput:
        entry.role === "toolResult" &&
        (lineCount > LONG_OUTPUT_LINES || entry.text.length > LONG_OUTPUT_CHARS),
    };
  });
}

function formatUtcOrNull(value: DateTime.Utc | null | undefined): string | null {
  return value == null ? null : DateTime.formatIso(value);
}

function serializeTurnItem(item: ThreadStructureTurnItem): Record<string, unknown> {
  const record: Record<string, unknown> = { ...item };
  record.startedAt = formatUtcOrNull(item.startedAt);
  record.completedAt = formatUtcOrNull(item.completedAt);
  if ("updatedAt" in item) {
    record.updatedAt = formatUtcOrNull(item.updatedAt);
  }
  return record;
}

function collectRetryErrors(
  requests: ReadonlyArray<AntigravityRequestTelemetry> | undefined,
): ReadonlyArray<string> {
  if (!requests || requests.length === 0) return [];
  const seen = new Set<string>();
  const collected: Array<string> = [];
  for (const request of requests) {
    for (const raw of request.retryErrors) {
      const cleaned = raw.trim().replace(/\s+/gu, " ");
      if (cleaned.length === 0 || seen.has(cleaned)) continue;
      seen.add(cleaned);
      collected.push(cleaned);
    }
    const finalError = request.error.trim().replace(/\s+/gu, " ");
    if (finalError.length > 0 && !seen.has(finalError)) {
      seen.add(finalError);
      collected.push(finalError);
    }
  }
  return collected;
}

export function buildSubagentRawDiagnostics(input: {
  readonly agent: OrchestrationV2Subagent;
  readonly rawMessages?: ReadonlyArray<OmpSubagentMessageEntry> | undefined;
  readonly relatedTurnItems?: ReadonlyArray<ThreadStructureTurnItem> | undefined;
  readonly recentRequests?: ReadonlyArray<AntigravityRequestTelemetry> | undefined;
  readonly maxChars?: number;
}): SubagentRawDiagnostics {
  const { agent, rawMessages, relatedTurnItems, recentRequests } = input;
  const maxChars = Math.max(1_024, Math.trunc(input.maxChars ?? MAX_RAW_JSON_CHARS));
  const retryErrors = collectRetryErrors(recentRequests);
  const payload = {
    subagent: {
      ...agent,
      startedAt: formatUtcOrNull(agent.startedAt),
      completedAt: formatUtcOrNull(agent.completedAt),
      updatedAt: formatUtcOrNull(agent.updatedAt),
    },
    ...(retryErrors.length > 0 ? { sessionRequestErrors: retryErrors } : {}),
    ...(relatedTurnItems && relatedTurnItems.length > 0
      ? { turnItems: relatedTurnItems.map(serializeTurnItem) }
      : {}),
    ...(rawMessages !== undefined ? { messages: rawMessages } : {}),
  };

  const full = JSON.stringify(payload, null, 2);
  const truncated = full.length > maxChars;
  return {
    json: truncated ? `${full.slice(0, maxChars)}\n…` : full,
    truncated,
    totalChars: full.length,
    retryErrors,
    messageCount: rawMessages?.length ?? 0,
    relatedItemCount: relatedTurnItems?.length ?? 0,
  };
}
