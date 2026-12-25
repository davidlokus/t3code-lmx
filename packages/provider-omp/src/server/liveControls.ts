import {
  type OmpAskBtwInput,
  type OmpAskBtwResult,
  type OmpBtwRecord,
  type OmpBtwStatus,
  type OmpBtwTurn,
  type OmpCancelBtwInput,
  type OmpCancelBtwResult,
  type OmpCancelSubagentInput,
  type OmpCancelSubagentResult,
  type OmpGetBtwHistoryInput,
  type OmpGetBtwHistoryResult,
  type OmpGetCapabilitiesInput,
  type OmpGetCapabilitiesResult,
  type OmpGetGoalInput,
  type OmpGetGoalResult,
  type OmpGetSubagentMessagesInput,
  type OmpGetSubagentMessagesResult,
  type OmpGoal,
  type OmpGoalModeState,
  type OmpGoalStatus,
  type OmpSetGoalInput,
  type OmpSetGoalResult,
  type OmpSetTodosInput,
  type OmpSetTodosResult,
  type OmpSteerSubagentInput,
  type OmpSteerSubagentResult,
  type OmpSubagentMessageEntry,
  type OmpTodoItem,
  type OmpTodoPhase,
  type OmpTodoStatus,
  unavailableOmpBtwHistory,
  unavailableOmpCapabilities,
  unavailableOmpGoal,
  unavailableOmpSubagentMessages,
} from "@t3tools/contracts/ompLiveControls";
import * as Effect from "effect/Effect";

import {
  piRecordField,
  piRecordNumber,
  piRecordString,
  type PiRpcConnection,
  type PiRpcRecord,
} from "@t3tools/provider-pi/server/rpc";

// fork: Live control over a thread's running omp session (omp 19.4.3's own RPC commands). Every
// handler answers in the success channel: a thread without a live session, an older omp that does
// not know a command, and a timed-out request all degrade instead of failing the WS call.

/** omp reads are interactive, so they must not sit behind a slow session. */
const READ_TIMEOUT_MS = 8_000;
const WRITE_TIMEOUT_MS = 15_000;

const MAX_SUBAGENT_MESSAGES = 200;
const MAX_MESSAGE_TEXT_CHARS = 16_384;
const MAX_TOOL_NAME_CHARS = 200;
const MAX_TODO_PHASES = 50;
const MAX_TODO_TASKS = 200;
const MAX_TODO_NOTES = 20;
const MAX_TODO_TEXT_CHARS = 2_000;
const MAX_BTW_RECORDS = 50;
const MAX_BTW_FOLLOW_UPS = 20;
const MAX_BTW_TEXT_CHARS = 16_384;
const MAX_BTW_ID_CHARS = 128;
const MAX_GOAL_ID_CHARS = 128;
const MAX_GOAL_TEXT_CHARS = 4_000;
/** omp already caps a command failure's detail at 200 characters. */
const MAX_ERROR_CHARS = 400;

const NO_LIVE_SESSION = "No live omp session for this thread.";
const OBJECTIVE_REQUIRED = "Objective is required to create a goal.";

const liveConnections = new Map<string, PiRpcConnection>();

/**
 * Binds a thread to its live omp connection for the current scope. A finalizer only removes the
 * entry while it still holds this exact connection, so a slower close of an older session cannot
 * unregister the newer one that replaced it.
 */
export const registerLiveOmpConnection = Effect.fn("OmpLiveControls.register")(function* (
  threadId: string,
  connection: PiRpcConnection,
) {
  liveConnections.set(threadId, connection);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      if (liveConnections.get(threadId) === connection) liveConnections.delete(threadId);
    }),
  );
});

const SUBAGENT_REF_MARKER = ":subagent:";

/**
 * T3 records a subagent as `${toolCallId}:subagent:${taskKey}`, while omp's subagent commands
 * take the bare id; an id that already is bare passes through.
 */
export const normalizeOmpSubagentId = (raw: string): string => {
  const marker = raw.lastIndexOf(SUBAGENT_REF_MARKER);
  return (marker === -1 ? raw : raw.slice(marker + SUBAGENT_REF_MARKER.length)).trim();
};

const clampText = (value: string, max: number): string =>
  value.length > max ? value.slice(0, max) : value;

const clampInt = (value: number): number => Math.max(0, Math.trunc(value));

type LiveRequest =
  | { readonly _tag: "noSession" }
  | { readonly _tag: "failed"; readonly message: string }
  | { readonly _tag: "ok"; readonly data: unknown };

/** A missing session, a rejected command and a timeout all settle here rather than failing. */
const requestLive = (threadId: string, record: PiRpcRecord, timeoutMs: number) =>
  Effect.suspend((): Effect.Effect<LiveRequest> => {
    const connection = liveConnections.get(threadId);
    if (connection === undefined) return Effect.succeed({ _tag: "noSession" });
    return connection.request(record, timeoutMs).pipe(
      Effect.match({
        onFailure: (error) => ({
          _tag: "failed" as const,
          message: clampText(error.message, MAX_ERROR_CHARS),
        }),
        onSuccess: (data) => ({ _tag: "ok" as const, data }),
      }),
    );
  });

const TODO_STATUSES: ReadonlySet<string> = new Set([
  "pending",
  "in_progress",
  "completed",
  "abandoned",
]);
const isTodoStatus = (value: string): value is OmpTodoStatus => TODO_STATUSES.has(value);

const GOAL_STATUSES: ReadonlySet<string> = new Set([
  "active",
  "paused",
  "budget-limited",
  "complete",
  "dropped",
]);
const isGoalStatus = (value: string): value is OmpGoalStatus => GOAL_STATUSES.has(value);

const BTW_STATUSES: ReadonlySet<string> = new Set([
  "running",
  "complete",
  "cancelled",
  "error",
  "interrupted",
]);
const isBtwStatus = (value: string): value is OmpBtwStatus => BTW_STATUSES.has(value);

const MESSAGE_ROLES: ReadonlySet<string> = new Set(["user", "assistant", "toolResult", "system"]);

/** omp's `content` is a plain string for a user turn and content blocks for anything else. */
const readMessageContent = (
  content: unknown,
): { readonly text: string; readonly thinking: string | undefined } => {
  if (typeof content === "string") return { text: content, thinking: undefined };
  if (!Array.isArray(content)) return { text: "", thinking: undefined };
  const texts: Array<string> = [];
  const thoughts: Array<string> = [];
  for (const block of content) {
    const type = piRecordString(block, "type");
    if (type === "text") {
      const value = piRecordString(block, "text");
      if (value !== undefined) texts.push(value);
    } else if (type === "thinking") {
      const value = piRecordString(block, "thinking");
      if (value !== undefined) thoughts.push(value);
    }
  }
  return {
    text: texts.join("\n"),
    thinking: thoughts.length === 0 ? undefined : thoughts.join("\n"),
  };
};

const firstToolCallName = (content: unknown): string | undefined => {
  if (!Array.isArray(content)) return undefined;
  for (const block of content) {
    if (piRecordString(block, "type") !== "toolCall") continue;
    const name = piRecordString(block, "name");
    if (name !== undefined) return name;
  }
  return undefined;
};

const normalizeSubagentMessage = (raw: unknown): OmpSubagentMessageEntry | undefined => {
  const role = piRecordString(raw, "role");
  if (role === undefined) return undefined;
  const content = piRecordField(raw, "content");
  const { text, thinking } = readMessageContent(content);
  const toolName = piRecordString(raw, "toolName") ?? firstToolCallName(content);
  const timestamp = piRecordNumber(raw, "timestamp");
  return {
    // Developer, hook, compaction and execution turns are context, not conversation.
    role: MESSAGE_ROLES.has(role) ? (role as OmpSubagentMessageEntry["role"]) : "system",
    text: clampText(text, MAX_MESSAGE_TEXT_CHARS),
    ...(thinking === undefined || thinking.length === 0
      ? {}
      : { thinking: clampText(thinking, MAX_MESSAGE_TEXT_CHARS) }),
    ...(toolName === undefined ? {} : { toolName: clampText(toolName, MAX_TOOL_NAME_CHARS) }),
    // Only a failed tool result needs a flag; omitting `false` keeps the page small.
    ...(piRecordField(raw, "isError") === true ? { isError: true } : {}),
    ...(timestamp === undefined ? {} : { timestamp }),
  };
};

const normalizeTodoItem = (raw: unknown): OmpTodoItem | undefined => {
  const content = piRecordString(raw, "content");
  const status = piRecordString(raw, "status");
  if (content === undefined || status === undefined || !isTodoStatus(status)) return undefined;
  const details = piRecordString(raw, "details");
  const notes = piRecordField(raw, "notes");
  return {
    content: clampText(content, MAX_TODO_TEXT_CHARS),
    status,
    ...(details === undefined ? {} : { details: clampText(details, MAX_TODO_TEXT_CHARS) }),
    ...(Array.isArray(notes)
      ? {
          notes: notes
            .filter((note): note is string => typeof note === "string")
            .slice(0, MAX_TODO_NOTES)
            .map((note) => clampText(note, MAX_TODO_TEXT_CHARS)),
        }
      : {}),
  };
};

const normalizeTodoPhase = (raw: unknown): OmpTodoPhase | undefined => {
  const name = piRecordString(raw, "name");
  if (name === undefined) return undefined;
  const tasks = piRecordField(raw, "tasks");
  return {
    name: clampText(name, MAX_TODO_TEXT_CHARS),
    tasks: (Array.isArray(tasks) ? tasks : [])
      .map(normalizeTodoItem)
      .filter((item): item is OmpTodoItem => item !== undefined)
      .slice(0, MAX_TODO_TASKS),
  };
};

const normalizeTodoPhases = (raw: unknown): ReadonlyArray<OmpTodoPhase> =>
  (Array.isArray(raw) ? raw : [])
    .map(normalizeTodoPhase)
    .filter((phase): phase is OmpTodoPhase => phase !== undefined)
    .slice(0, MAX_TODO_PHASES);

const normalizeBtwTurn = (raw: unknown): OmpBtwTurn | undefined => {
  const question = piRecordString(raw, "question");
  const status = piRecordString(raw, "status");
  if (question === undefined || status === undefined || !isBtwStatus(status)) return undefined;
  const createdAt = clampInt(piRecordNumber(raw, "createdAt") ?? 0);
  const error = piRecordString(raw, "error");
  return {
    question: clampText(question, MAX_BTW_TEXT_CHARS),
    answer: clampText(piRecordString(raw, "answer") ?? "", MAX_BTW_TEXT_CHARS),
    status,
    createdAt,
    updatedAt: clampInt(piRecordNumber(raw, "updatedAt") ?? createdAt),
    ...(error === undefined ? {} : { error: clampText(error, MAX_BTW_TEXT_CHARS) }),
  };
};

const normalizeBtwRecord = (raw: unknown): OmpBtwRecord | undefined => {
  const turn = normalizeBtwTurn(raw);
  const id = piRecordString(raw, "id");
  if (turn === undefined || id === undefined) return undefined;
  const followUps = piRecordField(raw, "followUps");
  const leafId = piRecordString(raw, "leafId");
  return {
    ...turn,
    id: clampText(id, MAX_BTW_ID_CHARS),
    leafId: leafId ?? null,
    // The latest turn is the last follow-up, so a long topic keeps its most recent ones.
    ...(Array.isArray(followUps)
      ? {
          followUps: followUps
            .map(normalizeBtwTurn)
            .filter((entry): entry is OmpBtwTurn => entry !== undefined)
            .slice(-MAX_BTW_FOLLOW_UPS),
        }
      : {}),
  };
};

const normalizeGoal = (raw: unknown): OmpGoal | undefined => {
  const id = piRecordString(raw, "id");
  const objective = piRecordString(raw, "objective");
  const status = piRecordString(raw, "status");
  if (
    id === undefined ||
    objective === undefined ||
    status === undefined ||
    !isGoalStatus(status)
  ) {
    return undefined;
  }
  const tokenBudget = piRecordNumber(raw, "tokenBudget");
  return {
    id: clampText(id, MAX_GOAL_ID_CHARS),
    objective: clampText(objective, MAX_GOAL_TEXT_CHARS),
    status,
    ...(tokenBudget === undefined ? {} : { tokenBudget: clampInt(tokenBudget) }),
    tokensUsed: clampInt(piRecordNumber(raw, "tokensUsed") ?? 0),
    timeUsedSeconds: piRecordNumber(raw, "timeUsedSeconds") ?? 0,
    createdAt: clampInt(piRecordNumber(raw, "createdAt") ?? 0),
    updatedAt: clampInt(piRecordNumber(raw, "updatedAt") ?? 0),
  };
};

const normalizeGoalState = (raw: unknown): OmpGoalModeState | undefined => {
  const goal = normalizeGoal(piRecordField(raw, "goal"));
  const enabled = piRecordField(raw, "enabled");
  const mode = piRecordString(raw, "mode");
  if (goal === undefined || typeof enabled !== "boolean") return undefined;
  if (mode !== "active" && mode !== "exiting") return undefined;
  return {
    enabled,
    mode,
    ...(piRecordString(raw, "reason") === "completed" ? { reason: "completed" as const } : {}),
    goal,
  };
};

const readGoalResult = (
  data: unknown,
): { goal: OmpGoal | null; state: OmpGoalModeState | null } => ({
  goal: normalizeGoal(piRecordField(data, "goal")) ?? null,
  state: normalizeGoalState(piRecordField(data, "state")) ?? null,
});

export const getOmpLiveCapabilities = Effect.fn("OmpLiveControls.getCapabilities")(function* (
  input: OmpGetCapabilitiesInput,
): Effect.fn.Return<OmpGetCapabilitiesResult> {
  // Read when the effect runs: a session can connect between building it and running it.
  const connected = yield* Effect.sync(() => liveConnections.has(input.threadId));
  if (!connected) return unavailableOmpCapabilities();
  // Every control below degrades to `available: false` or `ok: false` on an omp that lacks it,
  // so this only reports what a live session can be asked for.
  return {
    available: true,
    capabilities: {
      subagentMessages: true,
      steerSubagent: true,
      cancelSubagent: true,
      setTodos: true,
      goal: true,
      btw: true,
    },
  };
});

export const getOmpSubagentMessages = Effect.fn("OmpLiveControls.getSubagentMessages")(function* (
  input: OmpGetSubagentMessagesInput,
): Effect.fn.Return<OmpGetSubagentMessagesResult> {
  const subagentId =
    input.subagentId === undefined ? undefined : normalizeOmpSubagentId(input.subagentId);
  const response = yield* requestLive(
    input.threadId,
    {
      type: "get_subagent_messages",
      ...(subagentId === undefined ? {} : { subagentId }),
      ...(input.sessionFile === undefined ? {} : { sessionFile: input.sessionFile }),
      ...(input.fromByte === undefined ? {} : { fromByte: input.fromByte }),
    },
    READ_TIMEOUT_MS,
  );
  if (response._tag !== "ok") return unavailableOmpSubagentMessages();
  const data = response.data;
  const sessionFile = piRecordString(data, "sessionFile");
  const messages = piRecordField(data, "messages");
  return {
    available: true,
    ...(sessionFile === undefined ? {} : { sessionFile }),
    fromByte: clampInt(piRecordNumber(data, "fromByte") ?? 0),
    nextByte: clampInt(piRecordNumber(data, "nextByte") ?? 0),
    reset: piRecordField(data, "reset") === true,
    // A page keeps its newest messages: the next read continues from `nextByte`.
    messages: (Array.isArray(messages) ? messages : [])
      .map(normalizeSubagentMessage)
      .filter((entry): entry is OmpSubagentMessageEntry => entry !== undefined)
      .slice(-MAX_SUBAGENT_MESSAGES),
  };
});

export const steerOmpSubagent = Effect.fn("OmpLiveControls.steerSubagent")(function* (
  input: OmpSteerSubagentInput,
): Effect.fn.Return<OmpSteerSubagentResult> {
  const response = yield* requestLive(
    input.threadId,
    {
      type: "steer_subagent",
      subagentId: normalizeOmpSubagentId(input.subagentId),
      message: input.message,
    },
    WRITE_TIMEOUT_MS,
  );
  if (response._tag === "ok") return { ok: true };
  return { ok: false, error: response._tag === "noSession" ? NO_LIVE_SESSION : response.message };
});

export const cancelOmpSubagent = Effect.fn("OmpLiveControls.cancelSubagent")(function* (
  input: OmpCancelSubagentInput,
): Effect.fn.Return<OmpCancelSubagentResult> {
  const response = yield* requestLive(
    input.threadId,
    { type: "cancel_subagent", subagentId: normalizeOmpSubagentId(input.subagentId) },
    WRITE_TIMEOUT_MS,
  );
  if (response._tag !== "ok") {
    return {
      ok: false,
      cancelled: false,
      error: response._tag === "noSession" ? NO_LIVE_SESSION : response.message,
    };
  }
  return { ok: true, cancelled: piRecordField(response.data, "cancelled") === true };
});

export const setOmpTodos = Effect.fn("OmpLiveControls.setTodos")(function* (
  input: OmpSetTodosInput,
): Effect.fn.Return<OmpSetTodosResult> {
  const phases = normalizeTodoPhases(input.phases);
  const response = yield* requestLive(
    input.threadId,
    { type: "set_todos", phases },
    WRITE_TIMEOUT_MS,
  );
  if (response._tag !== "ok") {
    return {
      ok: false,
      todoPhases: [],
      error: response._tag === "noSession" ? NO_LIVE_SESSION : response.message,
    };
  }
  return {
    ok: true,
    todoPhases: normalizeTodoPhases(piRecordField(response.data, "todoPhases")),
  };
});

export const getOmpGoal = Effect.fn("OmpLiveControls.getGoal")(function* (
  input: OmpGetGoalInput,
): Effect.fn.Return<OmpGetGoalResult> {
  const response = yield* requestLive(input.threadId, { type: "goal", op: "get" }, READ_TIMEOUT_MS);
  if (response._tag !== "ok") return unavailableOmpGoal();
  return { available: true, ...readGoalResult(response.data) };
});

export const setOmpGoal = Effect.fn("OmpLiveControls.setGoal")(function* (
  input: OmpSetGoalInput,
): Effect.fn.Return<OmpSetGoalResult> {
  const objective = input.objective?.trim();
  // omp rejects a create without an objective; answer before spending a round trip.
  if (input.op === "create" && (objective === undefined || objective.length === 0)) {
    return { ok: false, goal: null, state: null, error: OBJECTIVE_REQUIRED };
  }
  const response = yield* requestLive(
    input.threadId,
    {
      type: "goal",
      op: input.op,
      ...(objective === undefined || objective.length === 0 ? {} : { objective }),
      ...(input.tokenBudget === undefined ? {} : { token_budget: input.tokenBudget }),
    },
    WRITE_TIMEOUT_MS,
  );
  if (response._tag !== "ok") {
    return {
      ok: false,
      goal: null,
      state: null,
      error: response._tag === "noSession" ? NO_LIVE_SESSION : response.message,
    };
  }
  return { ok: true, ...readGoalResult(response.data) };
});

export const getOmpBtwHistory = Effect.fn("OmpLiveControls.getBtwHistory")(function* (
  input: OmpGetBtwHistoryInput,
): Effect.fn.Return<OmpGetBtwHistoryResult> {
  const response = yield* requestLive(input.threadId, { type: "get_btw_history" }, READ_TIMEOUT_MS);
  if (response._tag !== "ok") return unavailableOmpBtwHistory();
  const records = piRecordField(response.data, "records");
  return {
    available: true,
    // omp lists newest first, so the cap keeps the most recent topics.
    records: (Array.isArray(records) ? records : [])
      .map(normalizeBtwRecord)
      .filter((record): record is OmpBtwRecord => record !== undefined)
      .slice(0, MAX_BTW_RECORDS),
  };
});

export const askOmpBtw = Effect.fn("OmpLiveControls.askBtw")(function* (
  input: OmpAskBtwInput,
): Effect.fn.Return<OmpAskBtwResult> {
  const response = yield* requestLive(
    input.threadId,
    {
      type: "btw",
      question: input.question,
      ...(input.recordId === undefined ? {} : { recordId: input.recordId }),
    },
    WRITE_TIMEOUT_MS,
  );
  if (response._tag !== "ok") {
    return {
      ok: false,
      error: response._tag === "noSession" ? NO_LIVE_SESSION : response.message,
    };
  }
  const record = normalizeBtwRecord(piRecordField(response.data, "record"));
  return record === undefined
    ? { ok: false, error: "omp returned no /btw record." }
    : { ok: true, record };
});

export const cancelOmpBtw = Effect.fn("OmpLiveControls.cancelBtw")(function* (
  input: OmpCancelBtwInput,
): Effect.fn.Return<OmpCancelBtwResult> {
  const response = yield* requestLive(
    input.threadId,
    {
      type: "btw_cancel",
      ...(input.recordId === undefined ? {} : { recordId: input.recordId }),
    },
    WRITE_TIMEOUT_MS,
  );
  if (response._tag !== "ok") {
    return {
      ok: false,
      cancelled: false,
      error: response._tag === "noSession" ? NO_LIVE_SESSION : response.message,
    };
  }
  return { ok: true, cancelled: piRecordField(response.data, "cancelled") === true };
});
