import type { AntigravityRequestTelemetry } from "@t3tools/contracts/antigravityTelemetry";
import { NodeId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { buildSubagentRawDiagnostics, deriveSubagentStepRows } from "./subagentInspector.logic";

function makeSubagent(): OrchestrationV2Subagent {
  const at = DateTime.makeUnsafe("2026-12-07T10:00:00.000Z");
  return {
    id: NodeId.make("scout-1"),
    threadId: ThreadId.make("thread-1"),
    runId: RunId.make("run-1"),
    parentNodeId: NodeId.make("root-1"),
    origin: "provider_native",
    createdBy: "agent",
    driver: ProviderDriverKind.make("omp"),
    providerInstanceId: ProviderInstanceId.make("omp"),
    providerThreadId: null,
    childThreadId: null,
    nativeTaskRef: null,
    prompt: "Check latency metrics",
    title: "Latency Scout",
    model: "anthropic/claude-sonnet-4-6",
    status: "completed",
    result: "Done",
    startedAt: at,
    completedAt: DateTime.makeUnsafe("2026-12-07T10:00:05.000Z"),
    updatedAt: DateTime.makeUnsafe("2026-12-07T10:00:05.000Z"),
  };
}

describe("deriveSubagentStepRows", () => {
  it("computes delta durations and classifies timeouts, errors, JSON rows, and multiline counts", () => {
    const rows = deriveSubagentStepRows([
      { role: "user", text: "Check latency", timestamp: 1_000 },
      {
        role: "toolResult",
        toolName: "query_pg",
        text: "Query timed out after 2.3s",
        isError: true,
        timestamp: 3_300,
      },
      {
        role: "toolResult",
        toolName: "query_pg",
        text: JSON.stringify(Array.from({ length: 24 }, (_, index) => ({ id: index }))),
        timestamp: 6_100,
      },
      {
        role: "toolResult",
        toolName: "read",
        text: "ENOENT: no such file",
        isError: true,
        timestamp: 6_400,
      },
      {
        role: "toolResult",
        toolName: "bash",
        text: "line1\nline2\nline3\nline4\nline5\nline6\nline7",
        timestamp: 7_400,
      },
      {
        role: "toolResult",
        toolName: "http",
        text: "Unexpected status 200 empty body",
        isError: true,
        timestamp: 7_450,
      },
      { role: "system", text: "   ", timestamp: 7_500 },
    ]);

    expect(rows).toHaveLength(6);
    expect(rows[0]?.outcome).toBeNull();
    expect(rows[1]?.outcome).toEqual({
      kind: "timeout",
      durationText: "2.3s",
      durationMs: null,
    });
    expect(rows[2]?.outcome).toEqual({
      kind: "count",
      unit: "rows",
      count: 24,
      durationMs: 2_800,
    });
    expect(rows[3]?.outcome).toEqual({
      kind: "error",
      code: "ENOENT",
      durationMs: 300,
    });
    expect(rows[4]?.outcome).toEqual({
      kind: "count",
      unit: "lines",
      count: 7,
      durationMs: 1_000,
    });
    expect(rows[4]?.isLongOutput).toBe(true);
    expect(rows[5]?.outcome).toEqual({
      kind: "error",
      code: null,
      durationMs: 50,
    });
  });

  it("omits fabricated durations when timestamps are absent or non-monotonic", () => {
    const rows = deriveSubagentStepRows([
      { role: "assistant", text: "Step one", timestamp: 5_000 },
      { role: "assistant", text: "Step two", timestamp: 4_000 },
      { role: "toolResult", toolName: "bash", text: "ok" },
    ]);

    expect(rows[1]?.deltaMs).toBeNull();
    expect(rows[1]?.outcome).toBeNull();
    expect(rows[2]?.outcome).toBeNull();
  });
});

describe("buildSubagentRawDiagnostics", () => {
  it("preserves raw messages, deduplicates retryErrors, and truncates oversized JSON", () => {
    const req: AntigravityRequestTelemetry = {
      id: "r1",
      index: 1,
      timestampMs: 1_000,
      model: "gemini-4-neon",
      role: "main",
      kind: "generation",
      inputTokens: 100,
      cacheReadTokens: 0,
      outputTokens: 50,
      thinkingTokens: 0,
      ttftMs: 200,
      streamingMs: 300,
      durationMs: 500,
      tpsDurationMs: 300,
      tps: 100,
      wholeTps: 100,
      tpsMode: "stream",
      retries: 2,
      retryErrors: ["  HTTP 429 overloaded ", "HTTP 429 overloaded"],
      error: "stream idle timeout",
    };

    const terminalNoRetry: AntigravityRequestTelemetry = {
      ...req,
      id: "r2",
      index: 2,
      retries: 0,
      retryErrors: [],
      error: "context length exceeded",
    };

    const diag = buildSubagentRawDiagnostics({
      agent: makeSubagent(),
      rawMessages: [{ role: "system", text: "   " }],
      recentRequests: [req, terminalNoRetry],
    });
    expect(diag.retryErrors).toEqual([
      "HTTP 429 overloaded",
      "stream idle timeout",
      "context length exceeded",
    ]);
    expect(diag.messageCount).toBe(1);
    expect(diag.truncated).toBe(false);
    expect(JSON.parse(diag.json)).toMatchObject({
      subagent: { id: "scout-1", startedAt: "2026-12-07T10:00:00.000Z" },
      sessionRequestErrors: [
        "HTTP 429 overloaded",
        "stream idle timeout",
        "context length exceeded",
      ],
      messages: [{ role: "system", text: "   " }],
    });

    const capped = buildSubagentRawDiagnostics({
      agent: { ...makeSubagent(), result: "x".repeat(4_000) },
      maxChars: 1_024,
    });
    expect(capped.truncated).toBe(true);
    expect(capped.json.endsWith("\n…")).toBe(true);
  });
});
