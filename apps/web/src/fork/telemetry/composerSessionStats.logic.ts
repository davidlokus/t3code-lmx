import {
  estimateModelReferenceCost,
  type ReferenceCostTokenCounts,
} from "@t3tools/shared/modelReferencePricing";

import type { deriveSessionTelemetryMetrics } from "~/fork/hud/hudMetrics.logic";

import type {
  AntigravityRequestTelemetry,
  AntigravitySessionTelemetryResult,
} from "./antigravityTelemetryTypes";

export type ComposerFallbackSession = ReturnType<typeof deriveSessionTelemetryMetrics>;

type PricingSettings = Parameters<typeof estimateModelReferenceCost>[2];

export interface ThroughputSparklinePoint {
  readonly index: number;
  readonly tps: number;
  readonly outputTokens: number | null;
  readonly thinkingTokens: number;
  readonly ttftMs: number | null;
  readonly durationMs: number | null;
  readonly tpsMode: "stream" | "whole" | null;
  readonly retries: number;
  readonly model: string;
  readonly timestampMs: number | null;
}

export interface ThroughputSparklineCoord extends ThroughputSparklinePoint {
  readonly x: number;
  readonly y: number;
}

export interface ThroughputSparklineGeometry {
  readonly coords: ReadonlyArray<ThroughputSparklineCoord>;
  readonly linePath: string;
  readonly areaPath: string;
  readonly averageY: number | null;
}

export interface ComposerModelBreakdownEntry {
  readonly id: string;
  readonly modelName: string;
  readonly requestCount: number;
  readonly totalTokens: number;
  readonly avgTps: number | null;
  readonly costUsd: number | null;
}

export interface ComposerSessionStatsModel {
  readonly source: "antigravity" | "estimated";
  readonly turns: number;
  readonly steps: number;
  readonly totalTokens: number | null;
  readonly tokens: {
    readonly uncachedInput: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
    readonly output: number;
    readonly thinking: number;
  };
  readonly cost: {
    readonly amount: number;
    readonly currency: string;
    readonly isReference: boolean;
  } | null;
  readonly cacheSavingsUsd: number | null;
  readonly speed: {
    readonly average: number | null;
    readonly peak: number | null;
    readonly latest: number | null;
    readonly liveOutputTokens: number | null;
    readonly liveStartedAtMs: number | null;
  };
  readonly cacheHitPercent: number | null;
  readonly cache: ComposerFallbackSession["cache"];
  readonly counts: {
    readonly requests: number | null;
    readonly errors: number;
    readonly retries: number;
    readonly toolCalls: number;
  };
  readonly retrySamples: ReadonlyArray<string>;
  readonly streamStallCount: number;
  readonly timing: {
    readonly modelTimeMs: number | null;
    readonly toolTimeMs: number;
    readonly live: {
      readonly activeRunStartedAtMs: number;
      readonly completedDurationMs: number;
      readonly toolDurationMs: number;
    } | null;
    readonly ttftAvgMs: number | null;
    readonly ttftP50Ms: number | null;
    readonly ttftP90Ms: number | null;
    readonly ttftLastMs: number | null;
  };
  readonly sparkline: ReadonlyArray<ThroughputSparklinePoint>;
  readonly sparklineAverage: number | null;
  readonly models: ReadonlyArray<ComposerModelBreakdownEntry>;
}

export const SPARKLINE_WIDTH = 244;
export const SPARKLINE_HEIGHT = 52;
export const SPARKLINE_PAD_X = 5;
const SPARKLINE_PAD_TOP = 7;
const SPARKLINE_PAD_BOTTOM = 5;
const SPARKLINE_MAX_POINTS = 14;
const RETRY_SAMPLE_LIMIT = 3;
const RETRY_SAMPLE_LENGTH = 140;
const STREAM_STALL_PATTERN =
  /stream\s+idle\s+timeout|stream\s+reading\s+error\b.*(?:unexpected\s+eof|context\s+deadline\s+exceeded|idle\s+timeout)/iu;

function finiteOrNull(value: number | null | undefined): number | null {
  return value !== null && value !== undefined && Number.isFinite(value) ? value : null;
}

function positiveOrNull(value: number | null | undefined): number | null {
  const finite = finiteOrNull(value);
  return finite !== null && finite > 0 ? finite : null;
}

function count(value: number | null | undefined): number {
  return positiveOrNull(value) ?? 0;
}

function isAuxiliaryRequest(request: AntigravityRequestTelemetry): boolean {
  return (
    request.kind === "compaction" ||
    request.kind === "checkpoint" ||
    request.role === "compaction" ||
    request.role === "checkpoint"
  );
}

function normalizeErrorText(value: string): string {
  return value.trim().replace(/\s+/gu, " ");
}

function requestRetryCount(request: AntigravityRequestTelemetry): number {
  if (Number.isInteger(request.retries) && request.retries > 0) return request.retries;
  const finalError = normalizeErrorText(request.error);
  return request.retryErrors.filter((error) => {
    const cleaned = normalizeErrorText(error);
    return cleaned.length > 0 && cleaned !== finalError;
  }).length;
}

function requestDurationMs(request: AntigravityRequestTelemetry): number | null {
  return positiveOrNull(request.tpsDurationMs) ?? positiveOrNull(request.durationMs);
}

function buildThroughputSparklinePoints(
  requests: ReadonlyArray<AntigravityRequestTelemetry>,
): ReadonlyArray<ThroughputSparklinePoint> {
  const points: ThroughputSparklinePoint[] = [];
  requests.forEach((request, position) => {
    const tps = positiveOrNull(request.tps);
    if (isAuxiliaryRequest(request) || tps === null) return;
    points.push({
      index: position + 1,
      tps,
      outputTokens: positiveOrNull(request.outputTokens),
      thinkingTokens: count(request.thinkingTokens),
      ttftMs: positiveOrNull(request.ttftMs),
      durationMs: requestDurationMs(request),
      tpsMode: request.tpsMode,
      retries: requestRetryCount(request),
      model: request.model.trim(),
      timestampMs: finiteOrNull(request.timestampMs),
    });
  });
  return points.slice(-SPARKLINE_MAX_POINTS);
}

function throughputWindowAverage(points: ReadonlyArray<ThroughputSparklinePoint>): number | null {
  if (points.length === 0) return null;
  let sumOut = 0;
  let sumDur = 0;
  let weighted = true;
  for (const point of points) {
    if (point.outputTokens === null || point.durationMs === null) {
      weighted = false;
      break;
    }
    sumOut += point.outputTokens;
    sumDur += point.durationMs;
  }
  if (weighted && sumDur > 0) return (sumOut * 1_000) / sumDur;
  return points.reduce((total, point) => total + point.tps, 0) / points.length;
}

function svgNumber(value: number): string {
  return value.toFixed(1);
}

export function buildThroughputSparklineGeometry(
  points: ReadonlyArray<ThroughputSparklinePoint>,
  average: number | null,
): ThroughputSparklineGeometry | null {
  if (points.length < 2) return null;
  const values = points.map((point) => point.tps);
  const maxValue = Math.max(...values, average ?? 0, 1) * 1.08;
  const minValue = Math.max(0, Math.min(...values, average ?? values[0]!) * 0.72);
  const span = Math.max(maxValue - minValue, 1);
  const plotHeight = SPARKLINE_HEIGHT - SPARKLINE_PAD_TOP - SPARKLINE_PAD_BOTTOM;
  const toY = (value: number) =>
    SPARKLINE_HEIGHT - SPARKLINE_PAD_BOTTOM - ((value - minValue) / span) * plotHeight;
  const stepX = (SPARKLINE_WIDTH - SPARKLINE_PAD_X * 2) / (points.length - 1);
  const coords = points.map((point, position) => ({
    ...point,
    x: SPARKLINE_PAD_X + position * stepX,
    y: toY(point.tps),
  }));
  const first = coords[0]!;
  const last = coords[coords.length - 1]!;
  let linePath = `M${svgNumber(first.x)},${svgNumber(first.y)}`;
  for (let position = 1; position < coords.length; position++) {
    const previous = coords[position - 1]!;
    const current = coords[position]!;
    const controlX = svgNumber((previous.x + current.x) / 2);
    linePath += ` C${controlX},${svgNumber(previous.y)} ${controlX},${svgNumber(current.y)} ${svgNumber(current.x)},${svgNumber(current.y)}`;
  }
  const baseline = svgNumber(SPARKLINE_HEIGHT - 2);
  const areaPath = `${linePath} L${svgNumber(last.x)},${baseline} L${svgNumber(first.x)},${baseline} Z`;
  return { coords, linePath, areaPath, averageY: average === null ? null : toY(average) };
}

/** Maps a pointer X to the nearest point, undoing `xMidYMid meet` letterboxing. */
export function nearestSparklineCoordIndex(
  coords: ReadonlyArray<Pick<ThroughputSparklineCoord, "x">>,
  pointer: {
    readonly clientX: number;
    readonly rectLeft: number;
    readonly rectWidth: number;
    readonly rectHeight: number;
  },
): number | null {
  if (coords.length === 0) return null;
  const width = pointer.rectWidth > 0 ? pointer.rectWidth : SPARKLINE_WIDTH;
  const scale =
    pointer.rectHeight > 0
      ? Math.min(width / SPARKLINE_WIDTH, pointer.rectHeight / SPARKLINE_HEIGHT)
      : width / SPARKLINE_WIDTH;
  const renderedWidth = SPARKLINE_WIDTH * scale;
  if (renderedWidth <= 0) return null;
  const offsetX = (width - renderedWidth) / 2;
  const viewBoxX =
    ((pointer.clientX - pointer.rectLeft - offsetX) / renderedWidth) * SPARKLINE_WIDTH;
  let best = 0;
  let bestDistance = Infinity;
  coords.forEach((coord, index) => {
    const distance = Math.abs(coord.x - viewBoxX);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  });
  return best;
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

function estimateReferenceCost(
  model: string | null | undefined,
  tokens: ReferenceCostTokenCounts,
  settings: PricingSettings,
) {
  for (const candidate of pricingModelCandidates(model ?? "")) {
    const estimate = estimateModelReferenceCost(candidate, tokens, settings);
    if (estimate !== null) return estimate;
  }
  return null;
}

interface PricedTokens {
  readonly model: string | null | undefined;
  readonly uncachedInput: number;
  readonly cacheRead: number;
  readonly output: number;
}

/** Reference cost plus what the cache reads would have cost at the uncached input rate. */
function estimateWithSavings(entries: ReadonlyArray<PricedTokens>, settings: PricingSettings) {
  let amount = 0;
  let savings = 0;
  let isOverride = false;
  for (const entry of entries) {
    const inputTokens = Math.round(entry.uncachedInput + entry.cacheRead);
    const outputTokens = Math.round(entry.output);
    const cachedInputTokens = Math.round(entry.cacheRead);
    const priced = estimateReferenceCost(
      entry.model,
      { inputTokens, outputTokens, cachedInputTokens },
      settings,
    );
    const uncached = estimateReferenceCost(entry.model, { inputTokens, outputTokens }, settings);
    if (priced === null || uncached === null) return null;
    amount += priced.amount;
    savings += Math.max(0, uncached.amount - priced.amount);
    if (priced.source === "override") isOverride = true;
  }
  return { amount, savings, isOverride };
}

function summarizeRetries(requests: ReadonlyArray<AntigravityRequestTelemetry>) {
  let retries = 0;
  let streamStallCount = 0;
  const samples: string[] = [];
  const seen = new Set<string>();
  for (const request of requests) {
    retries += requestRetryCount(request);
    const finalError = normalizeErrorText(request.error);
    let countedFinalError = false;
    for (const raw of request.retryErrors) {
      const cleaned = normalizeErrorText(raw);
      if (cleaned.length === 0) continue;
      if (STREAM_STALL_PATTERN.test(cleaned)) {
        streamStallCount++;
        if (cleaned === finalError) countedFinalError = true;
      }
      if (seen.has(cleaned)) continue;
      seen.add(cleaned);
      samples.push(cleaned);
    }
    if (!countedFinalError && STREAM_STALL_PATTERN.test(finalError)) streamStallCount++;
  }
  const retrySamples = samples
    .slice(-RETRY_SAMPLE_LIMIT)
    .reverse()
    .map((sample) =>
      sample.length > RETRY_SAMPLE_LENGTH ? `${sample.slice(0, RETRY_SAMPLE_LENGTH - 1)}…` : sample,
    );
  return { retries, streamStallCount, retrySamples };
}

function buildModelBreakdown(
  requests: ReadonlyArray<AntigravityRequestTelemetry>,
  settings?: PricingSettings,
): ReadonlyArray<ComposerModelBreakdownEntry> {
  const groups = new Map<
    string,
    {
      modelName: string;
      requestCount: number;
      totalTokens: number;
      weightedOut: number;
      weightedDur: number;
      tpsSum: number;
      tpsCount: number;
      costUsd: number | null;
    }
  >();
  for (const request of requests) {
    if (isAuxiliaryRequest(request)) continue;
    const modelName = request.model.trim();
    if (modelName.length === 0) continue;
    const id = modelName.toLowerCase();
    const group = groups.get(id) ?? {
      modelName,
      requestCount: 0,
      totalTokens: 0,
      weightedOut: 0,
      weightedDur: 0,
      tpsSum: 0,
      tpsCount: 0,
      costUsd: 0,
    };
    groups.set(id, group);
    const input = count(request.inputTokens);
    const cacheRead = count(request.cacheReadTokens);
    const output = count(request.outputTokens);
    group.modelName = modelName;
    group.requestCount++;
    group.totalTokens += input + cacheRead + output;
    const durationMs = requestDurationMs(request);
    if (output > 0 && durationMs !== null) {
      group.weightedOut += output;
      group.weightedDur += durationMs;
    }
    const tps = positiveOrNull(request.tps);
    if (tps !== null) {
      group.tpsSum += tps;
      group.tpsCount++;
    }
    if (group.costUsd !== null) {
      const estimate = estimateWithSavings(
        [{ model: modelName, uncachedInput: input, cacheRead, output }],
        settings,
      );
      group.costUsd = estimate === null ? null : group.costUsd + estimate.amount;
    }
  }
  if (groups.size <= 1) return [];
  return [...groups.entries()]
    .map(([id, group]) => ({
      id,
      modelName: group.modelName,
      requestCount: group.requestCount,
      totalTokens: group.totalTokens,
      avgTps:
        group.weightedDur > 0
          ? (group.weightedOut * 1_000) / group.weightedDur
          : group.tpsCount > 0
            ? group.tpsSum / group.tpsCount
            : null,
      costUsd: group.costUsd,
    }))
    .sort(
      (left, right) =>
        right.totalTokens - left.totalTokens ||
        right.requestCount - left.requestCount ||
        left.modelName.localeCompare(right.modelName),
    );
}

function fallbackCost(session: ComposerFallbackSession): ComposerSessionStatsModel["cost"] {
  const { amount, currency, source } = session.cost;
  if (typeof amount !== "number" || typeof currency !== "string") return null;
  return { amount, currency, isReference: source === "reference" || source === "override" };
}

function resolveFallback(
  session: ComposerFallbackSession,
  requestedModel: string | null | undefined,
  settings: PricingSettings,
): ComposerSessionStatsModel {
  const tokens = session.cumulativeTokens;
  const cost = fallbackCost(session);
  const savings =
    cost?.isReference === true && tokens.cacheRead > 0
      ? estimateWithSavings(
          [
            {
              model: requestedModel,
              uncachedInput: tokens.uncachedInput,
              cacheRead: tokens.cacheRead,
              output: tokens.output,
            },
          ],
          settings,
        )
      : null;
  const live =
    session.timing.activeRunStartedAtMs === null
      ? null
      : {
          activeRunStartedAtMs: session.timing.activeRunStartedAtMs,
          completedDurationMs: session.timing.completedDurationMs,
          toolDurationMs: session.timing.toolDurationMs,
        };
  return {
    source: "estimated",
    turns: session.turns,
    steps: session.steps,
    totalTokens: tokens.total > 0 ? tokens.total : null,
    tokens: {
      uncachedInput: tokens.uncachedInput,
      cacheRead: tokens.cacheRead,
      cacheWrite: tokens.cacheWrite,
      output: tokens.output,
      thinking: tokens.reasoning,
    },
    cost,
    cacheSavingsUsd: savings !== null && savings.savings > 0 ? savings.savings : null,
    speed: {
      average: session.speed.average,
      peak: session.speed.peak,
      latest: session.speed.latest,
      liveOutputTokens: session.speed.liveTurnOutputTokens,
      liveStartedAtMs: session.speed.liveTurnStartedAtMs,
    },
    cacheHitPercent: session.cache.hitRate,
    cache: session.cache,
    counts: {
      requests: session.counts.requests,
      errors: session.counts.errors,
      retries: 0,
      toolCalls: session.counts.toolCalls,
    },
    retrySamples: [],
    streamStallCount: 0,
    timing: {
      modelTimeMs: session.timing.modelDurationMs,
      toolTimeMs: session.timing.toolDurationMs,
      live,
      ttftAvgMs: session.timing.ttftMs,
      ttftP50Ms: null,
      ttftP90Ms: null,
      ttftLastMs: null,
    },
    sparkline: [],
    sparklineAverage: null,
    models: [],
  };
}

export function resolveComposerSessionStats(input: {
  readonly richTelemetry: AntigravitySessionTelemetryResult | null | undefined;
  readonly fallbackSession: ComposerFallbackSession;
  readonly requestedModel: string | null | undefined;
  readonly pricingSettings?: PricingSettings;
}): ComposerSessionStatsModel {
  const { richTelemetry, fallbackSession, requestedModel, pricingSettings } = input;
  const fallback = resolveFallback(fallbackSession, requestedModel, pricingSettings);
  const stats = richTelemetry?.available ? richTelemetry.stats : null;
  if (!richTelemetry || stats === null) return fallback;

  const requests = richTelemetry.recentRequests;
  const sparkline = buildThroughputSparklinePoints(requests);
  const retrySummary = summarizeRetries(requests);
  const generationRequests = requests.filter((request) => !isAuxiliaryRequest(request));
  // Per-request pricing is exact only when the window still holds every request.
  const perRequest =
    generationRequests.length > 0 && requests.length >= stats.requestCount
      ? estimateWithSavings(
          generationRequests.map((request) => ({
            model: request.model.trim() || richTelemetry.modelName || requestedModel,
            uncachedInput: count(request.inputTokens),
            cacheRead: count(request.cacheReadTokens),
            output: count(request.outputTokens),
          })),
          pricingSettings,
        )
      : null;
  const estimate =
    perRequest ??
    estimateWithSavings(
      [
        {
          model: richTelemetry.modelName ?? requestedModel,
          uncachedInput: count(stats.inputTokens),
          cacheRead: count(stats.cacheReadTokens),
          output: count(stats.outputTokens),
        },
      ],
      pricingSettings,
    );
  const reportedCost = fallbackSession.cost.source === "reported" ? fallback.cost : null;
  const cost =
    reportedCost ??
    (estimate !== null && (estimate.amount > 0 || stats.totalTokens === 0)
      ? { amount: estimate.amount, currency: "USD", isReference: true }
      : fallback.cost);

  return {
    source: "antigravity",
    turns: stats.turnCount,
    steps: stats.stepCount,
    totalTokens: stats.totalTokens > 0 ? stats.totalTokens : null,
    tokens: {
      uncachedInput: count(stats.inputTokens),
      cacheRead: count(stats.cacheReadTokens),
      cacheWrite: 0,
      output: count(stats.outputTokens),
      thinking: count(stats.thinkingTokens),
    },
    cost,
    cacheSavingsUsd: estimate !== null && estimate.savings > 0 ? estimate.savings : null,
    speed: {
      average: finiteOrNull(stats.tps) ?? fallback.speed.average,
      peak: finiteOrNull(stats.peakTps) ?? fallback.speed.peak,
      latest: finiteOrNull(stats.latestTps) ?? fallback.speed.latest,
      liveOutputTokens: fallback.speed.liveOutputTokens,
      liveStartedAtMs: fallback.speed.liveStartedAtMs,
    },
    cacheHitPercent: finiteOrNull(stats.cacheHitPercent) ?? fallback.cacheHitPercent,
    cache: fallback.cache,
    counts: {
      requests: stats.requestCount,
      errors: stats.errorCount,
      retries: retrySummary.retries > 0 ? retrySummary.retries : count(stats.retryCount),
      toolCalls: stats.toolCount,
    },
    retrySamples: retrySummary.retrySamples,
    streamStallCount: retrySummary.streamStallCount,
    timing: {
      modelTimeMs: finiteOrNull(stats.modelTimeMs) ?? fallback.timing.modelTimeMs,
      toolTimeMs: finiteOrNull(stats.toolTimeMs) ?? fallback.timing.toolTimeMs,
      live: stats.modelTimeMs === null ? fallback.timing.live : null,
      ttftAvgMs: positiveOrNull(stats.avgTtftMs) ?? fallback.timing.ttftAvgMs,
      ttftP50Ms: positiveOrNull(stats.p50TtftMs),
      ttftP90Ms: positiveOrNull(stats.p90TtftMs),
      ttftLastMs: positiveOrNull(stats.lastTtftMs),
    },
    sparkline,
    sparklineAverage: throughputWindowAverage(sparkline) ?? finiteOrNull(stats.tps),
    models: buildModelBreakdown(requests, pricingSettings),
  };
}

/** The compact trigger reading: latest request speed, else the session average. */
export function resolveComposerSpeedReading(input: {
  readonly richTelemetry: AntigravitySessionTelemetryResult | null | undefined;
  readonly fallbackSession: ComposerFallbackSession;
}): { readonly tokensPerSecond: number | null; readonly turns: number } | null {
  const stats = input.richTelemetry?.available ? input.richTelemetry.stats : null;
  const fallback = input.fallbackSession;
  const tokensPerSecond =
    positiveOrNull(stats?.latestTps) ??
    positiveOrNull(stats?.tps) ??
    positiveOrNull(fallback.speed.latest) ??
    positiveOrNull(fallback.speed.average);
  const turns = Math.max(stats?.turnCount ?? 0, fallback.turns);
  if (tokensPerSecond === null && turns === 0) return null;
  return { tokensPerSecond, turns };
}

export type SpeedTone = "fast" | "slow" | "normal";

export function speedTone(tokensPerSecond: number | null): SpeedTone {
  if (tokensPerSecond === null) return "normal";
  if (tokensPerSecond >= 60) return "fast";
  if (tokensPerSecond < 25) return "slow";
  return "normal";
}

/** Log-scaled needle angle: ~47 tok/s sits near 0deg while 100-240+ tok/s stay distinct. */
export function speedDialAngle(tokensPerSecond: number | null): number {
  if (tokensPerSecond === null || !Number.isFinite(tokensPerSecond)) return -80;
  const ratio = Math.log1p(Math.max(0, tokensPerSecond) / 15) / Math.log1p(240 / 15);
  return Math.round(Math.max(-105, Math.min(105, -105 + ratio * 210)));
}

export function formatTokensPerSecond(tokensPerSecond: number | null): string {
  if (tokensPerSecond === null || !Number.isFinite(tokensPerSecond)) return "–";
  if (tokensPerSecond > 0 && tokensPerSecond < 0.1) return "<0.1 tok/s";
  return `${tokensPerSecond.toFixed(1)} tok/s`;
}

export function formatTelemetryCurrency(amount: number, currency: string, locale: string): string {
  if (!Number.isFinite(amount) || amount < 0) return "–";
  if (amount > 0 && amount < 0.0001) {
    return `<${formatTelemetryCurrency(0.0001, currency, locale)}`;
  }
  const fractionDigits = amount > 0 && amount < 0.01 ? 4 : 2;
  const code = currency.trim().toUpperCase();
  if (/^[A-Z]{3}$/u.test(code)) {
    try {
      return new Intl.NumberFormat(locale, {
        style: "currency",
        currency: code,
        minimumFractionDigits: fractionDigits,
        maximumFractionDigits: fractionDigits,
      }).format(amount);
    } catch {
      return `${code} ${amount.toFixed(fractionDigits)}`;
    }
  }
  return `${amount.toFixed(fractionDigits)} ${currency.trim()}`;
}
