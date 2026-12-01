import { describe, expect, it } from "vite-plus/test";

import {
  projectAutoswarmSnapshot,
  type RawAutoswarmAgent,
  type RawAutoswarmCall,
  type RawAutoswarmMessage,
} from "./model.ts";

const makeCall = (
  overrides: Partial<RawAutoswarmCall> & { readonly callId: string },
): RawAutoswarmCall => ({
  agentId: overrides.callId,
  controllerId: null,
  provider: "omp",
  state: "completed",
  model: "gpt-5.4",
  effort: null,
  workspace: "/repo/app",
  createdAt: "2026-12-01T10:00:00Z",
  startedAt: "2026-12-01T10:00:01Z",
  finishedAt: "2026-12-01T10:01:00Z",
  exitCode: 0,
  finishReason: "end_turn",
  error: null,
  prompt: "Default task prompt",
  resultPreview: "Done",
  nativeSessionId: null,
  parent: null,
  communicationName: null,
  hasEventsStream: true,
  hasLiveStream: false,
  approvals: [],
  ...overrides,
});

describe("autoswarm session & tree projection model", () => {
  it("separates desk assistants, aliases host controllers to managed workers, and extracts clean task titles", () => {
    const agents: RawAutoswarmAgent[] = [
      {
        agentId: "main_00000000",
        callId: null,
        ownerId: null,
        name: "desk-controller",
        deskController: true,
        parent: null,
      },
      {
        agentId: "call_aaaaaaaa",
        callId: "call_aaaaaaaa",
        ownerId: "main_00000000",
        name: "desk-assistant.codex",
        deskController: false,
        parent: null,
      },
      {
        agentId: "call_11111111",
        callId: "call_11111111",
        ownerId: "main_00000000",
        name: "worker-alpha",
        deskController: false,
        parent: null,
      },
      // Host controller whose parent binding matches worker-alpha's native session -> aliases to call_11111111!
      {
        agentId: "main_22222222",
        callId: null,
        ownerId: null,
        name: null,
        deskController: false,
        parent: { host: "oh-my-pi", sessionId: "native-sess-1" },
      },
      {
        agentId: "call_33333333",
        callId: "call_33333333",
        ownerId: "main_22222222",
        name: "sub-worker",
        deskController: false,
        parent: null,
      },
    ];

    const calls: RawAutoswarmCall[] = [
      makeCall({
        callId: "call_aaaaaaaa",
        provider: "codex",
        prompt: "Desk helper",
        createdAt: "2026-12-01T09:00:00Z",
      }),
      makeCall({
        callId: "call_11111111",
        provider: "omp",
        state: "running",
        finishedAt: null,
        nativeSessionId: "native-sess-1",
        prompt:
          "Context preamble\n## 我的请求：\nFiles mentioned: a.ts\n<meta>\n# Build AutoSwarm Observer Panel carefully with extra words past sixty characters limit",
        createdAt: "2026-12-01T10:00:00Z",
      }),
      makeCall({
        callId: "call_33333333",
        provider: "agy",
        state: "running",
        finishedAt: null,
        prompt: "Audit child work",
        createdAt: "2026-12-01T10:02:00Z",
        approvals: [
          {
            requestId: "approval_0001",
            callId: "call_33333333",
            agentId: "call_33333333",
            kind: "approval_required",
            provider: "agy",
            nativeRequestId: 7,
            nativeTurn: 1,
            workspace: "/repo/app",
            scopes: ["once"],
            delegateToParent: true,
            userRequired: false,
            pending: true,
            createdAt: "2026-12-01T10:03:00Z",
            summary: "Run tests",
          },
        ],
      }),
    ];

    const messages: RawAutoswarmMessage[] = [
      {
        messageId: "msg_0001",
        agentId: "call_33333333",
        kind: "agent_message",
        from: "worker-alpha",
        to: "sub-worker",
        content: "Please audit",
        contentTruncated: false,
        interrupt: false,
        replyTo: null,
        createdAt: "2026-12-01T10:02:30Z",
        deliveryState: "queued",
      },
    ];

    const snapshot = projectAutoswarmSnapshot({
      enabled: true,
      homePath: "/tmp/autoswarm",
      exists: true,
      revision: 1,
      scannedAt: "2026-12-01T10:05:00Z",
      truncated: false,
      agents,
      calls,
      messages,
      warnings: [],
    });

    // Desk assistant is separated out of sessions into assistants[].
    expect(snapshot.assistants.map((a) => a.id)).toEqual(["call_aaaaaaaa"]);
    // Aliased host controller main_22222222 attaches call_33333333 directly under call_11111111 (no duplicate root!).
    expect(snapshot.sessions).toHaveLength(1);
    const session = snapshot.sessions[0]!;
    expect(session.root.id).toBe("call_11111111");
    expect(session.root.name).toBe("Build AutoSwarm Observer Panel carefully with extra words pa");
    expect(session.root.name.length).toBe(60);
    expect(session.root.children.map((c) => c.id)).toEqual(["call_33333333"]);
    // Parent call_11111111 is running & delegateToParent=true -> approval is delegated (NOT waiting/needsUser).
    expect(session.root.children[0]?.state).toBe("delegated");
    expect(session.counts.delegated).toBe(1);
    expect(session.counts.waiting).toBe(0);
    expect(snapshot.counts.needsYou).toBe(0);
    expect(snapshot.counts.running).toBe(1);
    expect(session.messages.map((m) => m.messageId)).toEqual(["msg_0001"]);
  });

  it("promotes waiting/needsUser when parent is not running, guards cycles, and excludes interrupted from done", () => {
    const agents: RawAutoswarmAgent[] = [
      // Cyclic pair: call_a -> call_b -> call_a
      {
        agentId: "call_aaaa0001",
        callId: "call_aaaa0001",
        ownerId: "call_bbbb0002",
        name: "cycle-a",
        deskController: false,
        parent: null,
      },
      {
        agentId: "call_bbbb0002",
        callId: "call_bbbb0002",
        ownerId: "call_aaaa0001",
        name: "cycle-b",
        deskController: false,
        parent: null,
      },
      // Interrupted standalone session
      {
        agentId: "call_cccc0003",
        callId: "call_cccc0003",
        ownerId: null,
        name: "crashed-worker",
        deskController: false,
        parent: null,
      },
    ];

    const calls: RawAutoswarmCall[] = [
      makeCall({
        callId: "call_aaaa0001",
        state: "completed",
        createdAt: "2026-12-01T10:00:00Z",
      }),
      makeCall({
        callId: "call_bbbb0002",
        state: "running",
        finishedAt: null,
        createdAt: "2026-12-01T10:01:00Z",
        approvals: [
          {
            requestId: "approval_0002",
            callId: "call_bbbb0002",
            agentId: "call_bbbb0002",
            kind: "interaction_required",
            provider: "codex",
            nativeRequestId: "req-str-1",
            nativeTurn: 3,
            workspace: "/repo/app",
            scopes: ["once"],
            delegateToParent: true,
            userRequired: true,
            pending: true,
            createdAt: "2026-12-01T10:02:00Z",
            summary: "Confirm migration",
          },
        ],
      }),
      makeCall({
        callId: "call_cccc0003",
        state: "interrupted",
        finishedAt: null,
        createdAt: "2026-12-01T09:50:00Z",
      }),
    ];

    const snapshot = projectAutoswarmSnapshot({
      enabled: true,
      homePath: "/tmp/autoswarm",
      exists: true,
      revision: 2,
      scannedAt: "2026-12-01T10:05:00Z",
      truncated: false,
      agents,
      calls,
      messages: [],
      warnings: [],
    });

    const cycleSession = snapshot.sessions.find((s) => s.sessionId.startsWith("unresolved:"));
    expect(cycleSession).toBeDefined();
    expect(cycleSession?.root.missingOwner).toBe(true);
    expect(cycleSession?.counts.waiting).toBe(1);
    expect(cycleSession?.pendingApprovals[0]?.needsUser).toBe(true);
    expect(snapshot.counts.needsYou).toBe(1);

    const interruptedSession = snapshot.sessions.find((s) => s.sessionId === "call_cccc0003");
    expect(interruptedSession).toBeDefined();
    expect(interruptedSession?.counts.interrupted).toBe(1);
    // Interrupted sessions MUST NOT be marked done.
    expect(interruptedSession?.done).toBe(false);
  });
});
