import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  AntigravitySessionTelemetryInput,
  AntigravitySessionTelemetryResult,
  unavailableAntigravitySessionTelemetry,
} from "./antigravityTelemetry.ts";
import { WS_METHODS, WsRpcGroup } from "./rpc.ts";

const decodeResult = Schema.decodeUnknownSync(AntigravitySessionTelemetryResult);
const decodeInput = Schema.decodeUnknownSync(AntigravitySessionTelemetryInput);
const encodeResult = Schema.encodeSync(AntigravitySessionTelemetryResult);

const UPDATED_AT = "2026-12-03T10:00:00.000Z";

const availableResult = {
  available: true,
  conversationId: "047c62f6-607b-44db-bfbe-f83b67e9e8b1",
  modelName: "Gemini 4 Neon (High)",
  updatedAt: UPDATED_AT,
  context: {
    usedTokens: 20_000,
    maxTokens: 100_000,
    reportedMaxTokens: 100_000,
    usedPercent: 20,
    freePercent: 80,
    inputTokens: 500,
    cacheReadTokens: 19_500,
    outputTokens: 800,
    compactedPending: false,
    preCompactUsedTokens: null,
    preCompactPercent: null,
    compactions: 0,
    hasOrchestrator: false,
    models: [
      {
        key: ":neon",
        role: "",
        shortName: "Neon",
        fullName: "Gemini 4 Neon (High)",
        usedTokens: 20_000,
        maxTokens: 100_000,
        usedPercent: 20,
        compactions: 0,
        isCurrent: true,
      },
    ],
    categories: [
      {
        key: "tools",
        label: "Tools",
        tokens: 20_000,
        reportedTokens: 19_800,
        percent: 20,
        tone: "active",
        children: [{ label: "run_command", tokens: 20_000, percent: 20 }],
      },
      {
        key: "free",
        label: "Free space",
        tokens: 80_000,
        reportedTokens: 80_000,
        percent: 80,
        tone: "free",
        children: [],
      },
    ],
  },
  stats: {
    turnCount: 1,
    stepCount: 5,
    totalTokens: 31_400,
    inputTokens: 1500,
    cacheReadTokens: 28_500,
    outputTokens: 1400,
    thinkingTokens: 150,
    cacheHitPercent: 95,
    tps: 200,
    peakTps: 200,
    latestTps: 200,
    avgTtftMs: 1500,
    p50TtftMs: 1500,
    p90TtftMs: 1900,
    lastTtftMs: 1000,
    modelTimeMs: 10_000,
    toolTimeMs: null,
    requestCount: 1,
    errorCount: 0,
    retryCount: 0,
    toolCount: 0,
  },
  recentRequests: [
    {
      id: "req-1",
      index: 0,
      timestampMs: 1_796_300_000_000,
      model: "Gemini 4 Neon (High)",
      role: "",
      kind: "generation",
      inputTokens: 500,
      cacheReadTokens: 19_500,
      outputTokens: 800,
      thinkingTokens: 50,
      ttftMs: 1000,
      streamingMs: 4000,
      durationMs: 5000,
      tpsDurationMs: 4000,
      tps: 200,
      wholeTps: 160,
      tpsMode: "stream",
      retries: 0,
      retryErrors: [],
      error: "",
    },
  ],
};

describe("Antigravity session telemetry contracts", () => {
  it("round-trips a full telemetry result", () => {
    const decoded = decodeResult(availableResult);
    expect(encodeResult(decoded)).toEqual(availableResult);
  });

  it("decodes the unavailable result", () => {
    expect(decodeResult(unavailableAntigravitySessionTelemetry(UPDATED_AT))).toEqual({
      available: false,
      conversationId: null,
      modelName: null,
      updatedAt: UPDATED_AT,
      context: null,
      stats: null,
      recentRequests: [],
    });
  });

  it("rejects negative or fractional token counts and unknown request kinds", () => {
    const request = availableResult.recentRequests[0]!;
    expect(() =>
      decodeResult({ ...availableResult, recentRequests: [{ ...request, outputTokens: -1 }] }),
    ).toThrow();
    expect(() =>
      decodeResult({ ...availableResult, recentRequests: [{ ...request, inputTokens: 1.5 }] }),
    ).toThrow();
    expect(() =>
      decodeResult({ ...availableResult, recentRequests: [{ ...request, kind: "tool" }] }),
    ).toThrow();
    expect(() =>
      decodeResult({ ...availableResult, recentRequests: [{ ...request, tps: Infinity }] }),
    ).toThrow();
  });

  it("registers the read-only RPC under its method name", () => {
    expect(WS_METHODS.serverGetAntigravitySessionTelemetry).toBe(
      "server.getAntigravitySessionTelemetry",
    );
    expect(WsRpcGroup.requests.has(WS_METHODS.serverGetAntigravitySessionTelemetry)).toBe(true);
    expect(decodeInput({ threadId: "thread-1" })).toEqual({ threadId: "thread-1" });
  });
});
