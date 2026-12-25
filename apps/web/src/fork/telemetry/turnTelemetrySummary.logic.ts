import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import {
  estimateModelReferenceCost,
  type ReferenceCostTokenCounts,
} from "@t3tools/shared/modelReferencePricing";
import * as DateTime from "effect/DateTime";

import type {
  AntigravityRequestTelemetry,
  AntigravitySessionTelemetryResult,
} from "./antigravityTelemetryTypes";
import { formatTelemetryTokens } from "./composerContextCard.logic";
import type { ComposerSessionStatsModel } from "./composerSessionStats.logic";

type PricingSettings = Parameters<typeof estimateModelReferenceCost>[2];

export type TurnTelemetryPhaseKind =
  | "running"
  | "final_answer"
  | "failed"
  | "latest_turn"
  | "session";

export interface TurnTelemetryCost {
  readonly amount: number;
  readonly currency: string;
  readonly isReference: boolean;
}

export interface TurnTelemetrySummaryData {
  readonly source: "antigravity" | "turn" | "session";
  readonly mode: "performance" | "summary";
  readonly modelName: string;
  readonly phase: TurnTelemetryPhaseKind;
  readonly ttftMs: number | null;
  readonly speedTps: number | null;
  readonly durationMs: number | null;
  readonly hasReportedTokens: boolean;
  readonly uncachedInputTokens: number;
  readonly cachedTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  readonly inputPercent: number;
  readonly cachedPercent: number;
  readonly outputPercent: number;
  readonly cacheHitPercent: number | null;
  readonly cost: TurnTelemetryCost | null;
}

function finiteOrNull(value: number | null | undefined): number | null {
  return value !== null && value !== undefined && Number.isFinite(value) ? value : null;
}

function positiveOrNull(value: number | null | undefined): number | null {
  const finite = finiteOrNull(value);
  return finite !== null && finite > 0 ? finite : null;
}

function nonNegativeInt(value: number | null | undefined): number {
  const positive = positiveOrNull(value);
  return positive === null ? 0 : Math.round(positive);
}

function nonEmpty(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

function isAuxiliaryRequest(request: AntigravityRequestTelemetry): boolean {
  return (
    request.kind === "compaction" ||
    request.kind === "checkpoint" ||
    request.role === "compaction" ||
    request.role === "checkpoint"
  );
}

function pricingModelCandidates(model: string): ReadonlyArray<string> {
  const trimmed = model.trim();
  if (trimmed.length === 0) return [];
  const slug = trimmed
    .replace(/\s*\([^)]*\)\s*/gu, " ")
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, "-");
  return [...new Set([trimmed, slug, `${slug}-preview`])];
}

function estimateReferenceCostUsd(
  model: string | null | undefined,
  tokens: ReferenceCostTokenCounts,
  settings: PricingSettings,
): number | null {
  if (!model) return null;
  for (const candidate of pricingModelCandidates(model)) {
    const estimate = estimateModelReferenceCost(candidate, tokens, settings);
    if (estimate !== null && Number.isFinite(estimate.amount) && estimate.amount >= 0) {
      return estimate.amount;
    }
  }
  return null;
}

function computeSegmentPercentages(
  inputTokens: number,
  cachedTokens: number,
  outputTokens: number,
) {
  const total = inputTokens + cachedTokens + outputTokens;
  if (total <= 0) {
    return { inputPercent: 0, cachedPercent: 0, outputPercent: 0 };
  }
  return {
    inputPercent: (inputTokens / total) * 100,
    cachedPercent: (cachedTokens / total) * 100,
    outputPercent: (outputTokens / total) * 100,
  };
}

function computeCacheHitPercent(inputTokens: number, cachedTokens: number): number | null {
  const totalInput = inputTokens + cachedTokens;
  if (totalInput <= 0 || cachedTokens <= 0) return null;
  return (cachedTokens / totalInput) * 100;
}

function phaseFromTurn(
  turn: OrchestrationV2ProviderTurn | null | undefined,
  fallback: TurnTelemetryPhaseKind,
): TurnTelemetryPhaseKind {
  if (!turn) return fallback;
  switch (turn.status) {
    case "running":
      return "running";
    case "completed":
      return "final_answer";
    case "failed":
      return "failed";
    default:
      return fallback;
  }
}

function turnModel(turn: OrchestrationV2ProviderTurn | null | undefined): string | null {
  if (!turn) return null;
  const direct = nonEmpty(turn.model);
  if (direct) return direct;
  const models = turn.turnTokenUsage?.models;
  if (!models || models.length === 0) return null;
  return models.every((entry) => entry === models[0]) ? nonEmpty(models[0]) : null;
}

function latestGenerationRequest(
  requests: ReadonlyArray<AntigravityRequestTelemetry>,
): AntigravityRequestTelemetry | null {
  for (let index = requests.length - 1; index >= 0; index--) {
    const candidate = requests[index]!;
    if (isAuxiliaryRequest(candidate)) continue;
    const hasSignal =
      candidate.inputTokens > 0 ||
      candidate.cacheReadTokens > 0 ||
      candidate.outputTokens > 0 ||
      positiveOrNull(candidate.ttftMs) !== null ||
      positiveOrNull(candidate.tps) !== null ||
      positiveOrNull(candidate.durationMs) !== null;
    if (hasSignal) return candidate;
  }
  return null;
}

export function resolveTurnTelemetrySummary(input: {
  readonly richTelemetry: AntigravitySessionTelemetryResult | null | undefined;
  readonly stats: ComposerSessionStatsModel;
  readonly requestedModel: string | null | undefined;
  readonly latestTurn?: OrchestrationV2ProviderTurn | null | undefined;
  readonly pricingSettings?: PricingSettings;
}): TurnTelemetrySummaryData | null {
  const { richTelemetry, stats, requestedModel, latestTurn, pricingSettings } = input;
  const richReq =
    richTelemetry?.available === true
      ? latestGenerationRequest(richTelemetry.recentRequests)
      : null;

  if (richTelemetry?.available === true && richReq !== null) {
    const modelName =
      nonEmpty(richReq.model) ??
      nonEmpty(richTelemetry.modelName) ??
      turnModel(latestTurn) ??
      nonEmpty(requestedModel) ??
      "";
    const uncachedInputTokens = nonNegativeInt(richReq.inputTokens);
    const cachedTokens = nonNegativeInt(richReq.cacheReadTokens);
    const outputTokens = nonNegativeInt(richReq.outputTokens);
    const totalTokens = uncachedInputTokens + cachedTokens + outputTokens;
    const ttftMs =
      positiveOrNull(richReq.ttftMs) ?? stats.timing.ttftLastMs ?? stats.timing.ttftAvgMs;
    const speedTps = positiveOrNull(richReq.tps) ?? stats.speed.latest ?? stats.speed.average;
    const durationMs = positiveOrNull(richReq.durationMs) ?? positiveOrNull(richReq.tpsDurationMs);
    const estimatedUsd =
      totalTokens > 0
        ? estimateReferenceCostUsd(
            modelName,
            {
              inputTokens: uncachedInputTokens + cachedTokens,
              outputTokens,
              cachedInputTokens: cachedTokens,
            },
            pricingSettings,
          )
        : null;
    const segments = computeSegmentPercentages(uncachedInputTokens, cachedTokens, outputTokens);
    return {
      source: "antigravity",
      mode: ttftMs !== null && speedTps !== null ? "performance" : "summary",
      modelName,
      phase: phaseFromTurn(latestTurn, "latest_turn"),
      ttftMs,
      speedTps,
      durationMs,
      hasReportedTokens: totalTokens > 0,
      uncachedInputTokens,
      cachedTokens,
      cacheWriteTokens: 0,
      outputTokens,
      ...segments,
      cacheHitPercent: computeCacheHitPercent(uncachedInputTokens, cachedTokens),
      cost:
        estimatedUsd !== null ? { amount: estimatedUsd, currency: "USD", isReference: true } : null,
    };
  }

  const deliveredTurn =
    latestTurn && !latestTurn.promptDropped && !latestTurn.turnTokenUsage?.localCommand
      ? latestTurn
      : null;
  if (deliveredTurn && (deliveredTurn.turnTokenUsage || deliveredTurn.tokenUsage)) {
    const turnUsage = deliveredTurn.turnTokenUsage;
    const snapshot = deliveredTurn.tokenUsage;
    const rawInputField = turnUsage !== undefined ? turnUsage.inputTokens : snapshot?.inputTokens;
    const rawOutputField =
      turnUsage !== undefined ? turnUsage.outputTokens : snapshot?.outputTokens;
    const rawInput = nonNegativeInt(rawInputField);
    const rawCached = nonNegativeInt(
      turnUsage !== undefined ? turnUsage.cachedInputTokens : snapshot?.cachedInputTokens,
    );
    const cachedTokens = rawInput > 0 ? Math.min(rawCached, rawInput) : rawCached;
    const rawCacheWrite = nonNegativeInt(turnUsage?.cacheCreationTokens);
    const cacheWriteTokens =
      rawInput > 0 ? Math.min(rawCacheWrite, Math.max(0, rawInput - cachedTokens)) : rawCacheWrite;
    const uncachedInputTokens = Math.max(0, rawInput - cachedTokens - cacheWriteTokens);
    const outputTokens = nonNegativeInt(rawOutputField);
    const hasReportedTokens =
      finiteOrNull(rawInputField) !== null || finiteOrNull(rawOutputField) !== null;
    const startedMs =
      deliveredTurn.startedAt !== null ? DateTime.toEpochMillis(deliveredTurn.startedAt) : null;
    const completedMs =
      deliveredTurn.completedAt !== null ? DateTime.toEpochMillis(deliveredTurn.completedAt) : null;
    const durationMs =
      startedMs !== null && completedMs !== null && completedMs > startedMs
        ? completedMs - startedMs
        : null;
    const speedTps = stats.speed.latest ?? stats.speed.average;
    const ttftMs = stats.timing.ttftLastMs ?? stats.timing.ttftAvgMs;
    const modelName = turnModel(deliveredTurn) ?? nonEmpty(requestedModel) ?? "";
    const reportedUsd = finiteOrNull(turnUsage?.costUsd);
    const hasMultipleModels =
      turnUsage?.models !== undefined &&
      turnUsage.models.some((entry) => entry !== turnUsage.models![0]);
    const estimatedUsd =
      reportedUsd !== null && reportedUsd >= 0
        ? null
        : !hasMultipleModels && rawInput + outputTokens > 0
          ? estimateReferenceCostUsd(
              modelName,
              {
                inputTokens: rawInput,
                outputTokens,
                cachedInputTokens: cachedTokens,
                cacheCreationTokens: cacheWriteTokens,
              },
              pricingSettings,
            )
          : null;
    const cost: TurnTelemetryCost | null =
      reportedUsd !== null && reportedUsd >= 0
        ? { amount: reportedUsd, currency: "USD", isReference: false }
        : estimatedUsd !== null
          ? { amount: estimatedUsd, currency: "USD", isReference: true }
          : null;
    const displayedInput = uncachedInputTokens + cacheWriteTokens;
    const segments = computeSegmentPercentages(displayedInput, cachedTokens, outputTokens);
    return {
      source: "turn",
      mode: ttftMs !== null && speedTps !== null ? "performance" : "summary",
      modelName,
      phase: phaseFromTurn(deliveredTurn, "latest_turn"),
      ttftMs,
      speedTps,
      durationMs,
      hasReportedTokens,
      uncachedInputTokens,
      cachedTokens,
      cacheWriteTokens,
      outputTokens,
      ...segments,
      cacheHitPercent: computeCacheHitPercent(displayedInput, cachedTokens),
      cost,
    };
  }

  const uncachedInputTokens = nonNegativeInt(stats.tokens.uncachedInput);
  const cachedTokens = nonNegativeInt(stats.tokens.cacheRead);
  const cacheWriteTokens = nonNegativeInt(stats.tokens.cacheWrite);
  const outputTokens = nonNegativeInt(stats.tokens.output);
  const displayedInput = uncachedInputTokens + cacheWriteTokens;
  const ttftMs = stats.timing.ttftLastMs ?? stats.timing.ttftAvgMs;
  const speedTps = stats.speed.latest ?? stats.speed.average;
  const durationMs =
    stats.timing.modelTimeMs !== null
      ? stats.timing.modelTimeMs + stats.timing.toolTimeMs
      : positiveOrNull(stats.timing.toolTimeMs);
  const modelName =
    nonEmpty(richTelemetry?.available ? richTelemetry.modelName : null) ??
    turnModel(latestTurn) ??
    nonEmpty(requestedModel) ??
    "";

  const hasAnyMetric =
    displayedInput > 0 ||
    cachedTokens > 0 ||
    outputTokens > 0 ||
    ttftMs !== null ||
    speedTps !== null ||
    durationMs !== null ||
    stats.cost !== null;
  if (!hasAnyMetric) return null;

  const hasReportedTokens =
    stats.totalTokens !== null || displayedInput > 0 || cachedTokens > 0 || outputTokens > 0;
  const segments = computeSegmentPercentages(displayedInput, cachedTokens, outputTokens);
  return {
    source: stats.source === "antigravity" ? "antigravity" : "session",
    mode: ttftMs !== null && speedTps !== null ? "performance" : "summary",
    modelName,
    phase: "session",
    ttftMs,
    speedTps,
    durationMs,
    hasReportedTokens,
    uncachedInputTokens,
    cachedTokens,
    cacheWriteTokens,
    outputTokens,
    ...segments,
    cacheHitPercent: computeCacheHitPercent(displayedInput, cachedTokens) ?? stats.cacheHitPercent,
    cost: stats.cost,
  };
}

export function formatTurnLatency(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "–";
  if (ms === 0) return "0 ms";
  if (ms < 1_000) return `${Math.max(1, Math.round(ms))} ms`;
  if (ms < 10_000) return `${(Math.round(ms / 100) / 10).toFixed(1)}s`;
  const totalSeconds = Math.round(ms / 1_000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${seconds}s`;
}

export function formatTurnOutputTokens(tokens: number, locale: string): string {
  if (!Number.isFinite(tokens) || tokens < 0) return "–";
  const rounded = Math.round(tokens);
  if (rounded < 10_000) {
    try {
      return new Intl.NumberFormat(locale).format(rounded);
    } catch {
      return String(rounded);
    }
  }
  return formatTelemetryTokens(rounded);
}

export function formatTurnSpeedCompact(tps: number | null): string {
  if (tps === null || !Number.isFinite(tps) || tps < 0) return "–";
  if (tps > 0 && tps < 0.1) return "<0.1 tok/s";
  if (tps >= 100) return `${Math.round(tps)} tok/s`;
  return `${tps.toFixed(1).replace(/\.0$/u, "")} tok/s`;
}
