import { NodeId, ProviderThreadId, ProviderTurnId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { deriveSessionTelemetryMetrics } from "../hud/hudMetrics.logic";
import type {
  AntigravityRequestTelemetry,
  AntigravitySessionTelemetryResult,
} from "./antigravityTelemetryTypes";
import { resolveComposerSessionStats } from "./composerSessionStats.logic";
import {
  formatTurnLatency,
  formatTurnOutputTokens,
  formatTurnSpeedCompact,
  resolveTurnTelemetrySummary,
} from "./turnTelemetrySummary.logic";

const EMPTY_FALLBACK = deriveSessionTelemetryMetrics({
  projection: null,
  contextWindow: null,
  nowMs: 0,
});

function makeRequest(
  overrides: Partial<AntigravityRequestTelemetry> = {},
): AntigravityRequestTelemetry {
  return {
    id: "req-1",
    index: 1,
    timestampMs: 1_764_158_000_000,
    model: "Claude Sonnet 4.6 (Thinking)",
    role: "main",
    kind: "generation",
    inputTokens: 26_900,
    cacheReadTokens: 22_100,
    outputTokens: 3_412,
    thinkingTokens: 400,
    ttftMs: 420,
    streamingMs: 2_000,
    durationMs: 2_420,
    tpsDurationMs: 2_000,
    tps: 86,
    wholeTps: 60,
    tpsMode: "stream",
    retries: 0,
    retryErrors: [],
    error: "",
    ...overrides,
  };
}

function makeRichTelemetry(
  requests: ReadonlyArray<AntigravityRequestTelemetry>,
): AntigravitySessionTelemetryResult {
  return {
    available: true,
    conversationId: "conv-1",
    modelName: "Claude Sonnet 4.6 (Thinking)",
    updatedAt: "2026-12-07T00:00:00.000Z",
    context: null,
    stats: {
      turnCount: 2,
      stepCount: 4,
      totalTokens: 52_412,
      inputTokens: 26_900,
      cacheReadTokens: 22_100,
      outputTokens: 3_412,
      thinkingTokens: 400,
      cacheHitPercent: 45.1,
      tps: 86,
      peakTps: 110,
      latestTps: 86,
      avgTtftMs: 420,
      p50TtftMs: 420,
      p90TtftMs: 420,
      lastTtftMs: 420,
      modelTimeMs: 2_420,
      toolTimeMs: 0,
      requestCount: requests.length,
      errorCount: 0,
      retryCount: 0,
      toolCount: 0,
    },
    recentRequests: [...requests],
  };
}

function makeTurn(
  overrides: Partial<OrchestrationV2ProviderTurn> = {},
): OrchestrationV2ProviderTurn {
  return {
    id: ProviderTurnId.make("turn-1"),
    providerThreadId: ProviderThreadId.make("pt-1"),
    nodeId: NodeId.make("node-1"),
    runAttemptId: null,
    nativeTurnRef: null,
    ordinal: 1,
    status: "completed",
    startedAt: DateTime.makeUnsafe("2026-12-07T10:00:00.000Z"),
    completedAt: DateTime.makeUnsafe("2026-12-07T10:00:10.000Z"),
    model: "unknown-private-model",
    turnTokenUsage: {
      usageScope: "main_agent",
      usageStatus: "complete",
      inputTokens: 40_000,
      cachedInputTokens: 30_000,
      cacheCreationTokens: 2_000,
      outputTokens: 1_200,
      hasSubagents: false,
      models: ["unknown-private-model"],
    },
    ...overrides,
  };
}

describe("resolveTurnTelemetrySummary", () => {
  it("picks the latest generation request and ignores trailing compaction requests", () => {
    const rich = makeRichTelemetry([
      makeRequest({ id: "gen-1", ttftMs: 420, tps: 86, outputTokens: 3_412 }),
      makeRequest({
        id: "cmp-2",
        kind: "compaction",
        role: "compaction",
        ttftMs: 9_999,
        tps: 5,
        outputTokens: 100,
      }),
    ]);
    const stats = resolveComposerSessionStats({
      richTelemetry: rich,
      fallbackSession: EMPTY_FALLBACK,
      requestedModel: null,
    });
    const summary = resolveTurnTelemetrySummary({
      richTelemetry: rich,
      stats,
      requestedModel: null,
    });

    expect(summary).not.toBeNull();
    expect(summary?.source).toBe("antigravity");
    expect(summary?.mode).toBe("performance");
    expect(summary?.ttftMs).toBe(420);
    expect(summary?.speedTps).toBe(86);
    expect(summary?.outputTokens).toBe(3_412);
    expect(summary!.inputPercent + summary!.cachedPercent + summary!.outputPercent).toBeCloseTo(
      100,
    );
    expect(summary?.cacheHitPercent).toBeCloseTo((22_100 / 49_000) * 100);
  });

  it("degrades to summary mode when TTFT is unavailable and never fabricates $0 for unpriced models", () => {
    const stats = resolveComposerSessionStats({
      richTelemetry: null,
      fallbackSession: EMPTY_FALLBACK,
      requestedModel: "unknown-private-model",
    });
    const summary = resolveTurnTelemetrySummary({
      richTelemetry: null,
      stats,
      requestedModel: "unknown-private-model",
      latestTurn: makeTurn(),
    });

    expect(summary).not.toBeNull();
    expect(summary?.source).toBe("turn");
    expect(summary?.mode).toBe("summary");
    expect(summary?.phase).toBe("final_answer");
    expect(summary?.durationMs).toBe(10_000);
    expect(summary?.uncachedInputTokens).toBe(8_000);
    expect(summary?.cacheWriteTokens).toBe(2_000);
    expect(summary?.cachedTokens).toBe(30_000);
    expect(summary?.outputTokens).toBe(1_200);
    expect(summary?.cost).toBeNull();
  });

  it("prefers reported costUsd and preserves performance mode when both TTFT and speed exist", () => {
    const fallback = {
      ...EMPTY_FALLBACK,
      timing: { ...EMPTY_FALLBACK.timing, ttftMs: 650 },
      speed: { ...EMPTY_FALLBACK.speed, latest: 120 },
    };
    const stats = resolveComposerSessionStats({
      richTelemetry: null,
      fallbackSession: fallback,
      requestedModel: "anthropic/claude-sonnet-4-6",
    });
    const summary = resolveTurnTelemetrySummary({
      richTelemetry: null,
      stats,
      requestedModel: "anthropic/claude-sonnet-4-6",
      latestTurn: makeTurn({
        status: "running",
        completedAt: null,
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          inputTokens: 10_000,
          cachedInputTokens: 6_000,
          outputTokens: 500,
          costUsd: 0.16,
          hasSubagents: false,
          models: ["anthropic/claude-sonnet-4-6"],
        },
      }),
    });

    expect(summary?.mode).toBe("performance");
    expect(summary?.phase).toBe("running");
    expect(summary?.cost).toEqual({ amount: 0.16, currency: "USD", isReference: false });
  });

  it("returns null for an empty session without metrics", () => {
    const stats = resolveComposerSessionStats({
      richTelemetry: null,
      fallbackSession: EMPTY_FALLBACK,
      requestedModel: "gpt-5.4",
    });
    expect(
      resolveTurnTelemetrySummary({
        richTelemetry: null,
        stats,
        requestedModel: "gpt-5.4",
      }),
    ).toBeNull();
  });

  it("requires both TTFT and speed for Antigravity performance mode and clamps overflow cache writes", () => {
    const richNoTps = {
      ...makeRichTelemetry([makeRequest({ ttftMs: 420, tps: null })]),
      stats: {
        ...makeRichTelemetry([]).stats!,
        tps: null,
        latestTps: null,
      },
    };
    const statsNoTps = resolveComposerSessionStats({
      richTelemetry: richNoTps,
      fallbackSession: EMPTY_FALLBACK,
      requestedModel: null,
    });
    expect(
      resolveTurnTelemetrySummary({
        richTelemetry: richNoTps,
        stats: statsNoTps,
        requestedModel: null,
      })?.mode,
    ).toBe("summary");

    const stats = resolveComposerSessionStats({
      richTelemetry: null,
      fallbackSession: EMPTY_FALLBACK,
      requestedModel: "unknown-model",
    });
    const clamped = resolveTurnTelemetrySummary({
      richTelemetry: null,
      stats,
      requestedModel: "unknown-model",
      latestTurn: makeTurn({
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          inputTokens: 10_000,
          cachedInputTokens: 8_000,
          cacheCreationTokens: 5_000,
          outputTokens: 500,
          hasSubagents: false,
          models: ["unknown-model"],
        },
      }),
    });
    expect(clamped?.cachedTokens).toBe(8_000);
    expect(clamped?.cacheWriteTokens).toBe(2_000);
    expect(clamped?.uncachedInputTokens).toBe(0);
  });
});

describe("turn telemetry formatters", () => {
  it("formats sub-second latencies, output tokens, and compact speed", () => {
    expect(formatTurnLatency(420)).toBe("420 ms");
    expect(formatTurnLatency(1_540)).toBe("1.5s");
    expect(formatTurnLatency(65_000)).toBe("1m 5s");
    expect(formatTurnLatency(null)).toBe("–");
    expect(formatTurnOutputTokens(3_412, "en-US")).toBe("3,412");
    expect(formatTurnOutputTokens(26_900, "en-US")).toBe("27k");
    expect(formatTurnSpeedCompact(86)).toBe("86 tok/s");
    expect(formatTurnSpeedCompact(188.2)).toBe("188 tok/s");
    expect(formatTurnSpeedCompact(0.05)).toBe("<0.1 tok/s");
  });
});
