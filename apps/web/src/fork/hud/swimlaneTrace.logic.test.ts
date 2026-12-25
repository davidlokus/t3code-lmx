import {
  MessageId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadProjectionFixture } from "../../test-fixtures";
import {
  clusterSwimlaneLaneBlocks,
  deriveSwimlaneTrace,
  type SwimlaneRawBlock,
} from "./swimlaneTrace.logic";

const THREAD_ID = ThreadId.make("thread-trace-1");
const PROVIDER_ID = ProviderInstanceId.make("claudeAgent");
const DRIVER = ProviderDriverKind.make("claudeAgent");
const PT_ID = ProviderThreadId.make("pt-trace-1");

function utc(iso: string) {
  return DateTime.makeUnsafe(iso);
}

describe("deriveSwimlaneTrace", () => {
  it("derives main lane waiting intervals while parallel subagents run, plus fork/join connectors", () => {
    const base = makeThreadProjectionFixture();
    const t0 = utc("2026-12-07T10:00:00.000Z");
    const t2 = utc("2026-12-07T10:00:02.000Z");
    const t10 = utc("2026-12-07T10:00:10.000Z");
    const t12 = utc("2026-12-07T10:00:12.000Z");
    const t15 = utc("2026-12-07T10:00:15.000Z");
    const turn1 = ProviderTurnId.make("turn-1");
    const run1 = RunId.make("run-1");

    const trace = deriveSwimlaneTrace({
      nowMs: DateTime.toEpochMillis(t15),
      projection: {
        ...base,
        providerTurns: [
          {
            id: turn1,
            providerThreadId: PT_ID,
            nodeId: NodeId.make("root-1"),
            runAttemptId: null,
            nativeTurnRef: null,
            ordinal: 1,
            status: "completed",
            startedAt: t0,
            completedAt: t15,
            model: "claude-opus-4-6",
          },
        ],
        subagents: [
          {
            id: NodeId.make("sub-sentry"),
            threadId: THREAD_ID,
            runId: run1,
            parentNodeId: NodeId.make("root-1"),
            origin: "provider_native",
            createdBy: "agent",
            driver: DRIVER,
            providerInstanceId: PROVIDER_ID,
            providerThreadId: PT_ID,
            childThreadId: null,
            nativeTaskRef: null,
            prompt: "Search Sentry latency spikes",
            title: "Sentry Scout",
            model: "claude-sonnet-4-6",
            status: "completed",
            result: "Found timeout",
            usage: { totalTokens: 1_240, costUsd: 0.004, durationMs: 8_000 },
            startedAt: t2,
            completedAt: t10,
            updatedAt: t10,
          },
          {
            id: NodeId.make("sub-db"),
            threadId: THREAD_ID,
            runId: run1,
            parentNodeId: NodeId.make("root-1"),
            origin: "provider_native",
            createdBy: "agent",
            driver: DRIVER,
            providerInstanceId: PROVIDER_ID,
            providerThreadId: PT_ID,
            childThreadId: null,
            nativeTaskRef: null,
            prompt: "Query PostgreSQL p95 latency",
            title: "DB Query",
            model: "claude-sonnet-4-6",
            status: "failed",
            result: null,
            startedAt: t2,
            completedAt: t12,
            updatedAt: t12,
          },
        ],
        turnItems: [
          {
            id: TurnItemId.make("reason-1"),
            threadId: THREAD_ID,
            runId: run1,
            nodeId: null,
            providerThreadId: PT_ID,
            providerTurnId: turn1,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: null,
            startedAt: t0,
            completedAt: t2,
            type: "reasoning",
            streaming: false,
          },
          {
            id: TurnItemId.make("reply-1"),
            threadId: THREAD_ID,
            runId: run1,
            nodeId: null,
            providerThreadId: PT_ID,
            providerTurnId: turn1,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 2,
            status: "completed",
            title: null,
            startedAt: t12,
            completedAt: t15,
            type: "assistant_message",
            messageId: MessageId.make("msg-reply-1"),
            streaming: false,
          },
        ],
      },
    });

    expect(trace.hasTimedData).toBe(true);
    expect(trace.lanes).toHaveLength(3);
    expect(trace.lanes[0]?.blocks.map((block) => block.kind)).toEqual([
      "thinking",
      "waiting",
      "response",
    ]);
    expect(trace.lanes[1]?.blocks[0]).toMatchObject({
      kind: "subagent",
      tokens: 1_240,
      costUsd: 0.004,
      target: { kind: "subagent", id: "sub-sentry" },
    });
    expect(trace.lanes[2]?.blocks[0]?.kind).toBe("failed");
    expect(trace.connectors.map((c) => `${c.kind}:${c.fromLaneIndex}->${c.toLaneIndex}`)).toEqual([
      "fork:0->1",
      "join:1->0",
      "fork:0->2",
      "join:2->0",
    ]);
    expect(trace.totalDurationMs).toBe(15_000);
  });

  it("compresses long idle gaps across turns so short tool calls remain wide and readable", () => {
    const base = makeThreadProjectionFixture();
    const t0 = utc("2026-12-07T10:00:00.000Z");
    const t2 = utc("2026-12-07T10:00:02.000Z");
    const t120 = utc("2026-12-07T10:02:00.000Z");
    const t122 = utc("2026-12-07T10:02:02.000Z");
    const turn1 = ProviderTurnId.make("turn-1");
    const turn2 = ProviderTurnId.make("turn-2");

    const trace = deriveSwimlaneTrace({
      nowMs: DateTime.toEpochMillis(t122),
      selectedTurnId: "all",
      projection: {
        ...base,
        providerTurns: [
          {
            id: turn1,
            providerThreadId: PT_ID,
            nodeId: NodeId.make("r1"),
            runAttemptId: null,
            nativeTurnRef: null,
            ordinal: 1,
            status: "completed",
            startedAt: t0,
            completedAt: t2,
            model: "gpt-5.4",
          },
          {
            id: turn2,
            providerThreadId: PT_ID,
            nodeId: NodeId.make("r2"),
            runAttemptId: null,
            nativeTurnRef: null,
            ordinal: 2,
            status: "completed",
            startedAt: t120,
            completedAt: t122,
            model: "gpt-5.4",
          },
        ],
        turnItems: [
          {
            id: TurnItemId.make("cmd-1"),
            threadId: THREAD_ID,
            runId: RunId.make("run-1"),
            nodeId: null,
            providerThreadId: PT_ID,
            providerTurnId: turn1,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: null,
            startedAt: t0,
            completedAt: t2,
            updatedAt: t2,
            type: "command_execution",
            input: "git status",
            exitCode: 0,
          },
          {
            id: TurnItemId.make("cmd-2"),
            threadId: THREAD_ID,
            runId: RunId.make("run-2"),
            nodeId: null,
            providerThreadId: PT_ID,
            providerTurnId: turn2,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 2,
            status: "completed",
            title: null,
            startedAt: t120,
            completedAt: t122,
            updatedAt: t122,
            type: "command_execution",
            input: "vp lint",
            exitCode: 1,
          },
        ],
      },
    });

    expect(trace.turnChoices.map((choice) => choice.id)).toEqual(["latest", "all", turn1, turn2]);
    expect(trace.gaps).toHaveLength(1);
    expect(trace.gaps[0]?.durationMs).toBe(118_000);
    const blocks = trace.lanes[0]!.blocks;
    // Without compression each 2s block out of 122s would be ~1.6%; with compression each is >40%.
    expect(blocks[0]!.widthPercent).toBeGreaterThan(40);
    expect(blocks[1]!.widthPercent).toBeGreaterThan(40);
    expect(blocks[1]!.kind).toBe("failed");
  });

  it("returns empty hasTimedData when projection is null or untimed", () => {
    expect(deriveSwimlaneTrace({ projection: null, nowMs: 0 }).hasTimedData).toBe(false);
    expect(
      deriveSwimlaneTrace({ projection: makeThreadProjectionFixture(), nowMs: 0 }).hasTimedData,
    ).toBe(false);
  });

  it("preserves subagent target, usage metrics, and agent-level failure when child turnItems exist", () => {
    const base = makeThreadProjectionFixture();
    const t0 = utc("2026-12-07T10:00:00.000Z");
    const t3 = utc("2026-12-07T10:00:03.000Z");
    const t5 = utc("2026-12-07T10:00:05.000Z");
    const turn1 = ProviderTurnId.make("turn-1");
    const run1 = RunId.make("run-1");
    const subId = NodeId.make("sub-native-children");

    const trace = deriveSwimlaneTrace({
      nowMs: DateTime.toEpochMillis(t5),
      projection: {
        ...base,
        providerTurns: [
          {
            id: turn1,
            providerThreadId: PT_ID,
            nodeId: NodeId.make("root-1"),
            runAttemptId: null,
            nativeTurnRef: null,
            ordinal: 1,
            status: "completed",
            startedAt: t0,
            completedAt: t5,
            model: "claude-opus-4-6",
          },
        ],
        subagents: [
          {
            id: subId,
            threadId: THREAD_ID,
            runId: run1,
            parentNodeId: NodeId.make("root-1"),
            origin: "provider_native",
            createdBy: "agent",
            driver: DRIVER,
            providerInstanceId: PROVIDER_ID,
            providerThreadId: PT_ID,
            childThreadId: null,
            nativeTaskRef: null,
            prompt: "Inspect logs",
            title: "Log Scout",
            model: "claude-sonnet-4-6",
            status: "failed",
            result: null,
            usage: { totalTokens: 4_500, costUsd: 0.02, durationMs: 5_000 },
            startedAt: t0,
            completedAt: t5,
            updatedAt: t5,
          },
        ],
        turnItems: [
          {
            id: TurnItemId.make("child-cmd-ok"),
            threadId: THREAD_ID,
            runId: run1,
            nodeId: subId,
            providerThreadId: PT_ID,
            providerTurnId: turn1,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: null,
            startedAt: t0,
            completedAt: t3,
            updatedAt: t3,
            type: "command_execution",
            input: "cat app.log",
            exitCode: 0,
          },
        ],
      },
    });

    const subLane = trace.lanes.find((lane) => lane.subagentId === subId)!;
    expect(subLane.blocks.map((block) => block.kind)).toEqual(["tool", "failed"]);
    expect(subLane.blocks.every((block) => block.target.kind === "subagent")).toBe(true);
    expect(subLane.blocks[0]?.tokens).toBe(4_500);
    expect(subLane.blocks[1]?.costUsd).toBe(0.02);
  });

  it("renders settled idle resumable subagents with subagent accent instead of waiting hatch", () => {
    const turn1 = ProviderTurnId.make("turn-idle-sub");
    const run1 = RunId.make("run-idle-sub");
    const subId = NodeId.make("sub-idle-1");
    const t0 = utc("2026-12-07T10:00:00.000Z");
    const t20 = utc("2026-12-07T10:00:20.000Z");
    const base = makeThreadProjectionFixture();

    const trace = deriveSwimlaneTrace({
      nowMs: DateTime.toEpochMillis(t20),
      selectedTurnId: "latest",
      projection: {
        ...base,
        providerTurns: [
          {
            id: turn1,
            providerThreadId: PT_ID,
            nodeId: NodeId.make("root-idle-1"),
            runAttemptId: null,
            nativeTurnRef: null,
            ordinal: 1,
            status: "completed",
            startedAt: t0,
            completedAt: t20,
            model: "gemini-4-neon",
          },
        ],
        subagents: [
          {
            id: subId,
            threadId: THREAD_ID,
            runId: run1,
            parentNodeId: NodeId.make("root-idle-1"),
            origin: "provider_native",
            createdBy: "agent",
            driver: DRIVER,
            providerInstanceId: PROVIDER_ID,
            providerThreadId: PT_ID,
            childThreadId: null,
            nativeTaskRef: null,
            prompt: "Research Douyin trends",
            title: "Douyin Researcher",
            model: "gemini-4-neon",
            status: "idle",
            result: "Done",
            usage: { totalTokens: 8_000, costUsd: 0.04, durationMs: 20_000 },
            startedAt: t0,
            completedAt: t20,
            updatedAt: t20,
          },
        ],
        turnItems: [],
      },
    });

    const subLane = trace.lanes.find((lane) => lane.subagentId === subId)!;
    expect(subLane.blocks).toHaveLength(1);
    expect(subLane.blocks[0]?.kind).toBe("subagent");
  });

  it("clusters dense same-kind tool bursts without overlapping and preserves failed blocks", () => {
    const denseBlocks: Array<SwimlaneRawBlock> = Array.from({ length: 60 }, (_, index) => ({
      id: `tool-${index}`,
      laneId: "main",
      kind: index === 30 ? "failed" : "tool",
      toolKey: index === 30 ? "command_execution" : index % 2 === 0 ? "read" : "grep",
      label: index === 30 ? "Failed" : "Tool",
      fullTitle: index === 30 ? "Shell" : "Read",
      summary: null,
      startMs: index * 1000,
      endMs: index * 1000 + 800,
      leftPercent: (index / 60) * 96,
      widthPercent: 1.5,
      durationMs: 800,
      tokens: 100,
      costUsd: 0.001,
      isActive: false,
      target: { kind: "timeline_row", id: `tool-${index}` },
    }));

    const clustered = clusterSwimlaneLaneBlocks(denseBlocks, { minSlotPercent: 4.4 });
    expect(clustered.length).toBeLessThan(denseBlocks.length);
    const failedBlocks = clustered.filter((block) => block.kind === "failed");
    expect(failedBlocks).toHaveLength(1);
    expect(failedBlocks[0]?.id).toBe("tool-30");

    for (let index = 0; index < clustered.length - 1; index += 1) {
      const current = clustered[index]!;
      const next = clustered[index + 1]!;
      expect(current.leftPercent + current.widthPercent).toBeLessThanOrEqual(
        next.leftPercent + 0.01,
      );
    }
  });
});
