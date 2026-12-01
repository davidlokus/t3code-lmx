import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { AuthSettingsWriteScope } from "./auth.ts";
import {
  AutoswarmAgentId,
  AutoswarmApprovalId,
  AutoswarmApprovalSummary,
  AutoswarmCallDetail,
  AutoswarmCallId,
  AutoswarmGetCallDetailInput,
  AutoswarmMessageId,
  AutoswarmNodeSummary,
  AutoswarmObserverError,
  AutoswarmSessionsSnapshot,
} from "./autoswarm.ts";
import { AUTOSWARM_OBSERVER_CAPABILITY, ExecutionEnvironmentCapabilities } from "./environment.ts";
import { WS_METHODS, WsRpcGroup } from "./rpc.ts";
import {
  ClientServerSettingsPatch,
  DEFAULT_SERVER_SETTINGS,
  requiredScopesForServerSettingsPatch,
  ServerSettings,
  ServerSettingsPatch,
} from "./settings.ts";

const decodeCallId = Schema.decodeUnknownSync(AutoswarmCallId);
const decodeAgentId = Schema.decodeUnknownSync(AutoswarmAgentId);
const decodeApprovalId = Schema.decodeUnknownSync(AutoswarmApprovalId);
const decodeMessageId = Schema.decodeUnknownSync(AutoswarmMessageId);
const decodeApproval = Schema.decodeUnknownSync(AutoswarmApprovalSummary);
const decodeCallDetail = Schema.decodeUnknownSync(AutoswarmCallDetail);
const decodeGetCallDetailInput = Schema.decodeUnknownSync(AutoswarmGetCallDetailInput);
const decodeNode = Schema.decodeUnknownSync(AutoswarmNodeSummary);
const encodeNode = Schema.encodeSync(AutoswarmNodeSummary);
const decodeSnapshot = Schema.decodeUnknownSync(AutoswarmSessionsSnapshot);
const encodeSnapshot = Schema.encodeSync(AutoswarmSessionsSnapshot);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const decodeClientServerSettingsPatch = Schema.decodeUnknownSync(ClientServerSettingsPatch);
const encodeServerSettingsPatch = Schema.encodeSync(ServerSettingsPatch);
const decodeCapabilities = Schema.decodeUnknownSync(ExecutionEnvironmentCapabilities);

describe("Autoswarm record ID schemas", () => {
  it("accepts strictly valid lowercase hex IDs", () => {
    expect(decodeCallId("call_025aa45c")).toBe("call_025aa45c");
    expect(decodeAgentId("main_abcdef01")).toBe("main_abcdef01");
    expect(decodeAgentId("call_0123456789abcdef")).toBe("call_0123456789abcdef");
    expect(decodeApprovalId("approval_deadbeef")).toBe("approval_deadbeef");
    expect(decodeMessageId("msg_9f8e7d6c5b4a")).toBe("msg_9f8e7d6c5b4a");
  });

  it("rejects path traversal, uppercase hex, empty suffix, and wrong prefixes", () => {
    const badCallIds = [
      "",
      "call_",
      "call_ABCDEF",
      "main_abcdef01",
      "../call_025aa45c",
      "call_025aa45c/../../etc/passwd",
      "call_025aa45c\0",
      `call_${"a".repeat(65)}`,
    ];
    for (const candidate of badCallIds) {
      expect(() => decodeCallId(candidate)).toThrow();
    }

    expect(() => decodeAgentId("worker_abcdef01")).toThrow();
    expect(() => decodeApprovalId("call_abcdef01")).toThrow();
    expect(() => decodeMessageId("approval_abcdef01")).toThrow();
  });
});

describe("Autoswarm payload edge shapes", () => {
  it("decodes approvals with both string and numeric nativeRequestId", () => {
    const base = {
      requestId: "approval_1a2b3c4d",
      callId: "call_1a2b3c4d",
      agentId: "call_1a2b3c4d",
      kind: "approval_required",
      provider: "codex",
      nativeTurn: 2,
      workspace: "/repo/app",
      scopes: ["turn", "session"],
      delegateToParent: false,
      userRequired: true,
      pending: true,
      needsUser: true,
      createdAt: "2026-12-01T10:00:00Z",
      summary: "Run git status",
    } as const;

    expect(decodeApproval({ ...base, nativeRequestId: 42 }).nativeRequestId).toBe(42);
    expect(decodeApproval({ ...base, nativeRequestId: "req-abc-123" }).nativeRequestId).toBe(
      "req-abc-123",
    );
  });

  it("decodes negative exit codes, unavailable streams, and open provider names", () => {
    const detail = decodeCallDetail({
      call: {
        callId: "call_64b1037f",
        agentId: "call_64b1037f",
        controllerId: null,
        provider: "future-agent",
        canonicalProvider: "future-agent",
        state: "cancelled",
        model: null,
        effort: null,
        workspace: "/repo/app",
        createdAt: "2026-12-01T10:00:00Z",
        startedAt: "2026-12-01T10:00:01Z",
        finishedAt: "2026-12-01T10:00:05Z",
        exitCode: -15,
        finishReason: "terminated",
        error: "SIGTERM",
        promptPreview: "Investigate stream",
        resultPreview: null,
        hasEventsStream: false,
        hasLiveStream: false,
        pendingApprovalCount: 0,
        needsUserCount: 0,
        totalApprovalCount: 0,
      },
      prompt: "Investigate stream",
      promptTruncated: false,
      command: ["future-agent", "--json"],
      returnMode: "wait",
      previousCall: null,
      nativeSessionId: null,
      parent: null,
      handle: null,
      result: {
        outcome: "cancelled",
        content: "",
        contentTruncated: false,
        error: "SIGTERM",
        exitCode: -15,
        finishReason: "terminated",
        finishedAt: "2026-12-01T10:00:05Z",
      },
      delivery: null,
      cancelledAt: "2026-12-01T10:00:05Z",
      communicationError: null,
      approvals: [],
      messages: [],
      stream: {
        available: false,
        source: "none",
        events: [],
        before: 0,
        end: 0,
        size: 0,
        captureTruncated: false,
        oversizedLinesSkipped: 0,
        replayedBoundaryHit: false,
      },
      warnings: [
        {
          code: "capture_truncated",
          message: "Stream reached 64 MiB capture limit.",
          target: "call_64b1037f",
        },
      ],
    });

    expect(detail.call.exitCode).toBe(-15);
    expect(detail.result?.exitCode).toBe(-15);
    expect(detail.stream.available).toBe(false);
    expect(detail.stream.source).toBe("none");
  });

  it("round-trips recursive multi-level AutoswarmNodeSummary trees in snapshots", () => {
    const leaf = decodeNode({
      id: "call_33333333",
      name: "Leaf verifier",
      peerName: "verifier",
      ownerId: "call_22222222",
      controllerId: "main_11111111",
      external: false,
      missingOwner: false,
      state: "completed",
      latestCallId: "call_33333333",
      provider: "omp",
      canonicalProvider: "omp",
      model: "gpt-5.4",
      effort: "high",
      workspace: "/repo/app",
      updatedAt: "2026-12-01T10:05:00Z",
      calls: [],
      pendingApprovalCount: 0,
      needsUserCount: 0,
      messageCount: 1,
      children: [],
    });

    const child = decodeNode({
      id: "call_22222222",
      name: "Worker",
      peerName: "backend",
      ownerId: "main_11111111",
      controllerId: "main_11111111",
      external: false,
      missingOwner: false,
      state: "running",
      latestCallId: "call_22222222",
      provider: "agy",
      canonicalProvider: "agy",
      model: "gemini-2.5-pro",
      effort: null,
      workspace: "/repo/app",
      updatedAt: "2026-12-01T10:06:00Z",
      calls: [],
      pendingApprovalCount: 0,
      needsUserCount: 0,
      messageCount: 2,
      children: [leaf],
    });

    const root = decodeNode({
      id: "main_11111111",
      name: "Coordinator",
      peerName: "coordinator",
      ownerId: null,
      controllerId: "main_11111111",
      external: true,
      missingOwner: false,
      externalBinding: {
        host: "claude-code",
        sessionId: "sess-1",
        endpoint: null,
        mode: "mcp",
        workspace: "/repo/app",
      },
      state: "delegated",
      latestCallId: null,
      provider: null,
      canonicalProvider: null,
      model: null,
      effort: null,
      workspace: "/repo/app",
      updatedAt: "2026-12-01T10:06:00Z",
      calls: [],
      pendingApprovalCount: 0,
      needsUserCount: 0,
      messageCount: 0,
      children: [child],
    });

    const roundTrippedNode = decodeNode(encodeNode(root));
    expect(roundTrippedNode.children[0]?.children[0]?.id).toBe("call_33333333");

    const snapshot = decodeSnapshot({
      enabled: true,
      homePath: "/Users/dev/.autoswarm",
      exists: true,
      revision: 3,
      scannedAt: "2026-12-01T10:06:01.000Z",
      truncated: false,
      counts: {
        enabled: true,
        exists: true,
        revision: 3,
        needsYou: 0,
        running: 1,
        total: 1,
      },
      sessions: [
        {
          sessionId: "main_11111111",
          root: roundTrippedNode,
          external: true,
          controllerId: "main_11111111",
          counts: {
            running: 1,
            waiting: 0,
            delegated: 1,
            completed: 1,
            failed: 0,
            cancelled: 0,
            interrupted: 0,
            total: 3,
          },
          updatedAt: "2026-12-01T10:06:00Z",
          done: false,
          messages: [
            {
              messageId: "msg_a1b2c3d4",
              agentId: "call_22222222",
              kind: "agent_message",
              from: "coordinator",
              to: "backend",
              contentPreview: "Start scan",
              content: "Start scan",
              contentTruncated: false,
              interrupt: false,
              replyTo: null,
              createdAt: "2026-12-01T10:01:00Z",
              deliveryState: "delivered",
            },
          ],
          pendingApprovals: [],
        },
      ],
      assistants: [],
      warnings: [],
    });

    expect(decodeSnapshot(encodeSnapshot(snapshot))).toEqual(snapshot);
  });

  it("validates AutoswarmGetCallDetailInput bounds and AutoswarmObserverError message", () => {
    expect(
      decodeGetCallDetailInput({
        callId: "call_025aa45c",
        before: 0,
        maxLines: 400,
        includeRaw: false,
      }),
    ).toEqual({
      callId: "call_025aa45c",
      before: 0,
      maxLines: 400,
      includeRaw: false,
    });

    expect(() => decodeGetCallDetailInput({ callId: "call_025aa45c", before: -1 })).toThrow();
    expect(() => decodeGetCallDetailInput({ callId: "call_025aa45c", maxLines: 0 })).toThrow();
    expect(() => decodeGetCallDetailInput({ callId: "../etc/passwd" })).toThrow();

    const error = new AutoswarmObserverError({
      reason: "disabled",
      detail: "AutoSwarm observer is disabled for this environment.",
    });
    expect(error._tag).toBe("AutoswarmObserverError");
    expect(error.message).toBe("AutoSwarm observer is disabled for this environment.");
  });
});

describe("AutoSwarm settings, capability negotiation, and RPC wiring", () => {
  it("defaults autoswarmObserver off and trims homePath on decode and patch", () => {
    expect(DEFAULT_SERVER_SETTINGS.autoswarmObserver).toEqual({
      enabled: false,
      homePath: "",
    });
    expect(decodeServerSettings({}).autoswarmObserver).toEqual({
      enabled: false,
      homePath: "",
    });

    const partial = decodeServerSettings({
      autoswarmObserver: { enabled: true, homePath: "  /var/lib/autoswarm  " },
    });
    expect(partial.autoswarmObserver).toEqual({
      enabled: true,
      homePath: "/var/lib/autoswarm",
    });
    expect(decodeServerSettings(encodeServerSettings(partial)).autoswarmObserver).toEqual(
      partial.autoswarmObserver,
    );

    const patch = { autoswarmObserver: { enabled: true } };
    expect(decodeClientServerSettingsPatch(patch)).toEqual(patch);
    expect(encodeServerSettingsPatch(decodeServerSettingsPatch(patch))).toEqual(patch);
    expect(
      decodeClientServerSettingsPatch({ autoswarmObserver: { homePath: "  ~/.autoswarm  " } }),
    ).toEqual({
      autoswarmObserver: { homePath: "~/.autoswarm" },
    });
    expect(() => decodeServerSettingsPatch({ autoswarmObserver: { enabled: "true" } })).toThrow();
  });

  it("requires settings:write scope for autoswarmObserver patches", () => {
    expect(requiredScopesForServerSettingsPatch({ autoswarmObserver: { enabled: true } })).toEqual([
      AuthSettingsWriteScope,
    ]);
    expect(
      requiredScopesForServerSettingsPatch({ autoswarmObserver: { homePath: "/tmp/swarm" } }),
    ).toEqual([AuthSettingsWriteScope]);
  });

  it("supports optional autoswarmObserver capability and registers all four Phase 1 RPCs", () => {
    expect(AUTOSWARM_OBSERVER_CAPABILITY).toBe("autoswarmObserver");
    expect(decodeCapabilities({ repositoryIdentity: true })).toEqual({ repositoryIdentity: true });
    expect(decodeCapabilities({ repositoryIdentity: true, autoswarmObserver: true })).toEqual({
      repositoryIdentity: true,
      autoswarmObserver: true,
    });

    expect(WS_METHODS.autoswarmListSessions).toBe("autoswarm.listSessions");
    expect(WS_METHODS.autoswarmSubscribeSessions).toBe("autoswarm.subscribeSessions");
    expect(WS_METHODS.autoswarmSubscribeCounts).toBe("autoswarm.subscribeCounts");
    expect(WS_METHODS.autoswarmGetCallDetail).toBe("autoswarm.getCallDetail");
    expect(WsRpcGroup.requests.has(WS_METHODS.autoswarmListSessions)).toBe(true);
    expect(WsRpcGroup.requests.has(WS_METHODS.autoswarmSubscribeSessions)).toBe(true);
    expect(WsRpcGroup.requests.has(WS_METHODS.autoswarmSubscribeCounts)).toBe(true);
    expect(WsRpcGroup.requests.has(WS_METHODS.autoswarmGetCallDetail)).toBe(true);
  });
});
