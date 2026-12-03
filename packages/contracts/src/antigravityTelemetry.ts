import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, ThreadId } from "./baseSchemas.ts";

// fork: Antigravity session telemetry read from the native session database and transcript.

export const AntigravitySessionTelemetryInput = Schema.Struct({
  threadId: ThreadId,
});
export type AntigravitySessionTelemetryInput = typeof AntigravitySessionTelemetryInput.Type;

export const AntigravityContextCategoryChild = Schema.Struct({
  label: Schema.String,
  tokens: NonNegativeInt,
  percent: Schema.NullOr(Schema.Finite),
});
export type AntigravityContextCategoryChild = typeof AntigravityContextCategoryChild.Type;

export const AntigravityContextCategory = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  tokens: NonNegativeInt,
  reportedTokens: NonNegativeInt,
  percent: Schema.NullOr(Schema.Finite),
  tone: Schema.Literals(["active", "free"]),
  children: Schema.Array(AntigravityContextCategoryChild),
});
export type AntigravityContextCategory = typeof AntigravityContextCategory.Type;

export const AntigravityModelContextEntry = Schema.Struct({
  key: Schema.String,
  role: Schema.String,
  shortName: Schema.String,
  fullName: Schema.String,
  usedTokens: NonNegativeInt,
  maxTokens: Schema.NullOr(NonNegativeInt),
  usedPercent: Schema.NullOr(Schema.Finite),
  compactions: NonNegativeInt,
  isCurrent: Schema.Boolean,
});
export type AntigravityModelContextEntry = typeof AntigravityModelContextEntry.Type;

export const AntigravityContextTelemetry = Schema.Struct({
  usedTokens: NonNegativeInt,
  maxTokens: Schema.NullOr(NonNegativeInt),
  reportedMaxTokens: Schema.NullOr(NonNegativeInt),
  usedPercent: Schema.NullOr(Schema.Finite),
  freePercent: Schema.NullOr(Schema.Finite),
  inputTokens: NonNegativeInt,
  cacheReadTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  compactedPending: Schema.Boolean,
  preCompactUsedTokens: Schema.NullOr(NonNegativeInt),
  preCompactPercent: Schema.NullOr(Schema.Finite),
  compactions: NonNegativeInt,
  hasOrchestrator: Schema.Boolean,
  models: Schema.Array(AntigravityModelContextEntry),
  categories: Schema.Array(AntigravityContextCategory),
});
export type AntigravityContextTelemetry = typeof AntigravityContextTelemetry.Type;

export const AntigravityRequestTelemetry = Schema.Struct({
  id: Schema.String,
  index: NonNegativeInt,
  timestampMs: Schema.NullOr(Schema.Finite),
  model: Schema.String,
  role: Schema.String,
  kind: Schema.Literals(["generation", "compaction", "checkpoint"]),
  inputTokens: NonNegativeInt,
  cacheReadTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  thinkingTokens: NonNegativeInt,
  ttftMs: Schema.NullOr(Schema.Finite),
  streamingMs: Schema.NullOr(Schema.Finite),
  durationMs: Schema.NullOr(Schema.Finite),
  tpsDurationMs: Schema.NullOr(Schema.Finite),
  tps: Schema.NullOr(Schema.Finite),
  wholeTps: Schema.NullOr(Schema.Finite),
  tpsMode: Schema.NullOr(Schema.Literals(["stream", "whole"])),
  retries: NonNegativeInt,
  retryErrors: Schema.Array(Schema.String),
  error: Schema.String,
});
export type AntigravityRequestTelemetry = typeof AntigravityRequestTelemetry.Type;

export const AntigravitySessionStatsTelemetry = Schema.Struct({
  turnCount: NonNegativeInt,
  stepCount: NonNegativeInt,
  totalTokens: NonNegativeInt,
  inputTokens: NonNegativeInt,
  cacheReadTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  thinkingTokens: NonNegativeInt,
  cacheHitPercent: Schema.NullOr(Schema.Finite),
  tps: Schema.NullOr(Schema.Finite),
  peakTps: Schema.NullOr(Schema.Finite),
  latestTps: Schema.NullOr(Schema.Finite),
  avgTtftMs: Schema.NullOr(Schema.Finite),
  p50TtftMs: Schema.NullOr(Schema.Finite),
  p90TtftMs: Schema.NullOr(Schema.Finite),
  lastTtftMs: Schema.NullOr(Schema.Finite),
  modelTimeMs: Schema.NullOr(Schema.Finite),
  toolTimeMs: Schema.NullOr(Schema.Finite),
  requestCount: NonNegativeInt,
  errorCount: NonNegativeInt,
  retryCount: NonNegativeInt,
  toolCount: NonNegativeInt,
});
export type AntigravitySessionStatsTelemetry = typeof AntigravitySessionStatsTelemetry.Type;

export const AntigravitySessionTelemetryResult = Schema.Struct({
  available: Schema.Boolean,
  conversationId: Schema.NullOr(Schema.String),
  modelName: Schema.NullOr(Schema.String),
  updatedAt: IsoDateTime,
  context: Schema.NullOr(AntigravityContextTelemetry),
  stats: Schema.NullOr(AntigravitySessionStatsTelemetry),
  recentRequests: Schema.Array(AntigravityRequestTelemetry),
});
export type AntigravitySessionTelemetryResult = typeof AntigravitySessionTelemetryResult.Type;

/** Server-side bound on `recentRequests`, so a long session never inflates the wire payload. */
export const ANTIGRAVITY_TELEMETRY_MAX_RECENT_REQUESTS = 64;

export const unavailableAntigravitySessionTelemetry = (
  updatedAt: IsoDateTime,
): AntigravitySessionTelemetryResult => ({
  available: false,
  conversationId: null,
  modelName: null,
  updatedAt,
  context: null,
  stats: null,
  recentRequests: [],
});
