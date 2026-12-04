import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  OmpAskBtwInput,
  OmpAskBtwResult,
  OmpBtwRecord,
  OmpCancelBtwInput,
  OmpCancelSubagentInput,
  OmpGetBtwHistoryResult,
  OmpGetCapabilitiesInput,
  OmpGetCapabilitiesResult,
  OmpGetGoalResult,
  OmpGetSubagentMessagesInput,
  OmpGetSubagentMessagesResult,
  OmpSetGoalInput,
  OmpSetTodosInput,
  OmpSetTodosResult,
  OmpSteerSubagentInput,
  unavailableOmpBtwHistory,
  unavailableOmpCapabilities,
  unavailableOmpGoal,
  unavailableOmpSubagentMessages,
} from "./ompLiveControls.ts";
import { CLIENT_GUARDED_RPC_SCOPES } from "./clientRpcPermissions.ts";
import { WS_METHODS, WsRpcGroup } from "./rpc.ts";

const decodeGetCapabilitiesResult = Schema.decodeUnknownSync(OmpGetCapabilitiesResult);
const decodeSubagentMessagesResult = Schema.decodeUnknownSync(OmpGetSubagentMessagesResult);
const decodeGetGoalResult = Schema.decodeUnknownSync(OmpGetGoalResult);
const decodeBtwHistoryResult = Schema.decodeUnknownSync(OmpGetBtwHistoryResult);
const decodeSetTodosResult = Schema.decodeUnknownSync(OmpSetTodosResult);
const decodeAskBtwResult = Schema.decodeUnknownSync(OmpAskBtwResult);
const decodeBtwRecord = Schema.decodeUnknownSync(OmpBtwRecord);
const decodeGetCapabilitiesInput = Schema.decodeUnknownSync(OmpGetCapabilitiesInput);
const decodeSubagentMessagesInput = Schema.decodeUnknownSync(OmpGetSubagentMessagesInput);
const decodeSteerInput = Schema.decodeUnknownSync(OmpSteerSubagentInput);
const decodeCancelSubagentInput = Schema.decodeUnknownSync(OmpCancelSubagentInput);
const decodeSetTodosInput = Schema.decodeUnknownSync(OmpSetTodosInput);
const decodeSetGoalInput = Schema.decodeUnknownSync(OmpSetGoalInput);
const decodeAskBtwInput = Schema.decodeUnknownSync(OmpAskBtwInput);
const decodeCancelBtwInput = Schema.decodeUnknownSync(OmpCancelBtwInput);
const encodeSubagentMessagesResult = Schema.encodeSync(OmpGetSubagentMessagesResult);
const encodeSetTodosResult = Schema.encodeSync(OmpSetTodosResult);

const THREAD_ID = "thread-omp-live";

const READ_METHODS = [
  WS_METHODS.ompGetCapabilities,
  WS_METHODS.ompGetSubagentMessages,
  WS_METHODS.ompGetGoal,
  WS_METHODS.ompGetBtwHistory,
] as const;

const OPERATE_METHODS = [
  WS_METHODS.ompSteerSubagent,
  WS_METHODS.ompCancelSubagent,
  WS_METHODS.ompSetTodos,
  WS_METHODS.ompSetGoal,
  WS_METHODS.ompAskBtw,
  WS_METHODS.ompCancelBtw,
] as const;

describe("omp live control contracts", () => {
  it("registers all ten RPCs under their omp.* method names", () => {
    expect([...READ_METHODS, ...OPERATE_METHODS]).toEqual([
      "omp.getCapabilities",
      "omp.getSubagentMessages",
      "omp.getGoal",
      "omp.getBtwHistory",
      "omp.steerSubagent",
      "omp.cancelSubagent",
      "omp.setTodos",
      "omp.setGoal",
      "omp.askBtw",
      "omp.cancelBtw",
    ]);
    for (const method of [...READ_METHODS, ...OPERATE_METHODS]) {
      expect(WsRpcGroup.requests.has(method)).toBe(true);
    }
  });

  it("guards only the operate RPCs on the client", () => {
    for (const method of READ_METHODS) {
      expect(Object.hasOwn(CLIENT_GUARDED_RPC_SCOPES, method)).toBe(false);
    }
    for (const method of OPERATE_METHODS) {
      expect(Object.hasOwn(CLIENT_GUARDED_RPC_SCOPES, method)).toBe(true);
    }
  });

  it("round-trips a bounded subagent transcript page", () => {
    const result = {
      available: true,
      sessionFile: "/home/dev/.omp/agent/sessions/sub-1.jsonl",
      fromByte: 0,
      nextByte: 412,
      reset: false,
      messages: [
        { role: "user", text: "Investigate the flaky test.", timestamp: 1_793_000_000_000 },
        {
          role: "assistant",
          text: "Running the suite.",
          thinking: "The suite is slow, so narrow it first.",
          timestamp: 1_793_000_001_000,
        },
        { role: "toolResult", text: "exit 0", toolName: "bash", isError: false },
        { role: "system", text: "Subagent started." },
      ],
    };
    expect(encodeSubagentMessagesResult(decodeSubagentMessagesResult(result))).toEqual(result);
  });

  it("round-trips todo phases and a /btw record", () => {
    const todos = {
      ok: true,
      todoPhases: [
        {
          name: "Wave 2B",
          tasks: [
            { content: "Add contracts", status: "completed", details: "Ten RPCs." },
            { content: "Wire the server", status: "in_progress", notes: ["read", "operate"] },
          ],
        },
      ],
    };
    expect(encodeSetTodosResult(decodeSetTodosResult(todos))).toEqual(todos);

    const record = {
      question: "Why is the build slow?",
      answer: "The typecheck step runs twice.",
      status: "complete",
      createdAt: 1_793_000_000_000,
      updatedAt: 1_793_000_005_000,
      id: "btw-1",
      leafId: "a6368bab",
      followUps: [
        {
          question: "Which step?",
          answer: "effect-tsgo.",
          status: "error",
          createdAt: 1_793_000_006_000,
          updatedAt: 1_793_000_007_000,
          error: "model unavailable",
        },
      ],
    };
    expect(decodeBtwRecord(record)).toEqual(record);
    expect(decodeAskBtwResult({ ok: true, record })).toEqual({ ok: true, record });
    expect(decodeBtwHistoryResult({ available: true, records: [record] })).toEqual({
      available: true,
      records: [record],
    });
  });

  it("rejects blank strings and out-of-range numbers on every input", () => {
    expect(decodeGetCapabilitiesInput({ threadId: THREAD_ID })).toEqual({ threadId: THREAD_ID });
    expect(
      decodeSubagentMessagesInput({ threadId: THREAD_ID, subagentId: "  sub-1  ", fromByte: 0 }),
    ).toEqual({ threadId: THREAD_ID, subagentId: "sub-1", fromByte: 0 });

    expect(() =>
      decodeSteerInput({ threadId: THREAD_ID, subagentId: "  ", message: "go" }),
    ).toThrow();
    expect(() =>
      decodeSteerInput({ threadId: THREAD_ID, subagentId: "sub-1", message: "   " }),
    ).toThrow();
    expect(() => decodeCancelSubagentInput({ threadId: THREAD_ID, subagentId: "" })).toThrow();
    expect(() => decodeAskBtwInput({ threadId: THREAD_ID, question: " " })).toThrow();
    expect(() =>
      decodeAskBtwInput({ threadId: THREAD_ID, question: "why", recordId: "  " }),
    ).toThrow();
    expect(() => decodeCancelBtwInput({ threadId: THREAD_ID, recordId: "" })).toThrow();
    expect(() =>
      decodeSetGoalInput({ threadId: THREAD_ID, op: "create", objective: "   " }),
    ).toThrow();
    expect(() =>
      decodeSetGoalInput({ threadId: THREAD_ID, op: "create", objective: "ship", tokenBudget: 0 }),
    ).toThrow();
    expect(() => decodeSetGoalInput({ threadId: THREAD_ID, op: "get" })).toThrow();
    expect(() => decodeSubagentMessagesInput({ threadId: THREAD_ID, fromByte: -1 })).toThrow();
    expect(() =>
      decodeSetTodosInput({
        threadId: THREAD_ID,
        phases: [{ name: "p", tasks: [{ content: "t", status: "done" }] }],
      }),
    ).toThrow();
  });

  it("builds valid unavailable fallbacks for an inactive thread or an older server", () => {
    expect(decodeGetCapabilitiesResult(unavailableOmpCapabilities())).toEqual({
      available: false,
      capabilities: {
        subagentMessages: false,
        steerSubagent: false,
        cancelSubagent: false,
        setTodos: false,
        goal: false,
        btw: false,
      },
    });
    expect(decodeSubagentMessagesResult(unavailableOmpSubagentMessages())).toEqual({
      available: false,
      fromByte: 0,
      nextByte: 0,
      reset: false,
      messages: [],
    });
    expect(decodeGetGoalResult(unavailableOmpGoal())).toEqual({
      available: false,
      goal: null,
      state: null,
    });
    expect(decodeBtwHistoryResult(unavailableOmpBtwHistory())).toEqual({
      available: false,
      records: [],
    });
  });
});
