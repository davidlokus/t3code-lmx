import * as Schema from "effect/Schema";

import { NonNegativeInt, PositiveInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

// fork: Additive WS RPCs for omp's live control surface (subagent transcripts, steering, todos,
// goal mode and /btw side questions). Every shape mirrors omp 19.4.3's own wire types, so the
// provider adapter only has to bound them.

/** Whether this thread has a live omp session and which controls this build implements. */
export const OmpLiveCapabilities = Schema.Struct({
  subagentMessages: Schema.Boolean,
  steerSubagent: Schema.Boolean,
  cancelSubagent: Schema.Boolean,
  setTodos: Schema.Boolean,
  goal: Schema.Boolean,
  btw: Schema.Boolean,
});
export type OmpLiveCapabilities = typeof OmpLiveCapabilities.Type;

export const OmpGetCapabilitiesInput = Schema.Struct({ threadId: ThreadId });
export type OmpGetCapabilitiesInput = typeof OmpGetCapabilitiesInput.Type;

export const OmpGetCapabilitiesResult = Schema.Struct({
  available: Schema.Boolean,
  capabilities: OmpLiveCapabilities,
});
export type OmpGetCapabilitiesResult = typeof OmpGetCapabilitiesResult.Type;

/** One transcript message of a subagent, flattened from omp's `AgentMessage`. */
export const OmpSubagentMessageEntry = Schema.Struct({
  role: Schema.Literals(["user", "assistant", "toolResult", "system"]),
  text: Schema.String,
  thinking: Schema.optionalKey(Schema.String),
  toolName: Schema.optionalKey(Schema.String),
  isError: Schema.optionalKey(Schema.Boolean),
  timestamp: Schema.optionalKey(Schema.Finite),
});
export type OmpSubagentMessageEntry = typeof OmpSubagentMessageEntry.Type;

export const OmpGetSubagentMessagesInput = Schema.Struct({
  threadId: ThreadId,
  subagentId: Schema.optionalKey(TrimmedNonEmptyString),
  sessionFile: Schema.optionalKey(TrimmedNonEmptyString),
  fromByte: Schema.optionalKey(NonNegativeInt),
});
export type OmpGetSubagentMessagesInput = typeof OmpGetSubagentMessagesInput.Type;

export const OmpGetSubagentMessagesResult = Schema.Struct({
  available: Schema.Boolean,
  sessionFile: Schema.optionalKey(Schema.String),
  fromByte: NonNegativeInt,
  nextByte: NonNegativeInt,
  reset: Schema.Boolean,
  messages: Schema.Array(OmpSubagentMessageEntry),
});
export type OmpGetSubagentMessagesResult = typeof OmpGetSubagentMessagesResult.Type;

export const OmpTodoStatus = Schema.Literals(["pending", "in_progress", "completed", "abandoned"]);
export type OmpTodoStatus = typeof OmpTodoStatus.Type;

export const OmpTodoItem = Schema.Struct({
  content: Schema.String,
  status: OmpTodoStatus,
  details: Schema.optionalKey(Schema.String),
  notes: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type OmpTodoItem = typeof OmpTodoItem.Type;

export const OmpTodoPhase = Schema.Struct({
  name: Schema.String,
  tasks: Schema.Array(OmpTodoItem),
});
export type OmpTodoPhase = typeof OmpTodoPhase.Type;

export const OmpGoalStatus = Schema.Literals([
  "active",
  "paused",
  "budget-limited",
  "complete",
  "dropped",
]);
export type OmpGoalStatus = typeof OmpGoalStatus.Type;

export const OmpGoal = Schema.Struct({
  id: Schema.String,
  objective: Schema.String,
  status: OmpGoalStatus,
  tokenBudget: Schema.optionalKey(NonNegativeInt),
  tokensUsed: NonNegativeInt,
  timeUsedSeconds: Schema.Finite,
  createdAt: NonNegativeInt,
  updatedAt: NonNegativeInt,
});
export type OmpGoal = typeof OmpGoal.Type;

export const OmpGoalModeState = Schema.Struct({
  enabled: Schema.Boolean,
  mode: Schema.Literals(["active", "exiting"]),
  reason: Schema.optionalKey(Schema.Literals(["completed"])),
  goal: OmpGoal,
});
export type OmpGoalModeState = typeof OmpGoalModeState.Type;

export const OmpGetGoalInput = Schema.Struct({ threadId: ThreadId });
export type OmpGetGoalInput = typeof OmpGetGoalInput.Type;

export const OmpGetGoalResult = Schema.Struct({
  available: Schema.Boolean,
  goal: Schema.NullOr(OmpGoal),
  state: Schema.NullOr(OmpGoalModeState),
});
export type OmpGetGoalResult = typeof OmpGetGoalResult.Type;

export const OmpBtwStatus = Schema.Literals([
  "running",
  "complete",
  "cancelled",
  "error",
  "interrupted",
]);
export type OmpBtwStatus = typeof OmpBtwStatus.Type;

/** One question and its answer; a record's own fields are its first turn. */
export const OmpBtwTurn = Schema.Struct({
  question: Schema.String,
  answer: Schema.String,
  status: OmpBtwStatus,
  createdAt: NonNegativeInt,
  updatedAt: NonNegativeInt,
  error: Schema.optionalKey(Schema.String),
});
export type OmpBtwTurn = typeof OmpBtwTurn.Type;

export const OmpBtwRecord = Schema.Struct({
  question: Schema.String,
  answer: Schema.String,
  status: OmpBtwStatus,
  createdAt: NonNegativeInt,
  updatedAt: NonNegativeInt,
  error: Schema.optionalKey(Schema.String),
  id: Schema.String,
  leafId: Schema.NullOr(Schema.String),
  followUps: Schema.optionalKey(Schema.Array(OmpBtwTurn)),
});
export type OmpBtwRecord = typeof OmpBtwRecord.Type;

export const OmpGetBtwHistoryInput = Schema.Struct({ threadId: ThreadId });
export type OmpGetBtwHistoryInput = typeof OmpGetBtwHistoryInput.Type;

export const OmpGetBtwHistoryResult = Schema.Struct({
  available: Schema.Boolean,
  records: Schema.Array(OmpBtwRecord),
});
export type OmpGetBtwHistoryResult = typeof OmpGetBtwHistoryResult.Type;

export const OmpSteerSubagentInput = Schema.Struct({
  threadId: ThreadId,
  subagentId: TrimmedNonEmptyString,
  message: TrimmedNonEmptyString,
});
export type OmpSteerSubagentInput = typeof OmpSteerSubagentInput.Type;

export const OmpSteerSubagentResult = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.optionalKey(Schema.String),
});
export type OmpSteerSubagentResult = typeof OmpSteerSubagentResult.Type;

export const OmpCancelSubagentInput = Schema.Struct({
  threadId: ThreadId,
  subagentId: TrimmedNonEmptyString,
});
export type OmpCancelSubagentInput = typeof OmpCancelSubagentInput.Type;

export const OmpCancelSubagentResult = Schema.Struct({
  ok: Schema.Boolean,
  cancelled: Schema.Boolean,
  error: Schema.optionalKey(Schema.String),
});
export type OmpCancelSubagentResult = typeof OmpCancelSubagentResult.Type;

export const OmpSetTodosInput = Schema.Struct({
  threadId: ThreadId,
  phases: Schema.Array(OmpTodoPhase),
});
export type OmpSetTodosInput = typeof OmpSetTodosInput.Type;

export const OmpSetTodosResult = Schema.Struct({
  ok: Schema.Boolean,
  todoPhases: Schema.Array(OmpTodoPhase),
  error: Schema.optionalKey(Schema.String),
});
export type OmpSetTodosResult = typeof OmpSetTodosResult.Type;

export const OmpSetGoalInput = Schema.Struct({
  threadId: ThreadId,
  op: Schema.Literals(["create", "resume", "pause", "drop"]),
  objective: Schema.optionalKey(TrimmedNonEmptyString),
  tokenBudget: Schema.optionalKey(PositiveInt),
});
export type OmpSetGoalInput = typeof OmpSetGoalInput.Type;

export const OmpSetGoalResult = Schema.Struct({
  ok: Schema.Boolean,
  goal: Schema.NullOr(OmpGoal),
  state: Schema.NullOr(OmpGoalModeState),
  error: Schema.optionalKey(Schema.String),
});
export type OmpSetGoalResult = typeof OmpSetGoalResult.Type;

export const OmpAskBtwInput = Schema.Struct({
  threadId: ThreadId,
  question: TrimmedNonEmptyString,
  recordId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type OmpAskBtwInput = typeof OmpAskBtwInput.Type;

export const OmpAskBtwResult = Schema.Struct({
  ok: Schema.Boolean,
  record: Schema.optionalKey(OmpBtwRecord),
  error: Schema.optionalKey(Schema.String),
});
export type OmpAskBtwResult = typeof OmpAskBtwResult.Type;

export const OmpCancelBtwInput = Schema.Struct({
  threadId: ThreadId,
  recordId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type OmpCancelBtwInput = typeof OmpCancelBtwInput.Type;

export const OmpCancelBtwResult = Schema.Struct({
  ok: Schema.Boolean,
  cancelled: Schema.Boolean,
  error: Schema.optionalKey(Schema.String),
});
export type OmpCancelBtwResult = typeof OmpCancelBtwResult.Type;

/** What a thread without a live omp session, or a server that predates these RPCs, answers. */
export const unavailableOmpCapabilities = (): OmpGetCapabilitiesResult => ({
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

export const unavailableOmpSubagentMessages = (): OmpGetSubagentMessagesResult => ({
  available: false,
  fromByte: 0,
  nextByte: 0,
  reset: false,
  messages: [],
});

export const unavailableOmpGoal = (): OmpGetGoalResult => ({
  available: false,
  goal: null,
  state: null,
});

export const unavailableOmpBtwHistory = (): OmpGetBtwHistoryResult => ({
  available: false,
  records: [],
});
