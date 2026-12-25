// Drives the live control adapters against the wire shapes omp 19.4.3 documents for its RPC mode.
import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OmpTodoPhase } from "@t3tools/contracts/ompLiveControls";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";

import {
  PiRpcError,
  PiRpcTimeoutError,
  type PiRpcConnection,
  type PiRpcRecord,
} from "@t3tools/provider-pi/server/rpc";

import {
  askOmpBtw,
  cancelOmpBtw,
  cancelOmpSubagent,
  getOmpBtwHistory,
  getOmpGoal,
  getOmpLiveCapabilities,
  getOmpSubagentMessages,
  normalizeOmpSubagentId,
  registerLiveOmpConnection,
  setOmpGoal,
  setOmpTodos,
  steerOmpSubagent,
} from "./liveControls.ts";

const THREAD_ID = ThreadId.make("thread-omp-live");
const OTHER_THREAD_ID = ThreadId.make("thread-omp-other");

interface FakeConnection {
  readonly connection: PiRpcConnection;
  readonly requests: ReadonlyArray<PiRpcRecord>;
}

const makeFakeConnection = (
  respond: (record: PiRpcRecord) => Effect.Effect<unknown, PiRpcError | PiRpcTimeoutError>,
) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<PiRpcRecord, PiRpcError>();
    const requests: Array<PiRpcRecord> = [];
    return {
      requests,
      connection: {
        send: () => Effect.void,
        request: (record: PiRpcRecord) => {
          requests.push(record);
          return respond(record);
        },
        events,
        exited: Effect.never,
        terminate: Effect.void,
      } satisfies PiRpcConnection,
    } satisfies FakeConnection;
  });

const withLive = <A, E>(connection: PiRpcConnection, use: Effect.Effect<A, E>) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* registerLiveOmpConnection(THREAD_ID, connection);
      return yield* use;
    }),
  );

const lastRequest = (fake: FakeConnection, type: string) =>
  fake.requests.findLast((record) => record["type"] === type);

describe("normalizeOmpSubagentId", () => {
  it("reduces a T3 subagent reference to the id omp commands take", () => {
    assert.equal(normalizeOmpSubagentId("call-1:subagent:task-9"), "task-9");
    assert.equal(normalizeOmpSubagentId("  call-1:subagent:task-9  "), "task-9");
    assert.equal(normalizeOmpSubagentId("outer:subagent:inner:subagent:leaf"), "leaf");
    // A bare omp id is already what the commands expect.
    assert.equal(normalizeOmpSubagentId("  task-9 "), "task-9");
    assert.equal(normalizeOmpSubagentId("call-1:subagent:"), "");
  });
});

describe("the live omp connection registry", () => {
  it.effect("reports no capabilities for a thread that never connected", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* getOmpLiveCapabilities({ threadId: OTHER_THREAD_ID }), {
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
    }),
  );

  it.effect("registers a connection for its scope and unregisters it on close", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeConnection(() => Effect.void);
      const scope = yield* Scope.make();
      yield* registerLiveOmpConnection(THREAD_ID, fake.connection).pipe(
        Effect.provideService(Scope.Scope, scope),
      );
      assert.isTrue((yield* getOmpLiveCapabilities({ threadId: THREAD_ID })).available);
      yield* Scope.close(scope, Exit.void);
      assert.isFalse((yield* getOmpLiveCapabilities({ threadId: THREAD_ID })).available);
    }),
  );

  it.effect("keeps a newer connection when an older session scope closes late", () =>
    Effect.gen(function* () {
      const older = yield* makeFakeConnection(() => Effect.void);
      const newer = yield* makeFakeConnection(() => Effect.void);
      const olderScope = yield* Scope.make();
      const newerScope = yield* Scope.make();
      yield* registerLiveOmpConnection(THREAD_ID, older.connection).pipe(
        Effect.provideService(Scope.Scope, olderScope),
      );
      yield* registerLiveOmpConnection(THREAD_ID, newer.connection).pipe(
        Effect.provideService(Scope.Scope, newerScope),
      );
      // The replaced session tears down after its replacement is already live.
      yield* Scope.close(olderScope, Exit.void);
      assert.isTrue((yield* getOmpLiveCapabilities({ threadId: THREAD_ID })).available);

      const steered = yield* withLive(
        newer.connection,
        steerOmpSubagent({ threadId: THREAD_ID, subagentId: "sub-1", message: "go" }),
      );
      assert.deepEqual(steered, { ok: true });
      assert.equal(older.requests.length, 0);
      assert.equal(newer.requests.length, 1);

      yield* Scope.close(newerScope, Exit.void);
      assert.isFalse((yield* getOmpLiveCapabilities({ threadId: THREAD_ID })).available);
    }),
  );
});

describe("omp live control reads", () => {
  it.effect("degrades every read to unavailable without a live session", () =>
    Effect.gen(function* () {
      assert.deepEqual(
        yield* getOmpSubagentMessages({ threadId: THREAD_ID, subagentId: "sub-1" }),
        { available: false, fromByte: 0, nextByte: 0, reset: false, messages: [] },
      );
      assert.deepEqual(yield* getOmpGoal({ threadId: THREAD_ID }), {
        available: false,
        goal: null,
        state: null,
      });
      assert.deepEqual(yield* getOmpBtwHistory({ threadId: THREAD_ID }), {
        available: false,
        records: [],
      });
    }),
  );

  it.effect("normalizes a subagent transcript page and strips the reference prefix", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeConnection(() =>
        Effect.succeed({
          sessionFile: "/home/dev/.omp/agent/sessions/sub-1.jsonl",
          fromByte: 128,
          nextByte: 2048,
          reset: false,
          entries: [],
          messages: [
            { role: "user", content: "Investigate the flaky test.", timestamp: 1_793_000_000_000 },
            {
              role: "assistant",
              content: [
                { type: "thinking", thinking: "Narrow it to one suite first." },
                { type: "text", text: "Running the suite." },
                { type: "toolCall", id: "call-1", name: "bash", arguments: { command: "vp test" } },
              ],
            },
            {
              role: "toolResult",
              toolCallId: "call-1",
              toolName: "bash",
              content: [{ type: "text", text: "exit 0" }],
              isError: false,
              timestamp: 1_793_000_002_000,
            },
            { role: "toolResult", toolName: "read", content: "missing", isError: true },
            { role: "developer", content: "Prefer the smallest fix." },
            { role: "hook", content: [{ type: "text", text: "pre-commit ran" }] },
            { content: "no role at all" },
          ],
        }),
      );
      const page = yield* withLive(
        fake.connection,
        getOmpSubagentMessages({
          threadId: THREAD_ID,
          subagentId: "call-7:subagent:sub-1",
          fromByte: 128,
        }),
      );

      assert.deepEqual(lastRequest(fake, "get_subagent_messages"), {
        type: "get_subagent_messages",
        subagentId: "sub-1",
        fromByte: 128,
      });
      assert.deepEqual(page, {
        available: true,
        sessionFile: "/home/dev/.omp/agent/sessions/sub-1.jsonl",
        fromByte: 128,
        nextByte: 2048,
        reset: false,
        messages: [
          { role: "user", text: "Investigate the flaky test.", timestamp: 1_793_000_000_000 },
          {
            role: "assistant",
            text: "Running the suite.",
            thinking: "Narrow it to one suite first.",
            toolName: "bash",
          },
          { role: "toolResult", text: "exit 0", toolName: "bash", timestamp: 1_793_000_002_000 },
          { role: "toolResult", text: "missing", toolName: "read", isError: true },
          // A role the contract cannot name is context, not conversation.
          { role: "system", text: "Prefer the smallest fix." },
          { role: "system", text: "pre-commit ran" },
        ],
      });
    }),
  );

  it.effect("keeps the newest 200 messages and caps a single block text", () =>
    Effect.gen(function* () {
      const long = "x".repeat(20_000);
      const fake = yield* makeFakeConnection(() =>
        Effect.succeed({
          sessionFile: "/sessions/sub-1.jsonl",
          fromByte: 0,
          nextByte: 999_999,
          reset: true,
          messages: [
            ...Array.from({ length: 250 }, (_, index) => ({
              role: "assistant",
              content: "message-" + index,
            })),
            { role: "assistant", content: [{ type: "text", text: long }] },
          ],
        }),
      );
      const page = yield* withLive(
        fake.connection,
        getOmpSubagentMessages({ threadId: THREAD_ID, sessionFile: "/sessions/sub-1.jsonl" }),
      );

      assert.isTrue(page.reset);
      assert.equal(page.messages.length, 200);
      assert.equal(page.messages[0]?.text, "message-51");
      assert.equal(page.messages.at(-1)?.text.length, 16_384);
    }),
  );

  it.effect("reads the goal and the /btw history omp reports", () =>
    Effect.gen(function* () {
      const goal = {
        id: "goal-1",
        objective: "Ship Wave 2B",
        status: "active" as const,
        tokenBudget: 500_000,
        tokensUsed: 12_400,
        timeUsedSeconds: 91.5,
        createdAt: 1_793_000_000_000,
        updatedAt: 1_793_000_010_000,
      };
      const fake = yield* makeFakeConnection((record) =>
        Effect.succeed(
          record["type"] === "goal"
            ? { goal, state: { enabled: true, mode: "active", goal } }
            : {
                records: [
                  {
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
                  },
                ],
              },
        ),
      );

      assert.deepEqual(yield* withLive(fake.connection, getOmpGoal({ threadId: THREAD_ID })), {
        available: true,
        goal,
        state: { enabled: true, mode: "active", goal },
      });
      assert.deepEqual(lastRequest(fake, "goal"), { type: "goal", op: "get" });

      assert.deepEqual(
        yield* withLive(fake.connection, getOmpBtwHistory({ threadId: THREAD_ID })),
        {
          available: true,
          records: [
            {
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
            },
          ],
        },
      );
    }),
  );

  it.effect("treats a rejected command and a timeout as unavailable, never as a failure", () =>
    Effect.gen(function* () {
      const rejecting = yield* makeFakeConnection(() =>
        Effect.fail(new PiRpcError({ operation: "get_btw_history", detail: "Unknown command" })),
      );
      assert.deepEqual(
        yield* withLive(rejecting.connection, getOmpBtwHistory({ threadId: THREAD_ID })),
        { available: false, records: [] },
      );
      assert.deepEqual(yield* withLive(rejecting.connection, getOmpGoal({ threadId: THREAD_ID })), {
        available: false,
        goal: null,
        state: null,
      });

      const timingOut = yield* makeFakeConnection(() =>
        Effect.fail(
          new PiRpcTimeoutError({ operation: "get_subagent_messages", timeoutMs: 8_000 }),
        ),
      );
      assert.deepEqual(
        yield* withLive(
          timingOut.connection,
          getOmpSubagentMessages({ threadId: THREAD_ID, subagentId: "sub-1" }),
        ),
        { available: false, fromByte: 0, nextByte: 0, reset: false, messages: [] },
      );
    }),
  );
});

describe("omp live control writes", () => {
  it.effect("reports a missing session instead of throwing", () =>
    Effect.gen(function* () {
      const noSession = "No live omp session for this thread.";
      assert.deepEqual(
        yield* steerOmpSubagent({ threadId: THREAD_ID, subagentId: "sub-1", message: "go" }),
        { ok: false, error: noSession },
      );
      assert.deepEqual(yield* cancelOmpSubagent({ threadId: THREAD_ID, subagentId: "sub-1" }), {
        ok: false,
        cancelled: false,
        error: noSession,
      });
      assert.deepEqual(yield* setOmpTodos({ threadId: THREAD_ID, phases: [] }), {
        ok: false,
        todoPhases: [],
        error: noSession,
      });
      assert.deepEqual(yield* setOmpGoal({ threadId: THREAD_ID, op: "drop" }), {
        ok: false,
        goal: null,
        state: null,
        error: noSession,
      });
      assert.deepEqual(yield* askOmpBtw({ threadId: THREAD_ID, question: "why?" }), {
        ok: false,
        error: noSession,
      });
      assert.deepEqual(yield* cancelOmpBtw({ threadId: THREAD_ID }), {
        ok: false,
        cancelled: false,
        error: noSession,
      });
    }),
  );

  it.effect("steers and cancels the subagent id omp knows", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeConnection((record) =>
        Effect.succeed(record["type"] === "cancel_subagent" ? { cancelled: true } : undefined),
      );
      assert.deepEqual(
        yield* withLive(
          fake.connection,
          steerOmpSubagent({
            threadId: THREAD_ID,
            subagentId: "call-7:subagent:sub-1",
            message: "Focus on the failing test.",
          }),
        ),
        { ok: true },
      );
      assert.deepEqual(lastRequest(fake, "steer_subagent"), {
        type: "steer_subagent",
        subagentId: "sub-1",
        message: "Focus on the failing test.",
      });

      assert.deepEqual(
        yield* withLive(
          fake.connection,
          cancelOmpSubagent({ threadId: THREAD_ID, subagentId: "call-7:subagent:sub-1" }),
        ),
        { ok: true, cancelled: true },
      );
      assert.deepEqual(lastRequest(fake, "cancel_subagent"), {
        type: "cancel_subagent",
        subagentId: "sub-1",
      });
    }),
  );

  it.effect("reports a rejected write as a structured failure carrying omp reason", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeConnection(() =>
        Effect.fail(
          new PiRpcError({
            operation: "steer_subagent",
            detail: "Unknown subagent or session file unavailable: sub-9",
          }),
        ),
      );
      const reason =
        "Pi RPC steer_subagent failed: Unknown subagent or session file unavailable: sub-9.";
      assert.deepEqual(
        yield* withLive(
          fake.connection,
          steerOmpSubagent({ threadId: THREAD_ID, subagentId: "sub-9", message: "go" }),
        ),
        { ok: false, error: reason },
      );
      assert.deepEqual(
        yield* withLive(
          fake.connection,
          cancelOmpSubagent({ threadId: THREAD_ID, subagentId: "sub-9" }),
        ),
        { ok: false, cancelled: false, error: reason },
      );
    }),
  );

  it.effect("bounds the todo phases it sends and echoes back", () =>
    Effect.gen(function* () {
      const phases = Array.from({ length: 60 }, (_, index) => ({
        name: "Phase " + index,
        tasks: Array.from({ length: 210 }, (_, taskIndex) => ({
          content: "task-" + index + "-" + taskIndex,
          status: "pending" as const,
          details: "d".repeat(2_500),
          notes: Array.from({ length: 30 }, (_, noteIndex) => "note-" + noteIndex),
        })),
      }));
      const fake = yield* makeFakeConnection((record) =>
        Effect.succeed({ todoPhases: record["phases"] }),
      );
      const result = yield* withLive(fake.connection, setOmpTodos({ threadId: THREAD_ID, phases }));

      const sent = lastRequest(fake, "set_todos")?.["phases"] as ReadonlyArray<OmpTodoPhase>;
      assert.equal(sent.length, 50);
      assert.equal(sent[0]?.tasks.length, 200);
      assert.equal(sent[0]?.tasks[0]?.details?.length, 2_000);
      assert.equal(sent[0]?.tasks[0]?.notes?.length, 20);
      assert.deepEqual(result, { ok: true, todoPhases: sent });
    }),
  );

  it.effect("maps a goal op onto omp own wire fields", () =>
    Effect.gen(function* () {
      const goal = {
        id: "goal-1",
        objective: "Ship Wave 2B",
        status: "active" as const,
        tokensUsed: 0,
        timeUsedSeconds: 0,
        createdAt: 1_793_000_000_000,
        updatedAt: 1_793_000_000_000,
      };
      const fake = yield* makeFakeConnection(() =>
        Effect.succeed({
          goal,
          state: { enabled: true, mode: "exiting", reason: "completed", goal },
        }),
      );

      assert.deepEqual(
        yield* withLive(
          fake.connection,
          setOmpGoal({
            threadId: THREAD_ID,
            op: "create",
            objective: "  Ship Wave 2B  ",
            tokenBudget: 500_000,
          }),
        ),
        {
          ok: true,
          goal,
          state: { enabled: true, mode: "exiting", reason: "completed", goal },
        },
      );
      assert.deepEqual(lastRequest(fake, "goal"), {
        type: "goal",
        op: "create",
        objective: "Ship Wave 2B",
        token_budget: 500_000,
      });

      yield* withLive(fake.connection, setOmpGoal({ threadId: THREAD_ID, op: "pause" }));
      assert.deepEqual(lastRequest(fake, "goal"), { type: "goal", op: "pause" });
    }),
  );

  it.effect("refuses to create a goal without an objective and never asks omp", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeConnection(() => Effect.succeed({ goal: null, state: null }));
      for (const objective of [undefined, "   "]) {
        assert.deepEqual(
          yield* withLive(
            fake.connection,
            setOmpGoal({
              threadId: THREAD_ID,
              op: "create",
              ...(objective === undefined ? {} : { objective }),
            }),
          ),
          {
            ok: false,
            goal: null,
            state: null,
            error: "Objective is required to create a goal.",
          },
        );
      }
      assert.equal(fake.requests.length, 0);
    }),
  );

  it.effect("asks and cancels a /btw side question", () =>
    Effect.gen(function* () {
      const turn = {
        question: "Why is the build slow?",
        answer: "",
        status: "running" as const,
        createdAt: 1_793_000_000_000,
        updatedAt: 1_793_000_000_000,
      };
      const fake = yield* makeFakeConnection((record) =>
        Effect.succeed(
          record["type"] === "btw"
            ? { record: { ...turn, id: "btw-1", leafId: null } }
            : { cancelled: false },
        ),
      );

      assert.deepEqual(
        yield* withLive(
          fake.connection,
          askOmpBtw({
            threadId: THREAD_ID,
            question: "Why is the build slow?",
            recordId: "btw-0",
          }),
        ),
        { ok: true, record: { ...turn, id: "btw-1", leafId: null } },
      );
      assert.deepEqual(lastRequest(fake, "btw"), {
        type: "btw",
        question: "Why is the build slow?",
        recordId: "btw-0",
      });

      assert.deepEqual(yield* withLive(fake.connection, cancelOmpBtw({ threadId: THREAD_ID })), {
        ok: true,
        cancelled: false,
      });
      assert.deepEqual(lastRequest(fake, "btw_cancel"), { type: "btw_cancel" });
    }),
  );

  it.effect("keeps the newest 20 follow-ups and the newest 50 topics", () =>
    Effect.gen(function* () {
      const turn = (index: number) => ({
        question: "q-" + index,
        answer: "a-" + index,
        status: "complete",
        createdAt: index,
        updatedAt: index,
      });
      const fake = yield* makeFakeConnection(() =>
        Effect.succeed({
          records: Array.from({ length: 60 }, (_, index) => ({
            ...turn(index),
            id: "btw-" + index,
            leafId: null,
            followUps: Array.from({ length: 30 }, (_, followUp) => turn(followUp)),
          })),
        }),
      );
      const history = yield* withLive(fake.connection, getOmpBtwHistory({ threadId: THREAD_ID }));

      assert.equal(history.records.length, 50);
      assert.equal(history.records[0]?.id, "btw-0");
      assert.equal(history.records[0]?.followUps?.length, 20);
      assert.equal(history.records[0]?.followUps?.[0]?.question, "q-10");
    }),
  );
});
