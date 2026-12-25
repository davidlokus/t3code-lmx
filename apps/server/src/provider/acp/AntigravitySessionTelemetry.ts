// oxlint-disable effecttsgo/node-builtin-import -- node:sqlite and lstat read the native session files read-only.
import * as NodeFSP from "node:fs/promises";
import * as NodeSqlite from "node:sqlite";

import {
  ANTIGRAVITY_TELEMETRY_MAX_RECENT_REQUESTS,
  type AntigravityContextCategory,
  type AntigravityContextTelemetry,
  type AntigravityModelContextEntry,
  type AntigravityRequestTelemetry,
  type AntigravitySessionStatsTelemetry,
  type AntigravitySessionTelemetryResult,
  unavailableAntigravitySessionTelemetry,
} from "@t3tools/contracts/antigravityTelemetry";
import type { ProviderThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { resolveAntigravityInstanceDirectories } from "../antigravityAuthSupport.ts";
import { antigravityManagedPath, antigravityProfileRoot } from "./AntigravityProfilePaths.ts";

// fork: Ports the session telemetry algorithms of agy-powertools (lib/database.mjs, context.mjs,
// dashboard.mjs, analytics.mjs, session-parser.mjs) onto the native session files.

const SESSION_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const CACHE_LIMIT = 32;
const MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024;
const MAX_CATEGORY_CHILDREN = 32;
const MAX_RETRY_ERRORS = 5;
const MAX_ERROR_CHARS = 200;
const CHECKPOINT_STEP_TYPE = 23;
const CHECKPOINT_STATUS_DONE = 3;
const CHECKPOINT_STATUS_CLEARED = 5;

// Verified Antigravity model enums, independent of the generations in a conversation.
const KNOWN_MODEL_ENUMS = new Map<number, string>([
  [342, "GPT-OSS 120B (Medium)"],
  [1016, "Gemini 3.1 Pro (High)"],
  [1026, "Claude Opus 4.6 (Thinking)"],
  [1035, "Claude Sonnet 4.6 (Thinking)"],
  [1071, "Gemini 3.6 Flash (High)"],
  [1132, "Gemini 3.5 Flash (High)"],
  [1298, "Gemini 3.7 Flash"],
  [1318, "Gemini 3.8 Flash"],
  [1319, "Gemini 3.8 Flash (Medium)"],
  [1320, "Gemini 3.8 Flash"],
  [1401, "Claude Opus 5.5 (Medium)"],
  [1402, "Claude Opus 5.5 (High)"],
  [1417, "Gemini 4 Argon (High)"],
  [1418, "Gemini 4 Argon (Medium)"],
  [1419, "Gemini 4 Argon (Low)"],
  [1427, "Gemini 4 Carbon (High)"],
  [1437, "Gemini 4 Carbon (Medium)"],
  [1525, "Gemini 4 Hydrogen (High)"],
  [1526, "Gemini 4 Hydrogen (Medium)"],
  [1528, "Gemini 4 Hydrogen (XHigh)"],
  [1530, "Gemini 4 Hydrogen (High)"],
  [1532, "Gemini 4 Neon (High)"],
  [1533, "Gemini 4 Neon (Medium)"],
  [1535, "Gemini 4 Neon (XHigh)"],
  [1537, "Orchestrator (Neon)"],
  [1668, "Orchestrator (Argon)"],
  [1669, "Gemini 4 Hydrogen (Orchestrator)"],
]);

type ProtoValue = number | Uint8Array;
type ProtoFields = Map<number, Array<ProtoValue>>;

const EMPTY_FIELDS: ProtoFields = new Map();
const utf8 = new TextDecoder("utf-8");

/** Protobuf wire reader; callers skip fields they do not know. */
function decodeProtoFields(bytes: Uint8Array): ProtoFields {
  const result: ProtoFields = new Map();
  let offset = 0;
  const varint = () => {
    let value = 0;
    for (let shift = 0; shift < 70; shift += 7) {
      const byte = bytes[offset++];
      if (byte === undefined) throw new Error("Truncated protobuf varint");
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value >= 2 ** 63 ? value - 2 ** 64 : value;
    }
    throw new Error("Invalid protobuf varint");
  };
  while (offset < bytes.length) {
    const key = varint();
    const number = Math.floor(key / 8);
    const wire = key % 8;
    if (number <= 0) throw new Error("Invalid protobuf field");
    let value: ProtoValue;
    if (wire === 0) {
      value = varint();
    } else if (wire === 1 || wire === 2 || wire === 5) {
      const length = wire === 2 ? varint() : wire === 1 ? 8 : 4;
      if (length < 0 || length > bytes.length - offset) throw new Error("Truncated protobuf");
      value = bytes.subarray(offset, offset + length);
      offset += length;
    } else {
      throw new Error("Unsupported protobuf wire type");
    }
    const entries = result.get(number);
    if (entries === undefined) result.set(number, [value]);
    else entries.push(value);
  }
  return result;
}

const numberAt = (map: ProtoFields, field: number) => {
  const value = map.get(field)?.[0];
  return typeof value === "number" ? value : 0;
};
const bytesAt = (map: ProtoFields, field: number) => {
  const value = map.get(field)?.[0];
  return value instanceof Uint8Array ? value : undefined;
};
const nestedAt = (map: ProtoFields, field: number) => {
  const value = bytesAt(map, field);
  return value === undefined ? EMPTY_FIELDS : decodeProtoFields(value);
};
const stringAt = (map: ProtoFields, field: number) => {
  const value = bytesAt(map, field);
  return value === undefined ? "" : utf8.decode(value);
};
const messagesAt = (map: ProtoFields, field: number) =>
  (map.get(field) ?? []).flatMap((value) => (value instanceof Uint8Array ? [value] : []));
/** A protobuf Duration or Timestamp in milliseconds. */
const millisecondsOf = (value: ProtoValue | undefined): number | null => {
  if (!(value instanceof Uint8Array)) return null;
  const map = decodeProtoFields(value);
  return numberAt(map, 1) * 1000 + numberAt(map, 2) / 1e6;
};

interface RawContextChild {
  readonly label: string;
  readonly tokens: number;
}

interface RawContextGroup {
  readonly key: string;
  readonly label: string;
  readonly tokens: number;
  readonly children: ReadonlyArray<RawContextChild>;
}

interface AntigravityGeneration {
  readonly index: number;
  readonly executionId: string;
  readonly error: string;
  readonly stepIndices: ReadonlyArray<number>;
  readonly modelName: string;
  readonly modelEnum: number | null;
  readonly executionModelEnum: number | null;
  readonly role: string;
  readonly providerInputTokens: number | null;
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly outputTokens: number;
  readonly thinkingTokens: number;
  readonly responseTokens: number;
  readonly requestId: string;
  readonly retries: number;
  readonly retryErrors: ReadonlyArray<string>;
  readonly ttftMs: number | null;
  readonly streamingMs: number | null;
  readonly context: {
    readonly usedTokens: number;
    readonly maxTokens: number;
    readonly categories: ReadonlyArray<RawContextGroup>;
  } | null;
}

function decodePackedIndices(value: ProtoValue): ReadonlyArray<number> {
  if (typeof value === "number") return [value];
  const indices: Array<number> = [];
  let index = 0;
  let shift = 0;
  for (const byte of value) {
    index += (byte & 0x7f) * 2 ** shift;
    if (byte & 0x80) shift += 7;
    else {
      indices.push(index);
      index = 0;
      shift = 0;
    }
  }
  return indices;
}

// Field numbers verified against Antigravity 2.31.0's bundled descriptors and live session DBs.
function decodeAntigravityGeneration(index: number, bytes: Uint8Array): AntigravityGeneration {
  const generation = decodeProtoFields(bytes);
  const chat = nestedAt(generation, 1); // CortexStepGeneratorMetadata.chat_model
  const planExecute = nestedAt(nestedAt(generation, 3), 60); // CascadePlannerConfig.plan_execute
  const usage = nestedAt(chat, 4); // ChatModelMetadata.usage
  const context = nestedAt(nestedAt(chat, 9), 10); // ChatStartMetadata.context_window_metadata
  const breakdown = nestedAt(context, 3);
  const modelEnum = numberAt(chat, 3) || null;
  const executionModelEnum = numberAt(planExecute, 1) || null;
  let requestId = "";
  for (const entryBytes of messagesAt(chat, 20)) {
    const entry = decodeProtoFields(entryBytes);
    if (stringAt(entry, 1) === "request_id") {
      requestId = stringAt(entry, 2);
      break;
    }
  }
  return {
    index,
    executionId: stringAt(generation, 4),
    error: stringAt(generation, 5),
    stepIndices: (generation.get(2) ?? []).flatMap(decodePackedIndices),
    modelName:
      stringAt(chat, 21) ||
      stringAt(chat, 19) ||
      (modelEnum === null ? "" : (KNOWN_MODEL_ENUMS.get(modelEnum) ?? "")),
    modelEnum,
    executionModelEnum,
    role: executionModelEnum ? (modelEnum === executionModelEnum ? "execution" : "planner") : "",
    providerInputTokens:
      usage.has(2) || usage.has(5) ? numberAt(usage, 2) + numberAt(usage, 5) : null,
    inputTokens: numberAt(usage, 2),
    cacheReadTokens: numberAt(usage, 5),
    outputTokens: numberAt(usage, 3),
    thinkingTokens: numberAt(usage, 9),
    responseTokens: numberAt(usage, 10),
    requestId,
    retries: numberAt(chat, 14),
    retryErrors: messagesAt(chat, 17)
      .map((entry) => stringAt(decodeProtoFields(entry), 3))
      .filter(Boolean),
    ttftMs: millisecondsOf(chat.get(11)?.[0]),
    streamingMs: millisecondsOf(chat.get(12)?.[0]),
    context:
      numberAt(context, 4) > 0
        ? {
            usedTokens: numberAt(context, 1),
            maxTokens: numberAt(context, 4),
            categories: messagesAt(breakdown, 1).map((groupBytes, groupIndex) => {
              const group = decodeProtoFields(groupBytes);
              return {
                key: `group-${groupIndex}`,
                label: stringAt(group, 1),
                tokens: numberAt(group, 4),
                children: messagesAt(group, 5).map((childBytes) => {
                  const child = decodeProtoFields(childBytes);
                  return { label: stringAt(child, 1), tokens: numberAt(child, 3) };
                }),
              };
            }),
          }
        : null,
  };
}

function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    )
      cjk++;
  }
  return Math.ceil(cjk * 1.15 + (text.length - cjk) / 3.8);
}

function decodeCheckpointTokens(checkpoint: ProtoFields): number {
  let tokens = estimateTextTokens(stringAt(checkpoint, 5));
  for (const request of messagesAt(checkpoint, 30)) {
    tokens += estimateTextTokens(stringAt(decodeProtoFields(request), 1));
  }
  tokens += Math.min((checkpoint.get(14) ?? []).length, 200) * 35;
  return tokens > 0 ? Math.max(500, tokens) : 0;
}

/** Step payload field 30 with a summary (field 5) is a compaction; status 5 marks a cleared one. */
function classifyAntigravityCheckpoint(
  stepPayload: Uint8Array | null,
  options: {
    readonly status: number | null;
    readonly hasStatus: boolean;
    readonly hasPayload: boolean;
  },
): { readonly isCompaction: boolean; readonly summaryTokens: number } {
  const cleared = options.hasStatus && options.status === CHECKPOINT_STATUS_CLEARED;
  if (!options.hasPayload) {
    return {
      isCompaction:
        !options.hasStatus ||
        options.status === CHECKPOINT_STATUS_DONE ||
        options.status === CHECKPOINT_STATUS_CLEARED,
      summaryTokens: 0,
    };
  }
  if (stepPayload === null || stepPayload.length === 0) {
    return { isCompaction: cleared, summaryTokens: 0 };
  }
  try {
    const checkpoint = nestedAt(decodeProtoFields(stepPayload), 30);
    if (checkpoint.size > 0) {
      return stringAt(checkpoint, 5)
        ? { isCompaction: true, summaryTokens: decodeCheckpointTokens(checkpoint) }
        : { isCompaction: false, summaryTokens: 0 };
    }
    return { isCompaction: cleared, summaryTokens: 0 };
  } catch {
    return { isCompaction: false, summaryTokens: 0 };
  }
}

interface StepTimes {
  readonly createdMs: number | null;
  readonly viewableMs: number | null;
  readonly finishedMs: number | null;
  readonly completedMs: number | null;
  readonly startedMs: number | null;
}

interface CheckpointRequest {
  readonly stepIndex: number;
  readonly modelName: string;
  readonly requestId: string;
  readonly timestampMs: number | null;
  readonly durationMs: number | null;
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly outputTokens: number;
  readonly thinkingTokens: number;
  readonly isCompaction: boolean;
}

interface AntigravityDatabaseSnapshot {
  readonly generations: ReadonlyArray<AntigravityGeneration>;
  readonly times: ReadonlyMap<number, StepTimes>;
  readonly checkpointSteps: ReadonlyArray<number>;
  readonly latestCheckpoint: { readonly stepIndex: number; readonly summaryTokens: number } | null;
  readonly checkpointRequests: ReadonlyArray<CheckpointRequest>;
}

const finiteOrNull = (value: number | null | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const rowNumber = (row: Record<string, unknown>, key: string) => {
  const value = row[key];
  return typeof value === "number" ? value : typeof value === "bigint" ? Number(value) : null;
};
const rowBytes = (row: Record<string, unknown>, key: string) => {
  const value = row[key];
  return value instanceof Uint8Array ? value : null;
};

function readAntigravityDatabase(database: NodeSqlite.DatabaseSync): AntigravityDatabaseSnapshot {
  const generations: Array<AntigravityGeneration> = [];
  const coveredSteps = new Set<number>();
  const coveredRequestIds = new Set<string>();
  for (const row of database.prepare("SELECT idx, data FROM gen_metadata ORDER BY idx").all()) {
    const index = rowNumber(row, "idx");
    const data = rowBytes(row, "data");
    if (index === null || data === null) continue;
    try {
      const generation = decodeAntigravityGeneration(index, data);
      generations.push(generation);
      for (const step of generation.stepIndices) coveredSteps.add(step);
      if (generation.requestId) coveredRequestIds.add(generation.requestId);
    } catch {
      // An incomplete record is still being written.
    }
  }

  const generationModels = generations.flatMap((generation) =>
    generation.modelName
      ? [
          {
            step: generation.stepIndices.length > 0 ? Math.max(...generation.stepIndices) : -1,
            index: generation.index,
            modelEnum: generation.modelEnum,
            modelName: generation.modelName,
          },
        ]
      : [],
  );
  const resolvePrecedingModel = (stepIndex: number, modelEnum: number | null) => {
    type Candidate = (typeof generationModels)[number];
    let best: Candidate | null = null;
    let matching: Candidate | null = null;
    const later = (a: Candidate, b: Candidate | null) =>
      b === null || a.step > b.step || (a.step === b.step && a.index > b.index);
    for (const item of generationModels) {
      if (item.step < 0 || item.step >= stepIndex) continue;
      if (later(item, best)) best = item;
      if (modelEnum && item.modelEnum === modelEnum && later(item, matching)) matching = item;
    }
    return (
      matching?.modelName ||
      (modelEnum === null ? undefined : KNOWN_MODEL_ENUMS.get(modelEnum)) ||
      best?.modelName ||
      ""
    );
  };

  const columns = new Set(
    database
      .prepare("PRAGMA table_info(steps)")
      .all()
      .flatMap((column) => (typeof column.name === "string" ? [column.name] : [])),
  );
  const hasStepType = columns.has("step_type");
  const hasStatus = columns.has("status");
  const hasPayload = columns.has("step_payload");
  const times = new Map<number, StepTimes>();
  const checkpointRows: Array<{
    readonly index: number;
    readonly status: number | null;
    readonly metadata: ProtoFields | null;
    readonly times: StepTimes | null;
  }> = [];
  const stepQuery = hasStepType
    ? `SELECT idx, step_type${hasStatus ? ", status" : ""}, metadata FROM steps ORDER BY idx`
    : "SELECT idx, metadata FROM steps ORDER BY idx";
  for (const row of database.prepare(stepQuery).all()) {
    const index = rowNumber(row, "idx");
    if (index === null) continue;
    const isCheckpoint = hasStepType && rowNumber(row, "step_type") === CHECKPOINT_STEP_TYPE;
    const status = hasStatus ? rowNumber(row, "status") : null;
    try {
      const metadata = decodeProtoFields(rowBytes(row, "metadata") ?? new Uint8Array());
      const stepTimes: StepTimes = {
        createdMs: millisecondsOf(metadata.get(1)?.[0]),
        viewableMs: millisecondsOf(metadata.get(6)?.[0]),
        finishedMs: millisecondsOf(metadata.get(7)?.[0]),
        completedMs: millisecondsOf(metadata.get(8)?.[0]),
        startedMs: millisecondsOf(metadata.get(32)?.[0]),
      };
      times.set(index, stepTimes);
      if (isCheckpoint) checkpointRows.push({ index, status, metadata, times: stepTimes });
    } catch {
      if (isCheckpoint) checkpointRows.push({ index, status, metadata: null, times: null });
    }
  }

  const checkpointSteps: Array<number> = [];
  const checkpointRequests: Array<CheckpointRequest> = [];
  let latestCheckpoint: AntigravityDatabaseSnapshot["latestCheckpoint"] = null;
  const payloadStatement =
    hasPayload && checkpointRows.length > 0
      ? database.prepare("SELECT step_payload FROM steps WHERE idx = ?")
      : null;
  for (const row of checkpointRows) {
    let stepPayload: Uint8Array | null = null;
    if (payloadStatement !== null) {
      try {
        const payloadRow = payloadStatement.get(row.index);
        stepPayload = payloadRow === undefined ? null : rowBytes(payloadRow, "step_payload");
      } catch {
        stepPayload = null;
      }
    }
    const { isCompaction, summaryTokens } = classifyAntigravityCheckpoint(stepPayload, {
      status: row.status,
      hasStatus,
      hasPayload,
    });
    if (isCompaction) {
      checkpointSteps.push(row.index);
      if (!hasStatus || row.status === CHECKPOINT_STATUS_DONE) {
        latestCheckpoint = { stepIndex: row.index, summaryTokens };
      }
    }
    const metadata = row.metadata;
    if (metadata === null || coveredSteps.has(row.index)) continue;
    // Checkpoint LLM calls record usage in steps.metadata field 9 (mirrored in 28.2) without a
    // gen_metadata row. They stay out of the context window figures.
    const usage9 = metadata.has(9) ? nestedAt(metadata, 9) : EMPTY_FIELDS;
    const hasUsage9 =
      usage9.size > 0 &&
      (numberAt(usage9, 2) > 0 || numberAt(usage9, 3) > 0 || numberAt(usage9, 5) > 0);
    const usage = hasUsage9 ? usage9 : nestedAt(nestedAt(metadata, 28), 2);
    if (usage.size === 0) continue;
    const modelEnum = numberAt(usage, 1) || null;
    const inputTokens = numberAt(usage, 2);
    const outputTokens = numberAt(usage, 3);
    const cacheReadTokens = numberAt(usage, 5);
    const requestId = stringAt(usage, 7) || stringAt(usage, 11) || stringAt(metadata, 35);
    if (
      !(inputTokens > 0 || outputTokens > 0 || cacheReadTokens > 0) ||
      (requestId && coveredRequestIds.has(requestId))
    ) {
      continue;
    }
    const endMs = row.times?.completedMs ?? row.times?.finishedMs ?? null;
    const createdMs = finiteOrNull(row.times?.createdMs);
    const startAnchorMs = createdMs ?? finiteOrNull(row.times?.startedMs);
    if (requestId) coveredRequestIds.add(requestId);
    checkpointRequests.push({
      stepIndex: row.index,
      modelName: resolvePrecedingModel(row.index, modelEnum),
      requestId,
      timestampMs: startAnchorMs ?? finiteOrNull(endMs),
      durationMs:
        startAnchorMs !== null && endMs !== null && Number.isFinite(endMs) && endMs >= startAnchorMs
          ? endMs - startAnchorMs
          : null,
      inputTokens,
      cacheReadTokens,
      outputTokens,
      thinkingTokens: numberAt(usage, 9),
      isCompaction,
    });
  }
  return { generations, times, checkpointSteps, latestCheckpoint, checkpointRequests };
}

interface TranscriptToolCall {
  readonly name: string;
}

interface TranscriptStep {
  readonly stepIndex: number;
  readonly type: string;
  readonly content: string;
  readonly createdAt: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly outputTokens: number;
  readonly toolCalls: ReadonlyArray<TranscriptToolCall>;
}

const positive = (value: unknown) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
};

function parseAntigravityTranscript(text: string): ReadonlyArray<TranscriptStep> {
  const steps: Array<TranscriptStep> = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
    const step = value as Record<string, unknown>;
    const stepIndex = step.step_index;
    steps.push({
      stepIndex: typeof stepIndex === "number" && Number.isInteger(stepIndex) ? stepIndex : -1,
      type: typeof step.type === "string" ? step.type : "",
      content: typeof step.content === "string" ? step.content : "",
      createdAt: typeof step.created_at === "string" ? step.created_at : "",
      model: typeof step.model === "string" ? step.model : "",
      inputTokens: positive(step.input_tokens),
      cacheReadTokens: positive(step.cache_read_tokens),
      outputTokens: positive(step.output_tokens),
      toolCalls: Array.isArray(step.tool_calls)
        ? step.tool_calls.map((call) => ({
            name:
              call !== null &&
              typeof call === "object" &&
              "name" in call &&
              typeof call.name === "string"
                ? call.name
                : "tool",
          }))
        : [],
    });
  }
  return steps;
}

const hasProviderUsage = (generation: AntigravityGeneration | undefined) =>
  generation?.providerInputTokens != null &&
  Number.isFinite(generation.providerInputTokens) &&
  generation.providerInputTokens > 0;
const hasLandedContext = (generation: AntigravityGeneration) =>
  hasProviderUsage(generation) || Boolean(generation.context && generation.stepIndices.length > 0);

/** An attempt without steps or provider usage may only carry a pre-request estimate. */
function contextGenerations(generations: ReadonlyArray<AntigravityGeneration>) {
  const landed = generations.filter(hasLandedContext);
  return landed.length > 0 ? landed : generations.filter((generation) => generation.context);
}

/** Largest remainder apportionment: the counts always sum to `targetTotal`. */
export function apportionCounts(
  weights: ReadonlyArray<number>,
  targetTotal: number,
): Array<number> {
  const totalWeight = weights.reduce((sum, weight) => sum + Math.max(0, weight), 0);
  if (!(totalWeight > 0) || !(targetTotal > 0)) return weights.map(() => 0);
  const exact = weights.map((weight) => (targetTotal * Math.max(0, weight)) / totalWeight);
  const counts = exact.map(Math.floor);
  const order = exact
    .map((value, index) => ({ index, remainder: value - (counts[index] ?? 0) }))
    .toSorted((a, b) => b.remainder - a.remainder);
  const remaining = targetTotal - counts.reduce((sum, count) => sum + count, 0);
  for (let i = 0; i < remaining; i++) {
    const target = order[i % order.length];
    if (target !== undefined) counts[target.index] = (counts[target.index] ?? 0) + 1;
  }
  return counts;
}

const normalizeLabel = (value: string) => value.trim().toLowerCase();
const round1 = (value: number) => Number(value.toFixed(1));
const toInt = (value: number) => (Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0);
// The runtime writes "Mcp Tools"; the UI keys colors and copy off a stable slug.
const displayLabel = (label: string) => label.trim().replace(/\bMcp\b/g, "MCP");
const categoryKey = (label: string) =>
  normalizeLabel(label)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "other";
const isMessagesLabel = (label: string) => /^(?:chat\s+)?messages$/i.test(label.trim());

/** Keeps the largest children; the rest fold into one "Other" child so the sum stays exact. */
function capChildren(
  children: ReadonlyArray<AntigravityContextCategory["children"][number]>,
  percent: (tokens: number) => number | null,
): Array<AntigravityContextCategory["children"][number]> {
  if (children.length <= MAX_CATEGORY_CHILDREN) return [...children];
  const kept = children.slice(0, MAX_CATEGORY_CHILDREN - 1);
  const rest = children
    .slice(MAX_CATEGORY_CHILDREN - 1)
    .reduce((sum, child) => sum + child.tokens, 0);
  return [...kept, { label: "Other", tokens: rest, percent: percent(rest) }];
}

interface ContextGroup {
  readonly key: string;
  readonly label: string;
  readonly tokens: number;
  readonly children: ReadonlyArray<RawContextChild>;
}

interface ContextSnapshot {
  readonly usedTokens: number;
  readonly maxTokens: number | null;
  readonly reportedMaxTokens: number | null;
  readonly usedPercent: number | null;
  readonly freePercent: number | null;
  readonly compactedPending: boolean;
  readonly preCompactUsedTokens: number | null;
  readonly preCompactPercent: number | null;
  readonly categories: ReadonlyArray<AntigravityContextCategory>;
}

/** Usage and capacity come from the same generation; provider usage beats the client estimate. */
function antigravityContextSnapshot(
  generation: AntigravityGeneration | undefined,
  fallbackTokens: number,
  latestCheckpoint: AntigravityDatabaseSnapshot["latestCheckpoint"],
): ContextSnapshot {
  const metadata = generation?.context ?? null;
  const reportedMaxTokens = metadata !== null && metadata.maxTokens > 0 ? metadata.maxTokens : null;
  const hasActual = hasProviderUsage(generation);
  const baseUsedTokens = hasActual
    ? (generation?.providerInputTokens ?? 0)
    : Math.max(0, metadata?.usedTokens ?? fallbackTokens);
  const rawGroups: Array<ContextGroup> = (metadata?.categories ?? [])
    .flatMap((group): Array<ContextGroup> => {
      const skillChildren =
        normalizeLabel(group.label) === "system prompt"
          ? group.children.filter(
              (child) => normalizeLabel(child.label) === "skills" && child.tokens > 0,
            )
          : [];
      if (skillChildren.length === 0) return [group];
      const skillTokens = skillChildren.reduce((sum, child) => sum + child.tokens, 0);
      return [
        {
          ...group,
          children: group.children.filter((child) => normalizeLabel(child.label) !== "skills"),
          tokens: Math.max(0, group.tokens - skillTokens),
        },
        { key: "skills", label: "Skills", tokens: skillTokens, children: [] },
      ];
    })
    .filter((group) => Number.isFinite(group.tokens) && group.tokens > 0);

  const generationMaxStep =
    generation !== undefined && generation.stepIndices.length > 0
      ? Math.max(...generation.stepIndices)
      : -1;
  const isPostCompact =
    latestCheckpoint !== null &&
    Number.isFinite(latestCheckpoint.stepIndex) &&
    latestCheckpoint.stepIndex > generationMaxStep &&
    generationMaxStep >= 0 &&
    baseUsedTokens > 0;

  let usedTokens = baseUsedTokens;
  let groups = rawGroups;
  let compactedPending = false;
  let preCompactUsedTokens: number | null = null;
  let preCompactPercent: number | null = null;
  if (isPostCompact) {
    const summaryEstimate =
      latestCheckpoint.summaryTokens > 0
        ? latestCheckpoint.summaryTokens
        : Math.min(Math.round(baseUsedTokens * 0.12), 12000);
    const nonMessages = rawGroups.filter((group) => !isMessagesLabel(group.label));
    const fixedTokens =
      nonMessages.length > 0
        ? nonMessages.reduce((sum, group) => sum + Math.max(0, group.tokens), 0)
        : Math.min(Math.round(baseUsedTokens * 0.12), 18000);
    const estimatedTotal = fixedTokens + summaryEstimate;
    if (estimatedTotal < baseUsedTokens) {
      compactedPending = true;
      preCompactUsedTokens = baseUsedTokens;
      preCompactPercent =
        reportedMaxTokens !== null && baseUsedTokens <= reportedMaxTokens
          ? round1((baseUsedTokens / reportedMaxTokens) * 100)
          : null;
      usedTokens = estimatedTotal;
      groups =
        nonMessages.length > 0
          ? [
              ...nonMessages,
              {
                key: "chat-messages",
                label: "Chat Messages",
                tokens: summaryEstimate,
                children: [],
              },
            ]
          : [];
    }
  }

  // An inconsistent capacity cannot support an honest utilization percentage.
  const maxTokens =
    reportedMaxTokens !== null && usedTokens <= reportedMaxTokens ? reportedMaxTokens : null;
  const percent = (tokens: number) =>
    maxTokens !== null ? round1((tokens / maxTokens) * 100) : null;
  const total = groups.reduce((sum, group) => sum + Math.max(0, group.tokens), 0);
  // The provider reports only the total; category counts are apportioned estimates.
  const counts =
    total > 0
      ? apportionCounts(
          groups.map((group) => group.tokens),
          usedTokens,
        )
      : groups.map(() => 0);
  const usedKeys = new Set<string>();
  const categories: Array<AntigravityContextCategory> = groups.map((group, index) => {
    const tokens = total > 0 ? (counts[index] ?? 0) : group.tokens;
    const parentLabel = normalizeLabel(group.label);
    const validChildren = group.children
      .map((child) => ({ label: child.label.trim(), tokens: child.tokens }))
      .filter((child) => child.label && Number.isFinite(child.tokens) && child.tokens > 0);
    const effectiveChildren =
      validChildren.length === 1 && normalizeLabel(validChildren[0]?.label ?? "") === parentLabel
        ? []
        : validChildren;
    let children: Array<{ label: string; tokens: number; percent: number | null }> = [];
    if (effectiveChildren.length > 0 && tokens > 0) {
      const childCounts = apportionCounts(
        effectiveChildren.map((child) => child.tokens),
        tokens,
      );
      children = effectiveChildren
        .map((child, childIndex) => {
          const childTokens = childCounts[childIndex] ?? 0;
          return { label: child.label, tokens: childTokens, percent: percent(childTokens) };
        })
        .filter((child) => child.tokens > 0)
        .toSorted((a, b) => b.tokens - a.tokens);
      if (children.length === 1 && normalizeLabel(children[0]?.label ?? "") === parentLabel) {
        children = [];
      }
    }
    let key = group.key.startsWith("group-") ? categoryKey(group.label) : group.key;
    if (usedKeys.has(key)) key = `${key}-${index}`;
    usedKeys.add(key);
    return {
      key,
      label: displayLabel(group.label),
      tokens: toInt(tokens),
      reportedTokens: toInt(group.tokens),
      percent: percent(tokens),
      tone: "active",
      children: capChildren(children, percent),
    };
  });
  if (categories.length === 0 && usedTokens > 0) {
    categories.push({
      key: "input",
      label: "Input context",
      tokens: toInt(usedTokens),
      reportedTokens: toInt(usedTokens),
      percent: percent(usedTokens),
      tone: "active",
      children: [],
    });
  }
  const freeTokens = maxTokens === null ? null : maxTokens - usedTokens;
  if (freeTokens !== null) {
    categories.push({
      key: "free",
      label: "Free space",
      tokens: toInt(freeTokens),
      reportedTokens: toInt(freeTokens),
      percent: percent(freeTokens),
      tone: "free",
      children: [],
    });
  }
  return {
    usedTokens,
    maxTokens,
    reportedMaxTokens,
    usedPercent: percent(usedTokens),
    freePercent: freeTokens === null ? null : percent(freeTokens),
    compactedPending,
    preCompactUsedTokens,
    preCompactPercent,
    categories,
  };
}

function shortModelName(name: string): string {
  const clean = name.replace(/\s*\([^)]*\)\s*/g, " ").trim();
  if (!clean) return "Unknown";
  const gemini4 = clean.match(/^gemini[\s-]+4[\s-]+([a-z0-9]+)/i);
  if (gemini4?.[1]) {
    return gemini4[1].charAt(0).toUpperCase() + gemini4[1].slice(1).toLowerCase();
  }
  const geminiVersion = clean.match(/^gemini[\s-]+(\d+(?:\.\d+)?)[\s-]+(pro|flash)/i);
  if (geminiVersion?.[1] && geminiVersion[2]) {
    const tier = geminiVersion[2];
    return `${geminiVersion[1]} ${tier.charAt(0).toUpperCase()}${tier.slice(1).toLowerCase()}`;
  }
  return clean.replace(/-(?:high|xhigh|medium|low|trial|n)$/i, "");
}

function antigravityModelContexts(
  generations: ReadonlyArray<AntigravityGeneration>,
  checkpointSteps: ReadonlyArray<number>,
  snapshot: ContextSnapshot | null,
): {
  readonly models: ReadonlyArray<AntigravityModelContextEntry>;
  readonly hasOrchestrator: boolean;
  readonly compactions: number;
} {
  const hasModelUsage = (generation: AntigravityGeneration) =>
    Boolean(generation.modelName) &&
    (hasProviderUsage(generation) || (generation.context?.usedTokens ?? 0) > 0);
  // A canceled attempt can still carry the only execution-model mapping.
  const roleEvidence = generations.filter(hasModelUsage);
  const knownExecutionEnum =
    roleEvidence.find((generation) => generation.executionModelEnum)?.executionModelEnum ?? null;
  const hasOrchestrator =
    knownExecutionEnum !== null ||
    roleEvidence.some(
      (generation) =>
        generation.role === "execution" ||
        generation.role === "planner" ||
        /orchestrator/i.test(generation.modelName),
    );
  const entries = new Map<string, AntigravityModelContextEntry>();
  let lastKey = "";
  for (const generation of contextGenerations(generations).filter(hasModelUsage)) {
    const used = hasProviderUsage(generation)
      ? (generation.providerInputTokens ?? 0)
      : (generation.context?.usedTokens ?? 0);
    const rawMax =
      generation.context !== null && generation.context.maxTokens > 0
        ? generation.context.maxTokens
        : null;
    const maxTokens = rawMax !== null && used <= rawMax ? rawMax : null;
    const inferredRole =
      generation.role ||
      (knownExecutionEnum !== null && generation.modelEnum
        ? generation.modelEnum === knownExecutionEnum
          ? "execution"
          : "planner"
        : "");
    const role = hasOrchestrator ? inferredRole || "planner" : "";
    const shortName = shortModelName(generation.modelName);
    const key = `${role}:${shortName.toLowerCase()}`;
    const previous = entries.get(key);
    let compactions = previous?.compactions ?? 0;
    if (
      hasLandedContext(generation) &&
      previous !== undefined &&
      previous.usedTokens > 0 &&
      used < previous.usedTokens * 0.72 &&
      previous.usedTokens - used > 30000
    ) {
      compactions++;
    }
    const resolvedMax = maxTokens ?? previous?.maxTokens ?? null;
    entries.set(key, {
      key,
      role,
      shortName,
      fullName: generation.modelName,
      usedTokens: toInt(used),
      maxTokens: resolvedMax,
      usedPercent: resolvedMax ? round1((used / resolvedMax) * 100) : null,
      compactions,
      isCurrent: false,
    });
    lastKey = key;
  }
  const models = [...entries.values()].map((entry) => {
    const isCurrent = entry.key === lastKey;
    if (isCurrent && snapshot?.compactedPending && snapshot.usedTokens > 0) {
      const resolvedMax = snapshot.maxTokens ?? entry.maxTokens;
      return {
        ...entry,
        isCurrent,
        usedTokens: toInt(snapshot.usedTokens),
        maxTokens: resolvedMax,
        usedPercent: resolvedMax
          ? round1((snapshot.usedTokens / resolvedMax) * 100)
          : entry.usedPercent,
      };
    }
    return { ...entry, isCurrent };
  });
  const detected = models.reduce((sum, entry) => sum + entry.compactions, 0);
  const compactions = Math.max(checkpointSteps.length, detected);
  const only = models.length === 1 ? models[0] : undefined;
  if (only !== undefined && compactions > only.compactions) {
    models[0] = { ...only, compactions };
  }
  return { models, hasOrchestrator, compactions };
}

/** A tiny final stream after a long buffered wait measures the flush, not decoding. */
function isBufferedTailFlush(
  outputTokens: number,
  streamingMs: number | null,
  durationMs: number | null,
): boolean {
  return (
    durationMs !== null &&
    durationMs > 0 &&
    streamingMs !== null &&
    streamingMs < 1500 &&
    streamingMs / durationMs < 0.06 &&
    outputTokens >= 500
  );
}

export function resolveRequestSpeed(input: {
  readonly outputTokens: number;
  readonly ttftMs: number | null;
  readonly streamingMs: number | null;
  readonly durationMs?: number | null;
}) {
  const outputTokens = Number.isFinite(input.outputTokens) ? input.outputTokens : 0;
  const durationMs =
    input.durationMs != null
      ? input.durationMs
      : input.ttftMs !== null && input.streamingMs !== null
        ? input.ttftMs + input.streamingMs
        : null;
  const bufferedTail = isBufferedTailFlush(outputTokens, input.streamingMs, durationMs);
  const isStreamed =
    input.streamingMs !== null && input.streamingMs >= 500 && outputTokens >= 20 && !bufferedTail;
  const tpsDurationMs = isStreamed ? input.streamingMs : durationMs;
  const tps =
    outputTokens > 0 && tpsDurationMs !== null && tpsDurationMs > 0
      ? round1((outputTokens * 1000) / tpsDurationMs)
      : null;
  const wholeTps =
    outputTokens > 0 && durationMs !== null && durationMs > 0
      ? round1((outputTokens * 1000) / durationMs)
      : null;
  const tpsMode: "stream" | "whole" | null = tps === null ? null : isStreamed ? "stream" : "whole";
  return { durationMs, tpsDurationMs, tps, wholeTps, tpsMode };
}

interface SpeedRow {
  readonly kind: AntigravityRequestTelemetry["kind"];
  readonly outputTokens: number;
  readonly ttftMs: number | null;
  readonly streamingMs: number | null;
  readonly durationMs: number | null;
  readonly tpsDurationMs: number | null;
  readonly tps: number | null;
  readonly wholeTps: number | null;
  readonly tpsMode: "stream" | "whole" | null;
}

/** Peak decode speed among sustained streams, with an IQR upper fence against outliers. */
export function robustPeakTps(rows: ReadonlyArray<SpeedRow>): number | null {
  const minStreamMs = 3000;
  const minOutputTokens = 100;
  const iqrFactor = 1.5;
  const minSamplesForFence = 5;
  const valid: Array<{
    outputTokens: number;
    streamingMs: number | null;
    tpsMode: "stream" | "whole" | null;
    tps: number;
    wholeTps: number | null;
  }> = [];
  for (const row of rows) {
    if (row.kind !== "generation") continue;
    const outputTokens = row.outputTokens;
    if (!(outputTokens > 0)) continue;
    const fullDuration =
      row.durationMs !== null && Number.isFinite(row.durationMs) && row.durationMs > 0
        ? row.durationMs
        : row.ttftMs !== null && row.streamingMs !== null && row.ttftMs + row.streamingMs > 0
          ? row.ttftMs + row.streamingMs
          : null;
    const bufferedTail =
      (row.tpsMode === "stream" ||
        (row.tpsMode === null &&
          row.tpsDurationMs !== null &&
          row.streamingMs !== null &&
          row.tpsDurationMs === row.streamingMs)) &&
      isBufferedTailFlush(outputTokens, row.streamingMs, fullDuration);
    const tpsMode = bufferedTail ? "whole" : row.tpsMode;
    const speedDuration = bufferedTail
      ? fullDuration
      : row.tpsDurationMs !== null && row.tpsDurationMs > 0
        ? row.tpsDurationMs
        : fullDuration;
    if (speedDuration === null || !(speedDuration > 0)) continue;
    const wholeTps =
      row.wholeTps !== null && Number.isFinite(row.wholeTps) && row.wholeTps > 0
        ? row.wholeTps
        : fullDuration !== null && fullDuration > 0
          ? round1((outputTokens * 1000) / fullDuration)
          : null;
    const tps = bufferedTail
      ? wholeTps
      : row.tps !== null && Number.isFinite(row.tps)
        ? row.tps
        : (outputTokens * 1000) / speedDuration;
    if (tps === null || !(tps > 0) || !Number.isFinite(tps)) continue;
    valid.push({ outputTokens, streamingMs: row.streamingMs, tpsMode, tps, wholeTps });
  }
  if (valid.length === 0) return null;
  const sustained = valid.filter(
    (row) =>
      row.streamingMs !== null &&
      row.streamingMs >= minStreamMs &&
      row.outputTokens >= minOutputTokens &&
      row.tpsMode !== "whole",
  );
  const pool = sustained.length > 0 ? sustained : valid;
  const maxOf = (list: ReadonlyArray<{ tps: number }>) =>
    list.reduce<number | null>(
      (peak, row) => (peak === null || row.tps > peak ? row.tps : peak),
      null,
    );
  if (pool.length < minSamplesForFence) return maxOf(pool);
  const sorted = pool.map((row) => row.tps).toSorted((a, b) => a - b);
  const quantile = (p: number) => {
    const position = (sorted.length - 1) * p;
    const lo = sorted[Math.floor(position)] ?? 0;
    const hi = sorted[Math.ceil(position)] ?? 0;
    return lo + (hi - lo) * (position - Math.floor(position));
  };
  const q1 = quantile(0.25);
  const q3 = quantile(0.75);
  const fence = Math.max(q3 + iqrFactor * (q3 - q1), q3 * 1.25);
  const accepted = pool.filter(
    (row) => row.tps <= fence || (row.wholeTps !== null && row.wholeTps >= row.tps * 0.5),
  );
  return accepted.length > 0 ? maxOf(accepted) : (sorted.at(-1) ?? null);
}

/** Genuine TTFTs win; buffered-flush TTFTs only stand in when no genuine sample exists. */
export function summarizeTtftValues(
  genuineValues: ReadonlyArray<number>,
  fallbackValues: ReadonlyArray<number>,
) {
  const pool = genuineValues.length > 0 ? genuineValues : fallbackValues;
  const sorted = pool.toSorted((a, b) => a - b);
  const percentile = (p: number) => {
    if (sorted.length === 0) return null;
    const position = (sorted.length - 1) * p;
    const lo = sorted[Math.floor(position)] ?? 0;
    const hi = sorted[Math.ceil(position)] ?? 0;
    return Math.round(lo + (hi - lo) * (position - Math.floor(position)));
  };
  const last = pool.at(-1);
  return {
    avgTtftMs:
      pool.length > 0
        ? Math.round(pool.reduce((sum, value) => sum + value, 0) / pool.length)
        : null,
    p50TtftMs: percentile(0.5),
    p90TtftMs: percentile(0.9),
    lastTtftMs: last === undefined ? null : Math.round(last),
  };
}

/** Groups requests for peak speed: effort variants of one model share an identity. */
function modelIdentityId(label: string): string {
  const raw = label.trim();
  const orchestrator = raw.match(/^orchestrator(?:\s*\(([^)]+)\)|\s+(.+))?$/i);
  if (orchestrator) {
    const tail = (orchestrator[1] || orchestrator[2] || "")
      .replace(/\([^)]*\)/g, "")
      .replace(/\s+(low|medium|high|xhigh|extra\s+high|max|minimal|thinking)$/i, "")
      .trim()
      .toLowerCase();
    if (/claude/i.test(tail)) {
      return `orchestrator-${tail
        .replace(/\s+/g, "-")
        .replace(/(claude-(?:opus|sonnet|haiku)-\d+)\.(\d+)/, "$1-$2")}`;
    }
    const gemini4 = tail.match(/(?:gemini[\s-]*4[\s-]*)?(neon|carbon|argon|hydrogen)$/);
    const variant = gemini4?.[1] ?? tail.replace(/\s+/g, "-");
    return !variant || variant === "carbon"
      ? "gemini-pro-orchestrator"
      : `gemini-pro-orchestrator-${variant}`;
  }
  return raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-(low|medium|high|xhigh|extra-high|max|minimal)$/, "")
    .replace(/(claude-(?:opus|sonnet|haiku)-\d+)\.(\d+)/, "$1-$2");
}

interface RequestEvent extends SpeedRow {
  readonly id: string;
  readonly stepIndex: number | null;
  readonly timestampMs: number | null;
  readonly model: string;
  readonly role: string;
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly thinkingTokens: number;
  readonly retries: number;
  readonly retryErrors: ReadonlyArray<string>;
  readonly error: string;
}

function requestEvents(
  database: AntigravityDatabaseSnapshot,
  conversationId: string,
): Array<RequestEvent> {
  const generations = database.generations.filter(
    (generation) =>
      generation.modelName ||
      generation.error ||
      generation.outputTokens > 0 ||
      generation.inputTokens > 0 ||
      generation.cacheReadTokens > 0,
  );
  const knownExecutionEnum =
    generations.find((generation) => generation.executionModelEnum)?.executionModelEnum ?? null;
  const generationEvents = generations.map((generation): RequestEvent => {
    const created = generation.stepIndices
      .map((index) => database.times.get(index)?.createdMs)
      .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    const timestampMs = created.length > 0 ? Math.min(...created) : null;
    const role =
      generation.role ||
      (knownExecutionEnum !== null && generation.modelEnum
        ? generation.modelEnum === knownExecutionEnum
          ? "execution"
          : "planner"
        : "");
    // Streamed responses exclude TTFT so slow prefill does not distort decode speed.
    const speed = resolveRequestSpeed({
      outputTokens: generation.outputTokens,
      ttftMs: generation.ttftMs,
      streamingMs: generation.streamingMs,
    });
    const stepIndex = generation.stepIndices.reduce<number | null>(
      (first, index) =>
        Number.isInteger(index) && (first === null || index < first) ? index : first,
      null,
    );
    return {
      id:
        generation.requestId ||
        `${conversationId}:${generation.executionId}:${generation.index}:${timestampMs}:${generation.modelName}`,
      kind: "generation",
      stepIndex,
      timestampMs,
      model: generation.modelName,
      role,
      inputTokens: generation.inputTokens,
      cacheReadTokens: generation.cacheReadTokens,
      outputTokens: generation.outputTokens,
      thinkingTokens: generation.thinkingTokens,
      ttftMs: generation.ttftMs,
      streamingMs: generation.streamingMs,
      ...speed,
      retries: generation.retries,
      retryErrors: generation.retryErrors,
      error: generation.error,
    };
  });
  const checkpointEvents = database.checkpointRequests.map((checkpoint): RequestEvent => {
    const kind = checkpoint.isCompaction ? "compaction" : "checkpoint";
    return {
      id:
        checkpoint.requestId ||
        `checkpoint:${conversationId}:${checkpoint.stepIndex}:${checkpoint.timestampMs ?? 0}`,
      kind,
      stepIndex: checkpoint.stepIndex,
      timestampMs: checkpoint.timestampMs,
      model: checkpoint.modelName,
      role: kind,
      inputTokens: checkpoint.inputTokens,
      cacheReadTokens: checkpoint.cacheReadTokens,
      outputTokens: checkpoint.outputTokens,
      thinkingTokens: checkpoint.thinkingTokens,
      ttftMs: null,
      streamingMs: null,
      ...resolveRequestSpeed({
        outputTokens: checkpoint.outputTokens,
        ttftMs: null,
        streamingMs: null,
        durationMs: checkpoint.durationMs,
      }),
      retries: 0,
      retryErrors: [],
      error: "",
    };
  });
  if (checkpointEvents.length === 0) return generationEvents;
  return [...generationEvents, ...checkpointEvents].toSorted(
    (a, b) =>
      (a.timestampMs ?? 0) - (b.timestampMs ?? 0) || (a.stepIndex ?? 0) - (b.stepIndex ?? 0),
  );
}

const requestRetryErrors = (request: RequestEvent) =>
  request.retryErrors.filter((error) => error.trim() && error !== request.error);

interface Turn {
  readonly stepIndexStart: number;
  stepIndexEnd: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  hasAssistantText: boolean;
  toolCallCount: number;
  stepModel: string;
  readonly selectedModel: string;
}

const elapsed = (start: number | null | undefined, end: number | null | undefined) =>
  typeof start === "number" &&
  typeof end === "number" &&
  Number.isFinite(start) &&
  Number.isFinite(end) &&
  end >= start
    ? end - start
    : null;

function countSessionErrors(
  requests: ReadonlyArray<RequestEvent>,
  generations: ReadonlyArray<AntigravityGeneration>,
  errors: ReadonlyArray<{ readonly stepIndex: number; readonly message: string }>,
  generationOwners: ReadonlyMap<AntigravityGeneration, number>,
  ownerOf: (index: number) => number,
): number {
  const failedRequests = requests.filter((request) => request.error);
  if (failedRequests.length === 0 || errors.length === 0) {
    return failedRequests.length + errors.length;
  }
  const failedSteps = new Set(
    failedRequests.flatMap((request) =>
      request.stepIndex !== null && Number.isInteger(request.stepIndex) ? [request.stepIndex] : [],
    ),
  );
  const unindexedFailures: Array<AntigravityGeneration> = [];
  const executionTurns = new Map<string, Set<number>>();
  for (const generation of generations) {
    const turn = generationOwners.get(generation);
    if (generation.executionId && turn !== undefined) {
      const owners = executionTurns.get(generation.executionId) ?? new Set<number>();
      owners.add(ownerOf(turn));
      executionTurns.set(generation.executionId, owners);
    }
    if (!generation.error) continue;
    const indices = generation.stepIndices.filter(Number.isInteger);
    if (indices.length > 0) for (const index of indices) failedSteps.add(index);
    else unindexedFailures.push(generation);
  }
  const remaining = errors.filter((error) => !failedSteps.has(error.stepIndex));
  if (unindexedFailures.length === 0) return failedRequests.length + remaining.length;

  const normalize = (text: string) =>
    text
      .trim()
      .toLowerCase()
      .replace(/^error:\s*/, "")
      .replace(/\s+/g, " ");
  const byMessage = new Map<string, Array<{ turn: number; matched: boolean }>>();
  for (const error of remaining) {
    const message = normalize(error.message);
    if (!message) continue;
    const list = byMessage.get(message) ?? [];
    list.push({ turn: ownerOf(error.stepIndex), matched: false });
    byMessage.set(message, list);
  }
  let duplicates = 0;
  // A step-less generation has no timestamp; prefer turn evidence from its execution, else match
  // only when the message points at a single turn.
  const pending: Array<Array<{ turn: number; matched: boolean }>> = [];
  for (const generation of unindexedFailures) {
    const matches = byMessage.get(normalize(generation.error));
    if (matches === undefined || matches.length === 0) continue;
    const owners = executionTurns.get(generation.executionId);
    if (owners?.size === 1) {
      const match = matches.find((candidate) => !candidate.matched && owners.has(candidate.turn));
      if (match !== undefined) {
        match.matched = true;
        duplicates++;
      }
    } else if (matches.every((candidate) => candidate.turn === matches[0]?.turn)) {
      pending.push(matches);
    }
  }
  for (const matches of pending) {
    const match = matches.find((candidate) => !candidate.matched);
    if (match !== undefined) {
      match.matched = true;
      duplicates++;
    }
  }
  return failedRequests.length + remaining.length - duplicates;
}

const truncate = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

function buildAntigravitySessionTelemetry(input: {
  readonly conversationId: string;
  readonly database: AntigravityDatabaseSnapshot;
  readonly steps: ReadonlyArray<TranscriptStep>;
  readonly updatedAt: string;
}): AntigravitySessionTelemetryResult {
  const { conversationId, database, steps } = input;
  const generations = database.generations;
  const turns: Array<Turn> = [];
  let turn: Turn | undefined;
  let selectedModel = "";
  let latestInput = 0;
  let latestCache = 0;
  let latestOutput = 0;
  let totalInput = 0;
  let totalCache = 0;
  let totalOutput = 0;
  let toolCount = 0;
  let modelTimeMs = 0;
  let timedOutputTokens = 0;
  let generationTimeMs = 0;
  const ttfts: Array<number> = [];
  const toolIntervals: Array<[number, number]> = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (step === undefined) continue;
    const timing = database.times.get(step.stepIndex);
    const createdMs =
      timing?.createdMs ?? (step.createdAt ? finiteOrNull(Date.parse(step.createdAt)) : null);
    if (step.type === "USER_INPUT") {
      if (/^Error: The stream was interrupted/i.test(step.content)) continue;
      const selected = step.content.match(
        /changed setting `Model Selection` from .*? to ([^\n]+?)\./,
      );
      if (selected?.[1]) selectedModel = selected[1].trim();
      turn = {
        stepIndexStart: step.stepIndex,
        stepIndexEnd: step.stepIndex,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        hasAssistantText: false,
        toolCallCount: 0,
        stepModel: "",
        selectedModel,
      };
      turns.push(turn);
      continue;
    }
    if (turn !== undefined) turn.stepIndexEnd = step.stepIndex;
    if (step.type !== "PLANNER_RESPONSE") continue;
    if (turn !== undefined && step.model) turn.stepModel = step.model;
    const { inputTokens: input, cacheReadTokens: cached, outputTokens: output } = step;
    totalInput += input;
    totalCache += cached;
    totalOutput += output;
    if (turn !== undefined) {
      turn.inputTokens += input;
      turn.cacheReadTokens += cached;
      turn.outputTokens += output;
      if (step.content) turn.hasAssistantText = true;
    }
    if (input + cached + output > 0) {
      latestInput = input;
      latestCache = cached;
      latestOutput = output;
    }
    if (output > 0) {
      modelTimeMs += elapsed(createdMs, timing?.finishedMs ?? timing?.completedMs) ?? 0;
      const streamMs = elapsed(timing?.viewableMs, timing?.finishedMs);
      if (streamMs !== null && streamMs > 0) {
        timedOutputTokens += output;
        generationTimeMs += streamMs;
        const ttft = elapsed(createdMs, timing?.viewableMs);
        if (ttft !== null) ttfts.push(ttft);
      }
    }
    toolCount += step.toolCalls.length;
    if (turn !== undefined) turn.toolCallCount += step.toolCalls.length;
    for (let c = 0; c < step.toolCalls.length; c++) {
      const result = steps[i + 1 + c];
      const content = result?.type === "GENERIC" ? result.content : "";
      const resultTiming = result === undefined ? undefined : database.times.get(result.stepIndex);
      const matchTime = (label: string) => {
        const match = content.match(new RegExp(`${label}:\\s*([^\\r\\n]+)`));
        return match?.[1] ? finiteOrNull(Date.parse(match[1])) : null;
      };
      const start = resultTiming?.startedMs ?? matchTime("Created At");
      const end = resultTiming?.completedMs ?? matchTime("Completed At");
      if (start !== null && end !== null && elapsed(start, end) !== null) {
        toolIntervals.push([start, end]);
      }
    }
  }

  // Resolve request ownership against the transcript's ordered, disjoint turn ranges.
  const ownerOf = (index: number) => {
    if (!Number.isInteger(index)) return -1;
    let lo = 0;
    let hi = turns.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((turns[mid]?.stepIndexEnd ?? 0) < index) lo = mid + 1;
      else hi = mid;
    }
    return (turns[lo]?.stepIndexStart ?? Number.POSITIVE_INFINITY) <= index ? lo : -1;
  };
  const generationOwners = new Map<AntigravityGeneration, number>();
  const turnsWithGenerations = new Set<Turn>();
  for (const generation of generations) {
    let owner = -1;
    for (const index of generation.stepIndices) {
      const candidate = ownerOf(index);
      if (candidate >= 0 && (owner < 0 || candidate < owner)) owner = candidate;
    }
    const ownerTurn = turns[owner];
    if (ownerTurn === undefined) continue;
    generationOwners.set(generation, ownerTurn.stepIndexStart);
    turnsWithGenerations.add(ownerTurn);
  }
  // A compaction-only turn names its checkpoint requests after the model selected before it.
  const checkpointModels = new Map<number, string>();
  {
    const checkpointsByTurn = new Map<Turn, Array<CheckpointRequest>>();
    for (const checkpoint of database.checkpointRequests) {
      const owner = turns[ownerOf(checkpoint.stepIndex)];
      if (
        owner === undefined ||
        turnsWithGenerations.has(owner) ||
        owner.inputTokens ||
        owner.cacheReadTokens ||
        owner.outputTokens ||
        owner.hasAssistantText ||
        owner.toolCallCount
      ) {
        continue;
      }
      const list = checkpointsByTurn.get(owner) ?? [];
      list.push(checkpoint);
      checkpointsByTurn.set(owner, list);
    }
    let precedingModel = "";
    for (const candidate of turns) {
      const fallback = candidate.selectedModel || precedingModel;
      for (const checkpoint of checkpointsByTurn.get(candidate) ?? []) {
        if (!checkpoint.modelName && fallback) checkpointModels.set(checkpoint.stepIndex, fallback);
      }
      precedingModel = candidate.stepModel || precedingModel;
    }
  }

  const mergedIntervals = toolIntervals.toSorted((a, b) => a[0] - b[0]);
  let toolTimeMs = 0;
  let interval: [number, number] | null = null;
  for (const next of mergedIntervals) {
    if (interval === null || next[0] > interval[1]) {
      if (interval !== null) toolTimeMs += interval[1] - interval[0];
      interval = [next[0], next[1]];
    } else {
      interval[1] = Math.max(interval[1], next[1]);
    }
  }
  if (interval !== null) toolTimeMs += interval[1] - interval[0];

  const latestGeneration = contextGenerations(generations).at(-1);
  const providerTimings = generations.filter(
    (generation) => generation.ttftMs !== null || generation.streamingMs !== null,
  );
  const bufferedTtfts: Array<number> = [];
  if (providerTimings.length > 0) {
    modelTimeMs = providerTimings.reduce(
      (sum, generation) => sum + positive(generation.ttftMs) + positive(generation.streamingMs),
      0,
    );
    const timed = providerTimings.filter(
      (generation) => generation.outputTokens > 0 && (generation.streamingMs ?? 0) > 0,
    );
    generationTimeMs = timed.reduce((sum, generation) => sum + (generation.streamingMs ?? 0), 0);
    timedOutputTokens = timed.reduce((sum, generation) => sum + generation.outputTokens, 0);
    ttfts.length = 0;
    for (const generation of timed) {
      const ttftMs = generation.ttftMs;
      if (ttftMs === null || !(ttftMs > 0)) continue;
      const streamingMs = generation.streamingMs ?? 0;
      const buffered = isBufferedTailFlush(
        generation.outputTokens,
        streamingMs,
        ttftMs + streamingMs,
      );
      (buffered ? bufferedTtfts : ttfts).push(ttftMs);
    }
  }
  for (const checkpoint of database.checkpointRequests) {
    modelTimeMs += positive(checkpoint.durationMs);
  }

  const snapshot = antigravityContextSnapshot(
    latestGeneration,
    latestInput + latestCache,
    database.latestCheckpoint,
  );
  const multiModel = antigravityModelContexts(generations, database.checkpointSteps, snapshot);
  const requests = requestEvents(database, conversationId).map((request) =>
    !request.model && request.kind !== "generation" && request.stepIndex !== null
      ? { ...request, model: checkpointModels.get(request.stepIndex) ?? "" }
      : request,
  );

  let requestInput = 0;
  let requestCache = 0;
  let requestOutput = 0;
  for (const request of requests) {
    requestInput += positive(request.inputTokens);
    requestCache += positive(request.cacheReadTokens);
    requestOutput += positive(request.outputTokens);
  }
  if (requestInput + requestCache + requestOutput > 0) {
    totalInput = requestInput;
    totalCache = requestCache;
    totalOutput = requestOutput;
  }
  const totalInputAndCache = totalInput + totalCache;
  const errors = steps
    .filter((step) => step.type === "ERROR_MESSAGE")
    .map((step) => ({ stepIndex: step.stepIndex, message: step.content }));
  const decodeRequests = requests.filter((request) => request.kind === "generation");
  const speeds = decodeRequests.flatMap((request) =>
    request.outputTokens > 0 && request.tps !== null && request.tps > 0 ? [request.tps] : [],
  );
  const requestsByModel = new Map<string, Array<RequestEvent>>();
  for (const request of decodeRequests) {
    const id = modelIdentityId(request.model) || "__unknown__";
    const list = requestsByModel.get(id) ?? [];
    list.push(request);
    requestsByModel.set(id, list);
  }
  let peakTps: number | null = null;
  for (const group of requestsByModel.values()) {
    const groupPeak = robustPeakTps(group);
    if (groupPeak !== null && (peakTps === null || groupPeak > peakTps)) peakTps = groupPeak;
  }
  const retryCount = requests.reduce((sum, request) => {
    const retryErrors = requestRetryErrors(request).length;
    return (
      sum +
      (retryErrors ||
        (!request.error && Number.isInteger(request.retries) && request.retries > 0
          ? request.retries
          : 0))
    );
  }, 0);

  const stats: AntigravitySessionStatsTelemetry = {
    turnCount: turns.length,
    stepCount: steps.length,
    totalTokens: toInt(totalInputAndCache + totalOutput),
    inputTokens: toInt(totalInput),
    cacheReadTokens: toInt(totalCache),
    outputTokens: toInt(totalOutput),
    thinkingTokens: toInt(
      requests.reduce((sum, request) => sum + positive(request.thinkingTokens), 0),
    ),
    cacheHitPercent:
      totalInputAndCache > 0 ? round1((totalCache / totalInputAndCache) * 100) : null,
    tps: generationTimeMs > 0 ? round1((timedOutputTokens * 1000) / generationTimeMs) : null,
    peakTps,
    latestTps: speeds.at(-1) ?? null,
    ...summarizeTtftValues(ttfts, bufferedTtfts),
    modelTimeMs: modelTimeMs || null,
    toolTimeMs: toolIntervals.length > 0 ? toolTimeMs : null,
    requestCount: requests.length,
    errorCount: Math.max(
      0,
      countSessionErrors(requests, generations, errors, generationOwners, ownerOf),
    ),
    retryCount,
    toolCount,
  };

  const hasContext =
    snapshot.usedTokens > 0 || snapshot.categories.length > 0 || multiModel.models.length > 0;
  const context: AntigravityContextTelemetry | null = hasContext
    ? {
        usedTokens: toInt(snapshot.usedTokens),
        maxTokens: snapshot.maxTokens,
        reportedMaxTokens: snapshot.reportedMaxTokens,
        usedPercent: snapshot.usedPercent,
        freePercent: snapshot.freePercent,
        inputTokens: toInt(latestGeneration?.inputTokens ?? latestInput),
        cacheReadTokens: toInt(latestGeneration?.cacheReadTokens ?? latestCache),
        outputTokens: toInt(latestGeneration?.outputTokens ?? latestOutput),
        compactedPending: snapshot.compactedPending,
        preCompactUsedTokens:
          snapshot.preCompactUsedTokens === null ? null : toInt(snapshot.preCompactUsedTokens),
        preCompactPercent: snapshot.preCompactPercent,
        compactions: multiModel.compactions,
        hasOrchestrator: multiModel.hasOrchestrator,
        models: multiModel.models,
        categories: snapshot.categories,
      }
    : null;

  const firstIndex = Math.max(0, requests.length - ANTIGRAVITY_TELEMETRY_MAX_RECENT_REQUESTS);
  const recentRequests = requests
    .slice(firstIndex)
    .map((request, offset): AntigravityRequestTelemetry => ({
      id: request.id,
      index: firstIndex + offset,
      timestampMs: finiteOrNull(request.timestampMs),
      model: request.model,
      role: request.role,
      kind: request.kind,
      inputTokens: toInt(request.inputTokens),
      cacheReadTokens: toInt(request.cacheReadTokens),
      outputTokens: toInt(request.outputTokens),
      thinkingTokens: toInt(request.thinkingTokens),
      ttftMs: finiteOrNull(request.ttftMs),
      streamingMs: finiteOrNull(request.streamingMs),
      durationMs: finiteOrNull(request.durationMs),
      tpsDurationMs: finiteOrNull(request.tpsDurationMs),
      tps: finiteOrNull(request.tps),
      wholeTps: finiteOrNull(request.wholeTps),
      tpsMode: request.tpsMode,
      retries: toInt(request.retries),
      retryErrors: request.retryErrors
        .slice(0, MAX_RETRY_ERRORS)
        .map((error) => truncate(error, MAX_ERROR_CHARS)),
      error: truncate(request.error, MAX_ERROR_CHARS),
    }));

  const transcriptModel =
    steps.findLast((step) => step.type === "PLANNER_RESPONSE" && step.model)?.model ?? "";
  const modelName = latestGeneration?.modelName || selectedModel || transcriptModel || null;
  return {
    available: true,
    conversationId,
    modelName,
    updatedAt: input.updatedAt,
    context,
    stats,
    recentRequests,
  };
}

interface CacheEntry {
  readonly stamp: string;
  readonly value: AntigravitySessionTelemetryResult;
}

const cache = new Map<string, CacheEntry>();

const remember = (key: string, entry: CacheEntry) => {
  cache.delete(key);
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, entry);
};

const isAntigravityTelemetrySessionId = (sessionId: string) => SESSION_ID_PATTERN.test(sessionId);

async function readTelemetryFiles(
  profileDirectory: string,
  sessionId: string,
  nowIso: string,
): Promise<AntigravitySessionTelemetryResult> {
  const unavailable = unavailableAntigravitySessionTelemetry(nowIso);
  if (!isAntigravityTelemetrySessionId(sessionId)) return unavailable;
  const profileRoot = await antigravityProfileRoot(profileDirectory);
  if (profileRoot === undefined) return unavailable;
  const databaseFile = await antigravityManagedPath(
    profileRoot,
    ["antigravity-acp", "conversations", `${sessionId}.db`],
    "file",
  );
  if (databaseFile === undefined) return unavailable;
  const databasePath = databaseFile.path;
  const cached = cache.get(databasePath);
  try {
    const wal = await NodeFSP.lstat(`${databasePath}-wal`).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
      throw error;
    });
    // SQLite would read through a linked WAL; keep the no-link guarantee for every file it opens.
    if (wal !== null && !wal.isFile()) return cached?.value ?? unavailable;
    const transcriptFile = await antigravityManagedPath(
      profileRoot,
      ["antigravity-acp", "brain", sessionId, ".system_generated", "logs", "transcript.jsonl"],
      "file",
    );
    const walStamp = wal !== null && wal.size > 0 ? `${wal.mtimeMs}:${wal.size}` : "";
    const transcriptStamp =
      transcriptFile === undefined
        ? ""
        : `${transcriptFile.info.mtimeMs}:${transcriptFile.info.size}`;
    const stamp = `${databaseFile.info.mtimeMs}:${databaseFile.info.size}|${walStamp}|${transcriptStamp}`;
    if (cached?.stamp === stamp) {
      remember(databasePath, cached);
      return cached.value;
    }

    let database: AntigravityDatabaseSnapshot;
    let connection: NodeSqlite.DatabaseSync | undefined;
    try {
      connection = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
      connection.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=100;");
      database = readAntigravityDatabase(connection);
    } finally {
      connection?.close();
    }
    const transcriptText =
      transcriptFile !== undefined && transcriptFile.info.size <= MAX_TRANSCRIPT_BYTES
        ? await NodeFSP.readFile(transcriptFile.path, "utf8").catch(() => "")
        : "";
    const updatedAtMs = Math.max(
      databaseFile.info.mtimeMs,
      wal?.mtimeMs ?? 0,
      transcriptFile?.info.mtimeMs ?? 0,
    );
    const value = buildAntigravitySessionTelemetry({
      conversationId: sessionId,
      database,
      steps: parseAntigravityTranscript(transcriptText),
      updatedAt: Number.isFinite(updatedAtMs)
        ? DateTime.formatIso(DateTime.makeUnsafe(updatedAtMs))
        : nowIso,
    });
    remember(databasePath, { stamp, value });
    return value;
  } catch {
    // A locked or half-written database keeps the last good reading.
    return cached?.value ?? unavailable;
  }
}

/** Reads one native session's telemetry. Missing or unreadable files answer `available: false`. */
export const readAntigravitySessionTelemetry = Effect.fn("readAntigravitySessionTelemetry")(
  function* (input: { readonly profileDirectory: string; readonly sessionId: string }) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    return yield* Effect.promise(() =>
      readTelemetryFiles(input.profileDirectory, input.sessionId, nowIso).catch(() =>
        unavailableAntigravitySessionTelemetry(nowIso),
      ),
    );
  },
);

/**
 * Reads the telemetry of a thread's active Antigravity session. A thread on another driver, one
 * that never ran, or one whose records cannot be read answers `available: false`.
 */
export const readAntigravityThreadTelemetry = Effect.fn("readAntigravityThreadTelemetry")(
  function* <E, R>(input: {
    readonly stateDir: string;
    readonly records: Effect.Effect<
      {
        readonly thread: { readonly activeProviderThreadId: ProviderThreadId | null };
        readonly providerThreads: ReadonlyArray<
          Pick<
            OrchestrationV2ProviderThread,
            "id" | "driver" | "providerInstanceId" | "nativeThreadRef"
          >
        >;
      },
      E,
      R
    >;
  }) {
    const unavailable = DateTime.now.pipe(
      Effect.map((now) => unavailableAntigravitySessionTelemetry(DateTime.formatIso(now))),
    );
    const records = yield* input.records.pipe(Effect.option);
    if (records._tag === "None") return yield* unavailable;
    const { thread, providerThreads } = records.value;
    const providerThread =
      providerThreads.find((candidate) => candidate.id === thread.activeProviderThreadId) ??
      providerThreads.at(-1);
    const sessionId = providerThread?.nativeThreadRef?.nativeId;
    if (providerThread?.driver !== "antigravity" || !sessionId) return yield* unavailable;
    const { profile } = yield* resolveAntigravityInstanceDirectories(
      input.stateDir,
      providerThread.providerInstanceId,
    ).pipe(Effect.provide(Digest.layerWebCrypto));
    return yield* readAntigravitySessionTelemetry({ profileDirectory: profile, sessionId });
  },
);
