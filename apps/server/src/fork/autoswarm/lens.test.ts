import { describe, expect, it } from "vite-plus/test";

import {
  canonicalizeProvider,
  createAutoswarmLensPageState,
  normalizeAutoswarmLine,
} from "./lens.ts";

describe("autoswarm 17-provider lens normalization", () => {
  it("canonicalizes all 17 providers and aliases while preserving unknown values", () => {
    expect(canonicalizeProvider("claude")).toBe("claude-code");
    expect(canonicalizeProvider("codex")).toBe("codex");
    expect(canonicalizeProvider("meta-muse-code")).toBe("muse");
    expect(canonicalizeProvider("opencode")).toBe("opencode");
    expect(canonicalizeProvider("cursor-agent")).toBe("cursor");
    expect(canonicalizeProvider("github-copilot")).toBe("copilot");
    expect(canonicalizeProvider("codebuddy-code")).toBe("codebuddy");
    expect(canonicalizeProvider("hermes-agent")).toBe("hermes");
    expect(canonicalizeProvider("nanobot-ai")).toBe("nanobot");
    expect(canonicalizeProvider("deepseek-harness")).toBe("dsh");
    expect(canonicalizeProvider("grok_build")).toBe("grok");
    expect(canonicalizeProvider("kimi-cli")).toBe("kimi");
    expect(canonicalizeProvider("openjiuwen")).toBe("jiuwen");
    expect(canonicalizeProvider("antigravity")).toBe("agy");
    expect(canonicalizeProvider("pi-coding-agent")).toBe("pi");
    expect(canonicalizeProvider("oh-my-pi")).toBe("omp");
    expect(canonicalizeProvider("devin")).toBe("devin");
    expect(canonicalizeProvider("Devin")).toBe("devin");
    expect(canonicalizeProvider("FutureAgent")).toBe("futureagent");
  });

  it("normalizes Claude stream_event with block index correlation, assistant blocks, and result", () => {
    const state = createAutoswarmLensPageState();
    const startEvents = normalizeAutoswarmLine({
      provider: "claude-code",
      rawLine: JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_start",
          index: 2,
          message: { id: "msg_1" },
          content_block: {
            type: "tool_use",
            id: "tu_1",
            name: "ReadFile",
            input: { path: "a.ts" },
          },
        },
      }),
      cursor: 0,
      state,
      includeRaw: false,
    });
    expect(startEvents).toMatchObject([
      {
        seq: "0:0",
        kind: "tool",
        id: "tu_1",
        title: "ReadFile",
        toolKind: "read",
        status: "running",
      },
    ]);

    const deltaEvents = normalizeAutoswarmLine({
      provider: "claude-code",
      rawLine: JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          message: { id: "msg_1" },
          delta: { type: "text_delta", text: "Hello" },
        },
      }),
      cursor: 100,
      state,
      includeRaw: false,
    });
    expect(deltaEvents).toEqual([{ seq: "100:0", kind: "message", id: "msg_1:2", text: "Hello" }]);

    // Quiet Claude lifecycle types produce no events.
    expect(
      normalizeAutoswarmLine({
        provider: "claude-code",
        rawLine: JSON.stringify({ type: "rate_limit_event" }),
        cursor: 200,
        state,
        includeRaw: false,
      }),
    ).toEqual([]);

    const resultEvents = normalizeAutoswarmLine({
      provider: "claude-code",
      rawLine: JSON.stringify({
        type: "result",
        is_error: false,
        usage: { input_tokens: 120, output_tokens: 45 },
        total_cost_usd: 0.01,
      }),
      cursor: 300,
      state,
      includeRaw: false,
    });
    expect(resultEvents).toMatchObject([
      { seq: "300:0", kind: "usage", usage: { inputTokens: 120, outputTokens: 45 } },
      { seq: "300:1", kind: "turn", status: "completed" },
    ]);
  });

  it("normalizes Codex and silences high-frequency Muse telemetry and hookRun noise", () => {
    const state = createAutoswarmLensPageState();
    const codexOutput = normalizeAutoswarmLine({
      provider: "codex",
      rawLine: JSON.stringify({
        method: "item/commandExecution/outputDelta",
        params: { itemId: "cmd_1", delta: "ok\n" },
      }),
      cursor: 10,
      state,
      includeRaw: false,
    });
    expect(codexOutput).toEqual([
      {
        seq: "10:0",
        kind: "tool",
        id: "cmd_1",
        toolKind: "execute",
        output: "ok\n",
        outputDelta: true,
      },
    ]);

    for (const noisy of [
      { method: "session/contextUsage", params: {} },
      { method: "session/tokenUsage", params: {} },
      { method: "turn/modelAttemptStarted", params: {} },
      { method: "item/started", params: { item: { kind: "hookRun" } } },
      { method: "item/completed", params: { item: { kind: "reminderChild" } } },
    ]) {
      expect(
        normalizeAutoswarmLine({
          provider: "muse",
          rawLine: JSON.stringify(noisy),
          cursor: 20,
          state,
          includeRaw: false,
        }),
      ).toEqual([]);
    }
  });

  it("handles OpenCode dual-mode (ACP delegation + HTTP SSE + sessionID filter)", () => {
    const state = createAutoswarmLensPageState();
    // Mismatched sessionID is filtered out.
    expect(
      normalizeAutoswarmLine({
        provider: "opencode",
        rawLine: JSON.stringify({
          payload: {
            type: "message.part.delta",
            properties: { sessionID: "other", delta: "skip" },
          },
        }),
        cursor: 0,
        state,
        includeRaw: false,
        nativeSessionId: "sess_expected",
      }),
    ).toEqual([]);

    // HTTP SSE branch
    const sse = normalizeAutoswarmLine({
      provider: "opencode",
      rawLine: JSON.stringify({
        payload: {
          type: "message.part.updated",
          properties: {
            sessionID: "sess_expected",
            part: {
              id: "p1",
              type: "tool",
              tool: "grep",
              state: { status: "completed", output: "hit" },
            },
          },
        },
      }),
      cursor: 50,
      state,
      includeRaw: false,
      nativeSessionId: "sess_expected",
    });
    expect(sse).toMatchObject([
      {
        seq: "50:0",
        kind: "tool",
        id: "p1",
        title: "grep",
        toolKind: "search",
        status: "completed",
        output: "hit",
      },
    ]);

    // ACP delegation branch
    const acp = normalizeAutoswarmLine({
      provider: "opencode",
      rawLine: JSON.stringify({
        payload: {
          method: "session/update",
          params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "Hi" } } },
        },
      }),
      cursor: 90,
      state,
      includeRaw: false,
    });
    expect(acp).toEqual([{ seq: "90:0", kind: "message", text: "Hi" }]);
  });

  it("normalizes ACP providers (agy, grok, cursor, etc.), strips backticks, and silences _-prefixed vendor events", () => {
    const state = createAutoswarmLensPageState();
    const agyTool = normalizeAutoswarmLine({
      provider: "agy",
      rawLine: JSON.stringify({
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc_1",
            title: "`apply_patch`",
            kind: "apply_patch",
            status: "running",
          },
        },
      }),
      cursor: 12,
      state,
      includeRaw: false,
    });
    expect(agyTool).toMatchObject([
      {
        seq: "12:0",
        kind: "tool",
        id: "tc_1",
        title: "apply_patch",
        toolKind: "edit",
        status: "running",
      },
    ]);

    const agyStop = normalizeAutoswarmLine({
      provider: "agy",
      rawLine: JSON.stringify({ id: 7, result: { stopReason: "end_turn" } }),
      cursor: 30,
      state,
      includeRaw: false,
    });
    expect(agyStop).toEqual([{ seq: "30:0", kind: "turn", status: "end_turn" }]);

    // Vendor-private notifications silenced across grok / codebuddy / cursor
    expect(
      normalizeAutoswarmLine({
        provider: "grok",
        rawLine: JSON.stringify({ method: "_x.ai/progress", params: {} }),
        cursor: 40,
        state,
        includeRaw: false,
      }),
    ).toEqual([]);
  });

  it("normalizes Pi / OMP RPC, handles agent_end continuation flags, silences prompt_result/session_settled, and bounds raw", () => {
    const state = createAutoswarmLensPageState();
    expect(
      normalizeAutoswarmLine({
        provider: "omp",
        rawLine: JSON.stringify({ type: "prompt_result", ok: true }),
        cursor: 0,
        state,
        includeRaw: false,
      }),
    ).toEqual([]);
    expect(
      normalizeAutoswarmLine({
        provider: "omp",
        rawLine: JSON.stringify({ type: "session_settled" }),
        cursor: 10,
        state,
        includeRaw: false,
      }),
    ).toEqual([]);
    expect(
      normalizeAutoswarmLine({
        provider: "omp",
        rawLine: JSON.stringify({ type: "agent_end", willContinue: true }),
        cursor: 20,
        state,
        includeRaw: false,
      }),
    ).toEqual([]);
    expect(
      normalizeAutoswarmLine({
        provider: "omp",
        rawLine: JSON.stringify({ type: "agent_end", willContinue: false }),
        cursor: 30,
        state,
        includeRaw: false,
      }),
    ).toEqual([{ seq: "30:0", kind: "turn", status: "completed" }]);

    const piTool = normalizeAutoswarmLine({
      provider: "pi",
      rawLine: JSON.stringify({
        type: "tool_execution_start",
        toolCallId: "t1",
        toolName: "bash",
        args: { command: "ls" },
      }),
      cursor: 40,
      state,
      includeRaw: false,
    });
    expect(piTool).toMatchObject([
      {
        seq: "40:0",
        kind: "tool",
        id: "t1",
        title: "bash",
        toolKind: "execute",
        status: "running",
      },
    ]);
    expect(piTool[0]?.raw).toBeUndefined();

    // Unknown provider fallback + includeRaw cap strictly <= 2048 chars
    const longPayload = JSON.stringify({ note: "x".repeat(3000) });
    const unknownEvents = normalizeAutoswarmLine({
      provider: "brand-new-provider",
      rawLine: longPayload,
      cursor: 99,
      state,
      includeRaw: true,
    });
    expect(unknownEvents[0]?.kind).toBe("notice");
    expect(unknownEvents[0]?.raw?.length).toBeLessThanOrEqual(2048);

    // Pi/OMP nested usage.cost.total and bounded tool_execution_end output (<= 4096 chars)
    const piUsage = normalizeAutoswarmLine({
      provider: "omp",
      rawLine: JSON.stringify({
        type: "message_end",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Finished" }],
          usage: { input_tokens: 100, output_tokens: 50, cost: { total: 0.024 } },
        },
      }),
      cursor: 120,
      state,
      includeRaw: false,
    });
    expect(piUsage).toMatchObject([
      { kind: "message", text: "Finished", replace: true },
      { kind: "usage", usage: { inputTokens: 100, outputTokens: 50, costUsd: 0.024 } },
    ]);

    const hugeOutput = "z".repeat(20_000);
    const piToolEnd = normalizeAutoswarmLine({
      provider: "pi",
      rawLine: JSON.stringify({
        type: "tool_execution_end",
        toolCallId: "t_big",
        toolName: "read",
        isError: false,
        result: { content: [{ type: "text", text: hugeOutput }] },
      }),
      cursor: 150,
      state,
      includeRaw: false,
    });
    expect(piToolEnd[0]?.kind).toBe("tool");
    expect(piToolEnd[0]?.output?.length).toBeLessThanOrEqual(4096);

    const claudeToolResult = normalizeAutoswarmLine({
      provider: "claude-code",
      rawLine: JSON.stringify({
        type: "user",
        message: {
          id: "u1",
          content: [{ type: "tool_result", tool_use_id: "tu_big", content: hugeOutput }],
        },
      }),
      cursor: 180,
      state,
      includeRaw: false,
    });
    expect(claudeToolResult[0]?.output?.length).toBeLessThanOrEqual(4096);
  });

  it("normalizes Devin ACP session/update events, quiet updates, and stopReason", () => {
    const state = createAutoswarmLensPageState();

    expect(
      normalizeAutoswarmLine({
        provider: "devin",
        rawLine: JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: "devin-sess-1",
            update: {
              sessionUpdate: "agent_thought_chunk",
              content: { type: "text", text: "Checking build logs..." },
            },
          },
        }),
        cursor: 0,
        state,
        includeRaw: false,
      }),
    ).toEqual([{ seq: "0:0", kind: "thought", text: "Checking build logs..." }]);

    expect(
      normalizeAutoswarmLine({
        provider: "devin",
        rawLine: JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: "devin-sess-1",
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "Fixed the test failure." },
            },
          },
        }),
        cursor: 10,
        state,
        includeRaw: false,
      }),
    ).toEqual([{ seq: "10:0", kind: "message", text: "Fixed the test failure." }]);

    expect(
      normalizeAutoswarmLine({
        provider: "devin",
        rawLine: JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: "devin-sess-1",
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "devin-tc-1",
              title: "bash",
              kind: "bash",
              status: "in_progress",
              rawInput: { command: "vp test" },
            },
          },
        }),
        cursor: 20,
        state,
        includeRaw: false,
      }),
    ).toEqual([
      {
        seq: "20:0",
        kind: "tool",
        id: "devin-tc-1",
        title: "bash",
        toolKind: "execute",
        status: "in_progress",
        input: '{"command":"vp test"}',
      },
    ]);

    expect(
      normalizeAutoswarmLine({
        provider: "devin",
        rawLine: JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: "devin-sess-1",
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "devin-tc-1",
              title: "bash",
              kind: "bash",
              status: "completed",
              content: [{ type: "text", text: "all tests passed" }],
            },
          },
        }),
        cursor: 30,
        state,
        includeRaw: false,
      }),
    ).toEqual([
      {
        seq: "30:0",
        kind: "tool",
        id: "devin-tc-1",
        title: "bash",
        toolKind: "execute",
        status: "completed",
        output: "all tests passed",
      },
    ]);

    expect(
      normalizeAutoswarmLine({
        provider: "devin",
        rawLine: JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: "devin-sess-1",
            update: {
              sessionUpdate: "plan",
              entries: [
                { status: "completed", content: "Inspect diff" },
                { status: "in_progress", content: "Run tests" },
              ],
            },
          },
        }),
        cursor: 40,
        state,
        includeRaw: false,
      }),
    ).toEqual([
      {
        seq: "40:0",
        kind: "plan",
        text: "[completed] Inspect diff\n[in_progress] Run tests",
        replace: true,
      },
    ]);

    expect(
      normalizeAutoswarmLine({
        provider: "devin",
        rawLine: JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: "devin-sess-1",
            update: {
              sessionUpdate: "usage_update",
              usage: { inputTokens: 420, outputTokens: 85, cachedTokens: 60, costUsd: 0.004 },
            },
          },
        }),
        cursor: 50,
        state,
        includeRaw: false,
      }),
    ).toEqual([
      {
        seq: "50:0",
        kind: "usage",
        usage: { inputTokens: 420, outputTokens: 85, cachedTokens: 60, costUsd: 0.004 },
      },
    ]);

    for (const quietUpdate of [
      "available_commands_update",
      "session_info_update",
      "config_option_update",
      "current_mode_update",
    ]) {
      expect(
        normalizeAutoswarmLine({
          provider: "devin",
          rawLine: JSON.stringify({
            jsonrpc: "2.0",
            method: "session/update",
            params: { sessionId: "devin-sess-1", update: { sessionUpdate: quietUpdate } },
          }),
          cursor: 60,
          state,
          includeRaw: false,
        }),
      ).toEqual([]);
    }

    expect(
      normalizeAutoswarmLine({
        provider: "devin",
        rawLine: JSON.stringify({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
        cursor: 70,
        state,
        includeRaw: false,
      }),
    ).toEqual([{ seq: "70:0", kind: "turn", status: "end_turn" }]);
  });

  it("auto-normalizes standard ACP JSON-RPC for unknown future providers while keeping non-ACP objects as notices", () => {
    const state = createAutoswarmLensPageState();

    expect(
      normalizeAutoswarmLine({
        provider: "future-acp-agent",
        rawLine: JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: "future-1",
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "Hello from future ACP agent" },
            },
          },
        }),
        cursor: 0,
        state,
        includeRaw: false,
      }),
    ).toEqual([{ seq: "0:0", kind: "message", text: "Hello from future ACP agent" }]);

    expect(
      normalizeAutoswarmLine({
        provider: "future-acp-agent",
        rawLine: JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: "future-1",
            update: { sessionUpdate: "available_commands_update", availableCommands: [] },
          },
        }),
        cursor: 10,
        state,
        includeRaw: false,
      }),
    ).toEqual([]);

    expect(
      normalizeAutoswarmLine({
        provider: "future-acp-agent",
        rawLine: JSON.stringify({
          jsonrpc: "2.0",
          method: "_future.ai/telemetry",
          params: { latencyMs: 12 },
        }),
        cursor: 20,
        state,
        includeRaw: false,
      }),
    ).toEqual([]);

    expect(
      normalizeAutoswarmLine({
        provider: "future-acp-agent",
        rawLine: JSON.stringify({
          jsonrpc: "2.0",
          id: 9,
          result: { stopReason: "end_turn" },
        }),
        cursor: 30,
        state,
        includeRaw: false,
      }),
    ).toEqual([{ seq: "30:0", kind: "turn", status: "end_turn" }]);

    expect(
      normalizeAutoswarmLine({
        provider: "future-acp-agent",
        rawLine: JSON.stringify({
          jsonrpc: "2.0",
          id: 10,
          method: "session/request_permission",
          params: { sessionId: "future-1" },
        }),
        cursor: 35,
        state,
        includeRaw: false,
      }),
    ).toEqual([]);

    expect(
      normalizeAutoswarmLine({
        provider: "future-acp-agent",
        rawLine: JSON.stringify({
          jsonrpc: "2.0",
          id: 11,
          error: { code: -32603, message: "Future ACP prompt failed" },
        }),
        cursor: 38,
        state,
        includeRaw: false,
      }),
    ).toEqual([{ seq: "38:0", kind: "error", text: "Future ACP prompt failed" }]);

    // Genuinely non-ACP unknown objects still fall back to notice
    for (const nonAcp of [
      { type: "custom_status", message: "booting" },
      { method: "session/update", params: { missingUpdateObject: true } },
      { id: 1, result: { ok: true } },
    ]) {
      const result = normalizeAutoswarmLine({
        provider: "future-acp-agent",
        rawLine: JSON.stringify(nonAcp),
        cursor: 40,
        state,
        includeRaw: false,
      });
      expect(result).toHaveLength(1);
      expect(result[0]?.kind).toBe("notice");
    }
  });
});
