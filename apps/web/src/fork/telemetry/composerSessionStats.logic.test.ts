import { describe, expect, it } from "vite-plus/test";

import { deriveSessionTelemetryMetrics } from "../hud/hudMetrics.logic";
import type {
  AntigravityRequestTelemetry,
  AntigravitySessionStatsTelemetry,
  AntigravitySessionTelemetryResult,
} from "./antigravityTelemetryTypes";
import {
  buildThroughputSparklineGeometry,
  formatTelemetryCurrency,
  formatTokensPerSecond,
  nearestSparklineCoordIndex,
  resolveComposerSessionStats,
  resolveComposerSpeedReading,
  SPARKLINE_HEIGHT,
  SPARKLINE_WIDTH,
  speedDialAngle,
  speedTone,
  type ComposerFallbackSession,
} from "./composerSessionStats.logic";

const EMPTY_FALLBACK = deriveSessionTelemetryMetrics({
  projection: null,
  contextWindow: null,
  nowMs: 0,
});

function request(
  overrides: Partial<AntigravityRequestTelemetry> = {},
): AntigravityRequestTelemetry {
  return {
    id: "req",
    index: 0,
    timestampMs: null,
    model: "Claude Sonnet 4.6 (Thinking)",
    role: "main",
    kind: "generation",
    inputTokens: 1_000,
    cacheReadTokens: 9_000,
    outputTokens: 500,
    thinkingTokens: 0,
    ttftMs: null,
    streamingMs: null,
    durationMs: 5_000,
    tpsDurationMs: null,
    tps: 100,
    wholeTps: null,
    tpsMode: "stream",
    retries: 0,
    retryErrors: [],
    error: "",
    ...overrides,
  };
}

function stats(overrides: Partial<AntigravitySessionStatsTelemetry> = {}) {
  return {
    turnCount: 2,
    stepCount: 5,
    totalTokens: 10_500,
    inputTokens: 1_000,
    cacheReadTokens: 9_000,
    outputTokens: 500,
    thinkingTokens: 120,
    cacheHitPercent: 90,
    tps: 80,
    peakTps: 140,
    latestTps: 95,
    avgTtftMs: 1_200,
    p50TtftMs: 1_000,
    p90TtftMs: 2_400,
    lastTtftMs: 900,
    modelTimeMs: 40_000,
    toolTimeMs: 12_000,
    requestCount: 1,
    errorCount: 0,
    retryCount: 0,
    toolCount: 7,
    ...overrides,
  } satisfies AntigravitySessionStatsTelemetry;
}

function telemetry(
  overrides: Partial<AntigravitySessionTelemetryResult> = {},
): AntigravitySessionTelemetryResult {
  return {
    available: true,
    conversationId: "conv-1",
    modelName: "Claude Sonnet 4.6 (Thinking)",
    updatedAt: "2026-12-03T00:00:00.000Z",
    context: null,
    stats: stats(),
    recentRequests: [request()],
    ...overrides,
  };
}

function fallback(overrides: Partial<ComposerFallbackSession> = {}): ComposerFallbackSession {
  return { ...EMPTY_FALLBACK, ...overrides };
}

describe("resolveComposerSessionStats", () => {
  it("uses the generic session metrics when Antigravity telemetry is unavailable", () => {
    const resolved = resolveComposerSessionStats({
      richTelemetry: telemetry({ available: false }),
      fallbackSession: fallback({ turns: 3, steps: 4 }),
      requestedModel: null,
    });

    expect(resolved.source).toBe("estimated");
    expect(resolved.turns).toBe(3);
    expect(resolved.steps).toBe(4);
    expect(resolved.sparkline).toEqual([]);
  });

  it("prefers Antigravity stats and keeps the generic cache countdown", () => {
    const resolved = resolveComposerSessionStats({
      richTelemetry: telemetry(),
      fallbackSession: fallback({
        cache: {
          hitRate: 10,
          lastTurnHitRate: null,
          state: "warm",
          remainingMs: 1_000,
          expiresAtMs: 5_000,
        },
      }),
      requestedModel: null,
    });

    expect(resolved.source).toBe("antigravity");
    expect(resolved.turns).toBe(2);
    expect(resolved.steps).toBe(5);
    expect(resolved.cacheHitPercent).toBe(90);
    expect(resolved.cache.expiresAtMs).toBe(5_000);
    expect(resolved.speed).toMatchObject({ average: 80, peak: 140, latest: 95 });
    expect(resolved.timing).toMatchObject({
      modelTimeMs: 40_000,
      toolTimeMs: 12_000,
      live: null,
      ttftAvgMs: 1_200,
      ttftP50Ms: 1_000,
      ttftP90Ms: 2_400,
      ttftLastMs: 900,
    });
    expect(resolved.tokens.thinking).toBe(120);
  });

  it("estimates reference cost and cache savings from display model names", () => {
    const resolved = resolveComposerSessionStats({
      richTelemetry: telemetry(),
      fallbackSession: fallback(),
      requestedModel: null,
    });

    // claude-sonnet-4-6: $3 input, $0.30 cache read, $15 output per million.
    expect(resolved.cost?.isReference).toBe(true);
    expect(resolved.cost?.amount).toBeCloseTo(0.0132, 6);
    expect(resolved.cacheSavingsUsd).toBeCloseTo(0.0243, 6);
  });

  it("prices cumulative tokens when the request window is truncated", () => {
    const resolved = resolveComposerSessionStats({
      richTelemetry: telemetry({
        modelName: "gpt-unknown",
        stats: stats({ requestCount: 9 }),
        recentRequests: [request({ model: "gpt-unknown" })],
      }),
      fallbackSession: fallback(),
      requestedModel: "anthropic/claude-sonnet-4-6",
    });

    expect(resolved.cost).toBeNull();

    const priced = resolveComposerSessionStats({
      richTelemetry: telemetry({ modelName: null, stats: stats({ requestCount: 9 }) }),
      fallbackSession: fallback(),
      requestedModel: "anthropic/claude-sonnet-4-6",
    });
    expect(priced.cost?.amount).toBeCloseTo(0.0132, 6);
  });

  it("keeps a provider-reported cost over the reference estimate", () => {
    const resolved = resolveComposerSessionStats({
      richTelemetry: telemetry(),
      fallbackSession: fallback({ cost: { amount: 1.5, currency: "USD", source: "reported" } }),
      requestedModel: null,
    });

    expect(resolved.cost).toEqual({ amount: 1.5, currency: "USD", isReference: false });
  });

  it("builds the throughput window from generation requests only", () => {
    const requests = [
      request({ tps: 50, outputTokens: 100, durationMs: 2_000 }),
      request({ kind: "compaction", tps: 900 }),
      request({ role: "checkpoint", tps: 900 }),
      request({ tps: 0 }),
      request({ tps: null }),
      request({ tps: 150, outputTokens: 300, durationMs: 1_000, tpsDurationMs: 2_000 }),
    ];
    const resolved = resolveComposerSessionStats({
      richTelemetry: telemetry({ recentRequests: requests, stats: stats({ requestCount: 6 }) }),
      fallbackSession: fallback(),
      requestedModel: null,
    });

    expect(resolved.sparkline.map((point) => [point.index, point.tps])).toEqual([
      [1, 50],
      [6, 150],
    ]);
    // Weighted by output over duration: (100 + 300) tokens over (2s + 2s).
    expect(resolved.sparklineAverage).toBe(100);
  });

  it("keeps the last 14 points and averages plainly when durations are missing", () => {
    const requests = Array.from({ length: 20 }, (_, position) =>
      request({ tps: position + 1, durationMs: null, tpsDurationMs: null }),
    );
    const resolved = resolveComposerSessionStats({
      richTelemetry: telemetry({ recentRequests: requests }),
      fallbackSession: fallback(),
      requestedModel: null,
    });

    expect(resolved.sparkline).toHaveLength(14);
    expect(resolved.sparkline[0]?.index).toBe(7);
    expect(resolved.sparklineAverage).toBeCloseTo((7 + 20) / 2);
  });

  it("counts retries and summarizes the latest distinct retry errors", () => {
    const long = `stream reading error: unexpected EOF ${"x".repeat(200)}`;
    const resolved = resolveComposerSessionStats({
      richTelemetry: telemetry({
        recentRequests: [
          request({ retries: 2, retryErrors: ["rate limited", "rate limited"] }),
          request({ retryErrors: ["stream idle timeout", "overloaded"], error: "overloaded" }),
          request({ retryErrors: [long] }),
        ],
      }),
      fallbackSession: fallback(),
      requestedModel: null,
    });

    expect(resolved.counts.retries).toBe(4);
    expect(resolved.streamStallCount).toBe(2);
    expect(resolved.retrySamples).toHaveLength(3);
    expect(resolved.retrySamples[0]).toHaveLength(140);
    expect(resolved.retrySamples[0]?.endsWith("…")).toBe(true);
    expect(resolved.retrySamples.slice(1)).toEqual(["overloaded", "stream idle timeout"]);
  });

  it("breaks usage down by model only when several models ran", () => {
    const single = resolveComposerSessionStats({
      richTelemetry: telemetry({ recentRequests: [request(), request()] }),
      fallbackSession: fallback(),
      requestedModel: null,
    });
    expect(single.models).toEqual([]);

    const mixed = resolveComposerSessionStats({
      richTelemetry: telemetry({
        recentRequests: [
          request({ model: "Gemini Mystery", outputTokens: 100, durationMs: 1_000, tps: 100 }),
          request(),
          request({ kind: "compaction", model: "Compactor" }),
          request({ outputTokens: 1_500, durationMs: 5_000 }),
        ],
      }),
      fallbackSession: fallback(),
      requestedModel: null,
    });

    expect(mixed.models.map((entry) => entry.modelName)).toEqual([
      "Claude Sonnet 4.6 (Thinking)",
      "Gemini Mystery",
    ]);
    expect(mixed.models[0]).toMatchObject({ requestCount: 2, totalTokens: 22_000, avgTps: 200 });
    expect(mixed.models[0]?.costUsd).toBeCloseTo(0.0132 + 0.0282, 6);
    expect(mixed.models[1]).toMatchObject({ requestCount: 1, avgTps: 100, costUsd: null });
  });
});

describe("throughput sparkline geometry", () => {
  const points = resolveComposerSessionStats({
    richTelemetry: telemetry({
      recentRequests: [request({ tps: 40 }), request({ tps: 120 }), request({ tps: 80 })],
    }),
    fallbackSession: fallback(),
    requestedModel: null,
  }).sparkline;

  it("draws a smooth cubic path, closed area and mean line inside the viewBox", () => {
    const geometry = buildThroughputSparklineGeometry(points, 80)!;

    expect(geometry.coords.map((coord) => coord.x)).toEqual([5, 122, 239]);
    expect(geometry.linePath.startsWith("M5.0,")).toBe(true);
    expect(geometry.linePath.match(/ C/gu)).toHaveLength(2);
    expect(geometry.areaPath.endsWith(`L5.0,${(SPARKLINE_HEIGHT - 2).toFixed(1)} Z`)).toBe(true);
    for (const coord of geometry.coords) {
      expect(coord.y).toBeGreaterThanOrEqual(0);
      expect(coord.y).toBeLessThanOrEqual(SPARKLINE_HEIGHT);
    }
    const [low, high] = [geometry.coords[0]!, geometry.coords[1]!];
    expect(high.y).toBeLessThan(low.y);
    expect(geometry.averageY).toBeGreaterThan(high.y);
    expect(geometry.averageY).toBeLessThan(low.y);
  });

  it("needs at least two points", () => {
    expect(buildThroughputSparklineGeometry(points.slice(0, 1), 40)).toBeNull();
  });

  it("hit-tests the nearest point through xMidYMid letterboxing", () => {
    const coords = buildThroughputSparklineGeometry(points, null)!.coords;

    expect(
      nearestSparklineCoordIndex(coords, {
        // Letterboxed 122px on each side, so this is the middle point, not the last one.
        clientX: 100 + 122 + 122,
        rectLeft: 100,
        rectWidth: SPARKLINE_WIDTH * 2,
        rectHeight: SPARKLINE_HEIGHT,
      }),
    ).toBe(1);
    expect(
      nearestSparklineCoordIndex(coords, {
        clientX: 60,
        rectLeft: 0,
        rectWidth: SPARKLINE_WIDTH / 2,
        rectHeight: 0,
      }),
    ).toBe(1);
    expect(
      nearestSparklineCoordIndex([], {
        clientX: 0,
        rectLeft: 0,
        rectWidth: 1,
        rectHeight: 1,
      }),
    ).toBeNull();
  });
});

describe("speed control helpers", () => {
  it("maps speed onto a log-scaled dial", () => {
    expect(speedDialAngle(null)).toBe(-80);
    expect(speedDialAngle(0)).toBe(-105);
    expect(speedDialAngle(240)).toBe(105);
    expect(speedDialAngle(10_000)).toBe(105);
    expect(Math.abs(speedDialAngle(47))).toBeLessThan(5);
  });

  it("tones speed and formats rates and currency", () => {
    expect(speedTone(60)).toBe("fast");
    expect(speedTone(24.9)).toBe("slow");
    expect(speedTone(40)).toBe("normal");
    expect(speedTone(null)).toBe("normal");
    expect(formatTokensPerSecond(188.24)).toBe("188.2 tok/s");
    expect(formatTokensPerSecond(null)).toBe("–");
    expect(formatTelemetryCurrency(0.0132, "USD", "en-US")).toBe("$0.01");
    expect(formatTelemetryCurrency(0.0042, "USD", "en-US")).toBe("$0.0042");
  });

  it("reads the trigger speed from Antigravity first and hides without data", () => {
    expect(
      resolveComposerSpeedReading({ richTelemetry: telemetry(), fallbackSession: fallback() }),
    ).toEqual({ tokensPerSecond: 95, turns: 2 });
    expect(
      resolveComposerSpeedReading({
        richTelemetry: null,
        fallbackSession: fallback({
          turns: 1,
          speed: { ...EMPTY_FALLBACK.speed, latest: null, average: 33 },
        }),
      }),
    ).toEqual({ tokensPerSecond: 33, turns: 1 });
    expect(
      resolveComposerSpeedReading({ richTelemetry: null, fallbackSession: fallback() }),
    ).toBeNull();
  });
});
