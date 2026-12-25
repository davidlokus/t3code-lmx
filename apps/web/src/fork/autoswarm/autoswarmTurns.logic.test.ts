import {
  AutoswarmApprovalId,
  AutoswarmCallId,
  type AutoswarmCallSummary,
  type AutoswarmNodeSummary,
  type AutoswarmNormalizedEvent,
  type AutoswarmSessionSummary,
} from "@t3tools/contracts/autoswarm";
import { MessageId, NodeId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  filterAvailableSettingsSearchItems,
  isSettingsSearchScopeAvailable,
  searchSettings,
} from "~/components/settings/settingsSearch";
import { resolveAutoswarmProviderMeta } from "./autoswarmProviders";
import {
  buildApprovalCliCommands,
  buildAutoswarmParticipantNameMap,
  collectSessionProviders,
  defaultAutoswarmListTab,
  extractAutoSwarmCallIdsFromProjection,
  filterAutoswarmSessions,
  findAutoswarmCallTarget,
  flattenSessionNodes,
  foldAutoswarmStreamEvents,
  formatAutoswarmBytes,
  formatAutoswarmDuration,
  mergeOlderStreamEvents,
  validateAutoswarmSearch,
} from "./autoswarmTurns.logic";

function makeCall(
  callId: string,
  overrides: Partial<AutoswarmCallSummary> = {},
): AutoswarmCallSummary {
  return {
    callId: AutoswarmCallId.make(callId),
    agentId: callId,
    controllerId: "main_00000000000000000000000000000001",
    provider: "omp",
    canonicalProvider: "omp",
    state: "running",
    model: "claude-sonnet-4-6",
    effort: "high",
    workspace: "/workspace/repo",
    createdAt: "2026-12-01T10:00:00.000Z",
    startedAt: "2026-12-01T10:00:01.000Z",
    finishedAt: null,
    exitCode: null,
    finishReason: null,
    error: null,
    promptPreview: "Review the diff",
    resultPreview: null,
    hasEventsStream: true,
    hasLiveStream: true,
    pendingApprovalCount: 0,
    needsUserCount: 0,
    totalApprovalCount: 0,
    ...overrides,
  };
}

function makeNode(id: string, overrides: Partial<AutoswarmNodeSummary> = {}): AutoswarmNodeSummary {
  return {
    id,
    name: id,
    peerName: null,
    ownerId: null,
    controllerId: null,
    external: false,
    missingOwner: false,
    state: "running",
    latestCallId: null,
    provider: "omp",
    canonicalProvider: "omp",
    model: null,
    effort: null,
    workspace: "/workspace/repo",
    updatedAt: "2026-12-01T10:01:00.000Z",
    calls: [],
    pendingApprovalCount: 0,
    needsUserCount: 0,
    messageCount: 0,
    children: [],
    ...overrides,
  };
}

function makeSession(
  sessionId: string,
  overrides: Partial<AutoswarmSessionSummary> = {},
): AutoswarmSessionSummary {
  return {
    sessionId,
    root: makeNode(sessionId),
    external: false,
    controllerId: null,
    counts: {
      running: 1,
      waiting: 0,
      delegated: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
      interrupted: 0,
      total: 1,
    },
    updatedAt: "2026-12-01T10:01:00.000Z",
    done: false,
    messages: [],
    pendingApprovals: [],
    ...overrides,
  };
}

describe("resolveAutoswarmProviderMeta", () => {
  it("resolves all 17 AutoSwarm providers including aliases and fork providers", () => {
    const cases = [
      ["claude-code", "claude-code", "Claude Code", "driver"],
      ["claude_code", "claude-code", "Claude Code", "driver"],
      ["codex", "codex", "Codex", "driver"],
      ["meta-muse-code", "muse", "Muse", "driver"],
      ["opencode", "opencode", "OpenCode", "driver"],
      ["cursor-agent", "cursor", "Cursor", "driver"],
      ["github-copilot", "copilot", "Copilot CLI", "monogram"],
      ["codebuddy-code", "codebuddy", "CodeBuddy", "monogram"],
      ["hermes-agent", "hermes", "Hermes", "monogram"],
      ["nanobot-ai", "nanobot", "Nanobot", "monogram"],
      ["deepseek-harness", "dsh", "DeepSeek Harness", "monogram"],
      ["grok_build", "grok", "Grok Build", "xai"],
      ["kimi-cli", "kimi", "Kimi Code", "monogram"],
      ["openjiuwen", "jiuwen", "JiuwenSwarm", "monogram"],
      ["antigravity-cli", "agy", "Antigravity", "driver"],
      ["pi-coding-agent", "pi", "Pi", "driver"],
      ["oh-my-pi", "omp", "Oh-My-Pi", "driver"],
      ["devin", "devin", "Devin", "monogram"],
    ] as const;

    for (const [input, canonicalId, label, iconKind] of cases) {
      expect(resolveAutoswarmProviderMeta(input)).toMatchObject({
        canonicalId,
        label,
        iconKind,
      });
    }

    expect(resolveAutoswarmProviderMeta("devin")).toEqual({
      canonicalId: "devin",
      label: "Devin",
      monogram: "DV",
      driverKind: null,
      iconKind: "monogram",
    });
    expect(resolveAutoswarmProviderMeta("Devin")).toEqual(resolveAutoswarmProviderMeta("devin"));
  });

  it("falls back safely for unknown or empty providers", () => {
    expect(resolveAutoswarmProviderMeta("future-agent")).toEqual({
      canonicalId: "future-agent",
      label: "Future-agent",
      monogram: "FA",
      driverKind: null,
      iconKind: "bot",
    });
    expect(resolveAutoswarmProviderMeta(null)).toEqual({
      canonicalId: "unknown",
      label: "Unknown",
      monogram: "??",
      driverKind: null,
      iconKind: "bot",
    });
  });
});

describe("autoswarmTurns.logic", () => {
  it("validates URL search params and rejects invalid call IDs", () => {
    expect(
      validateAutoswarmSearch({
        env: " local ",
        session: "main_abc",
        call: "call_0123456789abcdef",
        tab: "needs-you",
        view: "approvals",
      }),
    ).toEqual({
      env: "local",
      session: "main_abc",
      call: "call_0123456789abcdef",
      tab: "needs-you",
      view: "approvals",
    });

    expect(
      validateAutoswarmSearch({
        call: "../etc/passwd",
        tab: "invalid",
        view: "unknown",
      }),
    ).toEqual({
      env: undefined,
      session: undefined,
      call: undefined,
      tab: undefined,
      view: undefined,
    });
  });

  it("picks default tab and filters sessions across needs-you, running, all, and search queries", () => {
    const waitingCall = makeCall("call_1111111111111111", {
      provider: "agy",
      canonicalProvider: "agy",
      promptPreview: "Deploy staging cluster",
    });
    const runningCall = makeCall("call_2222222222222222", {
      provider: "pi",
      canonicalProvider: "pi",
      promptPreview: "Audit parser",
    });
    const doneCall = makeCall("call_3333333333333333", {
      provider: "omp",
      canonicalProvider: "omp",
      state: "completed",
      promptPreview: "Generate release notes",
    });

    const waitingSession = makeSession("main_1", {
      root: makeNode("main_1", {
        name: "Release swarm",
        state: "waiting",
        calls: [waitingCall],
        latestCallId: waitingCall.callId,
      }),
      counts: {
        running: 0,
        waiting: 1,
        delegated: 0,
        completed: 0,
        failed: 0,
        cancelled: 0,
        interrupted: 0,
        total: 1,
      },
    });
    const runningSession = makeSession("main_2", {
      root: makeNode("main_2", {
        name: "Parser audit",
        state: "running",
        calls: [runningCall],
        latestCallId: runningCall.callId,
      }),
    });
    const completedSession = makeSession("main_3", {
      root: makeNode("main_3", {
        name: "Release notes",
        state: "completed",
        calls: [doneCall],
        latestCallId: doneCall.callId,
      }),
      counts: {
        running: 0,
        waiting: 0,
        delegated: 0,
        completed: 1,
        failed: 0,
        cancelled: 0,
        interrupted: 0,
        total: 1,
      },
      done: true,
    });

    const allSessions = [waitingSession, runningSession, completedSession];
    expect(defaultAutoswarmListTab(allSessions)).toBe("needs-you");
    expect(defaultAutoswarmListTab([runningSession, completedSession])).toBe("running");
    expect(defaultAutoswarmListTab([completedSession])).toBe("all");

    expect(
      filterAutoswarmSessions(allSessions, { tab: "needs-you", query: "" }).map((s) => s.sessionId),
    ).toEqual(["main_1"]);
    expect(
      filterAutoswarmSessions(allSessions, { tab: "running", query: "" }).map((s) => s.sessionId),
    ).toEqual(["main_1", "main_2"]);
    expect(
      filterAutoswarmSessions(allSessions, { tab: "all", query: "antigravity" }).map(
        (s) => s.sessionId,
      ),
    ).toEqual(["main_1"]);
    expect(
      filterAutoswarmSessions(allSessions, { tab: "all", query: "call_33333333" }).map(
        (s) => s.sessionId,
      ),
    ).toEqual(["main_3"]);
  });

  it("collects unique canonical providers, guards cyclic trees, and finds deep-linked calls", () => {
    const childCall = makeCall("call_aaaa1111aaaa1111", {
      provider: "oh-my-pi",
      canonicalProvider: "omp",
    });
    const child = makeNode("call_aaaa1111aaaa1111", {
      provider: "oh-my-pi",
      canonicalProvider: "omp",
      calls: [childCall],
      latestCallId: childCall.callId,
    });
    const root = makeNode("main_root", {
      provider: "claude_code",
      canonicalProvider: "claude-code",
      children: [child],
    });
    const session = makeSession("main_root", { root });

    expect(collectSessionProviders(root)).toEqual(["claude-code", "omp"]);
    expect(flattenSessionNodes(root).map((entry) => [entry.node.id, entry.depth])).toEqual([
      ["main_root", 0],
      ["call_aaaa1111aaaa1111", 1],
    ]);
    expect(findAutoswarmCallTarget([session], [], childCall.callId)?.node.id).toBe(
      "call_aaaa1111aaaa1111",
    );
  });

  it("folds message deltas, tool call updates, and prepends older pages without duplicates", () => {
    const events: ReadonlyArray<AutoswarmNormalizedEvent> = [
      { seq: "1", kind: "thought", id: "t1", text: "Checking " },
      { seq: "2", kind: "thought", id: "t1", text: "tests..." },
      {
        seq: "3",
        kind: "tool",
        id: "tool-1",
        title: "bash",
        toolKind: "execute",
        status: "running",
        input: "vp test",
      },
      {
        seq: "4",
        kind: "tool",
        id: "tool-1",
        status: "completed",
        output: "ok\n",
        outputDelta: true,
      },
      { seq: "5", kind: "tool", id: "tool-1", output: "done", outputDelta: true },
      { seq: "6", kind: "message", id: "m1", text: "Hello " },
      { seq: "7", kind: "message", id: "m1", text: "world" },
      { seq: "8", kind: "message", id: "m1", text: "Final answer", replace: true },
      { seq: "9", kind: "usage", usage: { inputTokens: 120, outputTokens: 45, costUsd: 0.01 } },
      { seq: "10", kind: "turn", status: "completed" },
    ];

    const blocks = foldAutoswarmStreamEvents(events);
    expect(blocks).toEqual([
      { kind: "thought", key: "thought:1", id: "t1", text: "Checking tests...", raw: undefined },
      {
        kind: "tool",
        key: "tool:3",
        id: "tool-1",
        title: "bash",
        toolKind: "execute",
        status: "completed",
        input: "vp test",
        output: "ok\ndone",
        truncated: false,
        raw: undefined,
      },
      { kind: "message", key: "message:6", id: "m1", text: "Final answer", raw: undefined },
      {
        kind: "usage",
        key: "usage:9",
        inputTokens: 120,
        outputTokens: 45,
        cachedTokens: undefined,
        costUsd: 0.01,
      },
      { kind: "turn", key: "turn:10", status: "completed", text: undefined },
    ]);

    const merged = mergeOlderStreamEvents(
      [
        { seq: "0", kind: "user", text: "Start" },
        { seq: "1", kind: "thought", id: "t1", text: "Duplicate" },
      ],
      events,
    );
    expect(merged.map((event) => event.seq)).toEqual([
      "0",
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
      "9",
      "10",
    ]);
  });

  it("isolates tool IDs across turn boundaries without mutating prior turn blocks", () => {
    const events: ReadonlyArray<AutoswarmNormalizedEvent> = [
      {
        seq: "1",
        kind: "tool",
        id: "call_1",
        title: "read",
        toolKind: "read",
        status: "running",
        input: "a.ts",
      },
      { seq: "2", kind: "tool", id: "call_1", status: "completed", output: "first output" },
      { seq: "3", kind: "turn", status: "completed" },
      {
        seq: "4",
        kind: "tool",
        id: "call_1",
        title: "edit",
        toolKind: "edit",
        status: "running",
        input: "b.ts",
      },
      { seq: "5", kind: "tool", id: "call_1", status: "completed", output: "second output" },
    ];

    expect(foldAutoswarmStreamEvents(events)).toEqual([
      {
        kind: "tool",
        key: "tool:1",
        id: "call_1",
        title: "read",
        toolKind: "read",
        status: "completed",
        input: "a.ts",
        output: "first output",
        truncated: false,
        raw: undefined,
      },
      { kind: "turn", key: "turn:3", status: "completed", text: undefined },
      {
        kind: "tool",
        key: "tool:4",
        id: "call_1",
        title: "edit",
        toolKind: "edit",
        status: "completed",
        input: "b.ts",
        output: "second output",
        truncated: false,
        raw: undefined,
      },
    ]);
  });

  it("preserves consecutive id-less replace blocks from Pi/OMP message_end while still replacing id-matched updates", () => {
    const events: ReadonlyArray<AutoswarmNormalizedEvent> = [
      { seq: "1", kind: "thought", text: "Step 1", replace: true },
      { seq: "2", kind: "thought", text: "Step 2", replace: true },
      { seq: "3", kind: "message", text: "Part " },
      { seq: "4", kind: "message", text: "A" },
      { seq: "5", kind: "message", text: "Part A", replace: true },
      { seq: "6", kind: "message", text: "Part B", replace: true },
      { seq: "7", kind: "message", text: "Follow-up " },
      { seq: "8", kind: "message", text: "delta" },
      { seq: "9", kind: "message", id: "part-1", text: "Draft", replace: true },
      { seq: "10", kind: "message", id: "part-1", text: "Updated draft", replace: true },
    ];

    expect(foldAutoswarmStreamEvents(events)).toEqual([
      { kind: "thought", key: "thought:1", id: undefined, text: "Step 1", raw: undefined },
      { kind: "thought", key: "thought:2", id: undefined, text: "Step 2", raw: undefined },
      { kind: "message", key: "message:3", id: undefined, text: "Part A", raw: undefined },
      { kind: "message", key: "message:6", id: undefined, text: "Part B", raw: undefined },
      { kind: "message", key: "message:7", id: undefined, text: "Follow-up delta", raw: undefined },
      { kind: "message", key: "message:9", id: "part-1", text: "Updated draft", raw: undefined },
    ]);
  });

  it("builds read-only CLI commands for approvals and interactions", () => {
    expect(
      buildApprovalCliCommands({
        requestId: AutoswarmApprovalId.make("approval_0123456789abcdef"),
        kind: "approval_required",
        scopes: ["once", "session"],
      }),
    ).toEqual({
      allowCommand: "autoswarm approve approval_0123456789abcdef --allow --scope once",
      denyCommand: "autoswarm approve approval_0123456789abcdef --deny",
    });

    expect(
      buildApprovalCliCommands({
        requestId: AutoswarmApprovalId.make("approval_fedcba9876543210"),
        kind: "interaction_required",
        scopes: [],
      }),
    ).toEqual({
      allowCommand: "autoswarm answer approval_fedcba9876543210 --json '{}'",
    });
  });

  it("extracts up to 10 deduplicated call_<hex> IDs from thread projections", () => {
    const now = DateTime.makeUnsafe("2026-12-01T10:00:00.000Z");
    const ids = extractAutoSwarmCallIdsFromProjection({
      messages: [
        {
          id: MessageId.make("m1"),
          threadId: ThreadId.make("t1"),
          runId: null,
          nodeId: null,
          role: "assistant",
          text: "Spawned call_aaaaaaaaaaaaaaaa and call_bbbbbbbb; also check call_1234",
          attachments: [],
          streaming: false,
          createdBy: "agent",
          creationSource: "provider",
          createdAt: now,
          updatedAt: now,
        },
      ],
      turnItems: [
        {
          id: TurnItemId.make("ti1"),
          threadId: ThreadId.make("t1"),
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "completed",
          title: "autoswarm spawn",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "command_execution",
          input: "autoswarm spawn --provider omp",
          output: '{"call_id":"call_cccccccccccccccc","peer":"call_bbbbbbbb"}',
        },
        {
          id: TurnItemId.make("ti2"),
          threadId: ThreadId.make("t1"),
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 2,
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "dynamic_tool",
          toolName: "autoswarm",
          input: { target: "call_dddddddddddddddd" },
          output: { nested: ["call_eeeeeeeeeeeeeeee"] },
        },
      ],
      subagents: [
        {
          id: NodeId.make("n1"),
          threadId: ThreadId.make("t1"),
          runId: null,
          parentNodeId: NodeId.make("n0"),
          origin: "provider_native",
          createdBy: "agent",
          driver: ProviderDriverKind.make("omp"),
          providerInstanceId: ProviderInstanceId.make("omp"),
          providerThreadId: null,
          childThreadId: null,
          nativeTaskRef: null,
          model: null,
          status: "completed",
          title: "Worker call_ffffffffffffffff",
          prompt: "run",
          result: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
        },
      ],
    });

    expect(ids).toEqual([
      "call_eeeeeeeeeeeeeeee",
      "call_dddddddddddddddd",
      "call_cccccccccccccccc",
      "call_bbbbbbbb",
      "call_aaaaaaaaaaaaaaaa",
      "call_ffffffffffffffff",
    ]);
  });

  it("formats durations and byte sizes concisely", () => {
    const start = "2026-12-01T10:00:00.000Z";
    expect(formatAutoswarmDuration(start, "2026-12-01T10:00:00.400Z", 0)).toBe("<1s");
    expect(formatAutoswarmDuration(start, "2026-12-01T10:00:42.000Z", 0)).toBe("42s");
    expect(formatAutoswarmDuration(start, "2026-12-01T10:02:15.000Z", 0)).toBe("2m 15s");
    expect(formatAutoswarmDuration(start, "2026-12-01T11:05:00.000Z", 0)).toBe("1h 5m");
    expect(formatAutoswarmBytes(512)).toBe("512 B");
    expect(formatAutoswarmBytes(2048)).toBe("2.0 KB");
    expect(formatAutoswarmBytes(67_108_864)).toBe("64.0 MB");
  });

  it("gates AutoSwarm Labs settings search items on server capability", () => {
    const baseAvailability = {
      hasCloudPublicConfig: false,
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      canManageLocalBackend: false,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: false,
    };

    const hidden = searchSettings(
      "autoswarm",
      filterAvailableSettingsSearchItems({
        ...baseAvailability,
        hasAutoswarmObserverEnvironment: false,
      }),
    );
    expect(hidden.map((item) => item.id)).toEqual([]);

    const shown = searchSettings(
      "autoswarm",
      filterAvailableSettingsSearchItems({
        ...baseAvailability,
        hasAutoswarmObserverEnvironment: true,
      }),
    );
    expect(shown.map((item) => item.id)).toEqual(["autoswarm-observer", "autoswarm-observer-home"]);
    for (const item of shown) {
      expect(item.scope).toBe("environment-defaults");
      expect(isSettingsSearchScopeAvailable(item.scope ?? null, "all")).toBe(true);
      expect(isSettingsSearchScopeAvailable(item.scope ?? null, "environment")).toBe(true);
      expect(isSettingsSearchScopeAvailable(item.scope ?? null, "project")).toBe(false);
      expect(isSettingsSearchScopeAvailable(item.scope ?? null, "checkout")).toBe(false);
    }
  });

  it("indexes P2P participant labels across sibling sessions without clobbering (@peerName)", () => {
    const callA = makeCall("call_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    const callA2 = makeCall("call_aaaa2222222222222222222222222222");
    const callB = makeCall("call_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    const callAssist = makeCall("call_cccccccccccccccccccccccccccccccc");

    const sessionA = makeSession(callA.callId, {
      root: makeNode(callA.callId, {
        name: "Typography Renderer",
        peerName: "typography-renderer",
        latestCallId: callA2.callId,
        calls: [callA, callA2],
      }),
    });
    const sessionB = makeSession(callB.callId, {
      root: makeNode(callB.callId, {
        name: "Layout Stabilizer",
        peerName: "layout-stabilizer",
        latestCallId: callB.callId,
        calls: [callB],
      }),
    });
    const assistant = makeNode(callAssist.callId, {
      name: "helper",
      peerName: "helper",
      latestCallId: callAssist.callId,
      calls: [callAssist],
    });

    const names = buildAutoswarmParticipantNameMap({
      sessions: [sessionA, sessionB],
      assistants: [assistant],
    });

    expect(names.get(callA.callId)).toBe("Typography Renderer (@typography-renderer)");
    expect(names.get(callA2.callId)).toBe("Typography Renderer (@typography-renderer)");
    expect(names.get(callB.callId)).toBe("Layout Stabilizer (@layout-stabilizer)");
    expect(names.get(callAssist.callId)).toBe("helper");
  });
});
