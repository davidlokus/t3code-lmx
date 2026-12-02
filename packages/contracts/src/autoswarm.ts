import * as Schema from "effect/Schema";
import { IsoDateTime, NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

// Strict filesystem-safe record IDs validated at the RPC boundary before joining paths.
export const AutoswarmCallId = Schema.String.check(Schema.isPattern(/^call_[a-f0-9]{1,64}$/));
export type AutoswarmCallId = typeof AutoswarmCallId.Type;

export const AutoswarmAgentId = Schema.String.check(
  Schema.isPattern(/^(?:call|main)_[a-f0-9]{1,64}$/),
);
export type AutoswarmAgentId = typeof AutoswarmAgentId.Type;

export const AutoswarmApprovalId = Schema.String.check(
  Schema.isPattern(/^approval_[a-f0-9]{1,64}$/),
);
export type AutoswarmApprovalId = typeof AutoswarmApprovalId.Type;

export const AutoswarmMessageId = Schema.String.check(Schema.isPattern(/^msg_[a-f0-9]{1,64}$/));
export type AutoswarmMessageId = typeof AutoswarmMessageId.Type;

export const AutoswarmCallState = Schema.Literals([
  "running",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
export type AutoswarmCallState = typeof AutoswarmCallState.Type;

export const AutoswarmNodeState = Schema.Literals([
  "running",
  "waiting",
  "delegated",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
export type AutoswarmNodeState = typeof AutoswarmNodeState.Type;

export const AutoswarmWarningCode = Schema.Literals([
  "home_rejected_tcc",
  "home_rejected_forbidden",
  "home_unreadable",
  "symlink_skipped",
  "corrupt_json",
  "scan_truncated",
  "oversized_line_skipped",
  "capture_truncated",
]);
export type AutoswarmWarningCode = typeof AutoswarmWarningCode.Type;

export const AutoswarmObserverWarning = Schema.Struct({
  code: AutoswarmWarningCode,
  message: Schema.String,
  target: Schema.optionalKey(Schema.String),
});
export type AutoswarmObserverWarning = typeof AutoswarmObserverWarning.Type;

export const AutoswarmParentBinding = Schema.Struct({
  host: Schema.String,
  sessionId: Schema.String,
  endpoint: Schema.optionalKey(Schema.NullOr(Schema.String)),
  mode: Schema.optionalKey(Schema.String),
  hostInstance: Schema.optionalKey(Schema.String),
  workspace: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
});
export type AutoswarmParentBinding = typeof AutoswarmParentBinding.Type;

export const AutoswarmStateCounts = Schema.Struct({
  running: NonNegativeInt,
  waiting: NonNegativeInt,
  delegated: NonNegativeInt,
  completed: NonNegativeInt,
  failed: NonNegativeInt,
  cancelled: NonNegativeInt,
  interrupted: NonNegativeInt,
  total: NonNegativeInt,
});
export type AutoswarmStateCounts = typeof AutoswarmStateCounts.Type;

export const AutoswarmMessageDeliveryState = Schema.Literals([
  "queued",
  "submitted",
  "delivered",
  "needs_attention",
]);
export type AutoswarmMessageDeliveryState = typeof AutoswarmMessageDeliveryState.Type;

export const AutoswarmMessageKind = Schema.Literals([
  "agent_message",
  "user_message",
  "communication_issue",
]);
export type AutoswarmMessageKind = typeof AutoswarmMessageKind.Type;

export const AutoswarmMessageSummary = Schema.Struct({
  messageId: AutoswarmMessageId,
  agentId: Schema.String,
  kind: AutoswarmMessageKind,
  from: Schema.String,
  to: Schema.String,
  contentPreview: Schema.String,
  /** Full content capped at 32 KiB for timeline and worker detail inspection. */
  content: Schema.String,
  contentTruncated: Schema.Boolean,
  interrupt: Schema.Boolean,
  replyTo: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  deliveryMode: Schema.optionalKey(Schema.String),
  deliveryState: AutoswarmMessageDeliveryState,
  deliveryAt: Schema.optionalKey(Schema.String),
  deliveryMechanism: Schema.optionalKey(Schema.String),
  deliveryCallId: Schema.optionalKey(Schema.String),
  errorCode: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
});
export type AutoswarmMessageSummary = typeof AutoswarmMessageSummary.Type;

export const AutoswarmApprovalKind = Schema.Literals(["approval_required", "interaction_required"]);
export type AutoswarmApprovalKind = typeof AutoswarmApprovalKind.Type;

export const AutoswarmApprovalSummary = Schema.Struct({
  requestId: AutoswarmApprovalId,
  callId: AutoswarmCallId,
  agentId: Schema.String,
  kind: AutoswarmApprovalKind,
  provider: Schema.String,
  nativeRequestId: Schema.Union([Schema.String, Schema.Number]),
  nativeTurn: Schema.Number,
  workspace: Schema.String,
  scopes: Schema.Array(Schema.String),
  delegateToParent: Schema.Boolean,
  userRequired: Schema.Boolean,
  pending: Schema.Boolean,
  needsUser: Schema.Boolean,
  createdAt: Schema.String,
  summary: Schema.String,
  responseFormat: Schema.optionalKey(Schema.String),
  responseHelp: Schema.optionalKey(Schema.String),
  /** Bounded JSON snapshot of native_request (<= 4 KiB) for safe display. */
  nativeRequestPreview: Schema.optionalKey(Schema.String),
  decision: Schema.optionalKey(
    Schema.Struct({
      actor: Schema.String,
      decision: Schema.optionalKey(Schema.String),
      scope: Schema.optionalKey(Schema.String),
      message: Schema.optionalKey(Schema.String),
      responsePreview: Schema.optionalKey(Schema.String),
      at: Schema.String,
    }),
  ),
  resolution: Schema.optionalKey(
    Schema.Struct({
      state: Schema.String,
      at: Schema.String,
    }),
  ),
  replyError: Schema.optionalKey(
    Schema.Struct({
      error: Schema.String,
      at: Schema.String,
      action: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type AutoswarmApprovalSummary = typeof AutoswarmApprovalSummary.Type;

export const AutoswarmCallSummary = Schema.Struct({
  callId: AutoswarmCallId,
  agentId: Schema.String,
  controllerId: Schema.NullOr(Schema.String),
  provider: Schema.String,
  canonicalProvider: Schema.String,
  state: AutoswarmCallState,
  model: Schema.NullOr(Schema.String),
  effort: Schema.NullOr(Schema.String),
  workspace: Schema.String,
  createdAt: Schema.String,
  startedAt: Schema.NullOr(Schema.String),
  finishedAt: Schema.NullOr(Schema.String),
  exitCode: Schema.NullOr(Schema.Number),
  finishReason: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  promptPreview: Schema.String,
  resultPreview: Schema.NullOr(Schema.String),
  hasEventsStream: Schema.Boolean,
  hasLiveStream: Schema.Boolean,
  pendingApprovalCount: NonNegativeInt,
  needsUserCount: NonNegativeInt,
  totalApprovalCount: NonNegativeInt,
});
export type AutoswarmCallSummary = typeof AutoswarmCallSummary.Type;

export interface AutoswarmNodeSummary {
  readonly id: string;
  readonly name: string;
  readonly peerName: string | null;
  readonly ownerId: string | null;
  readonly controllerId: string | null;
  readonly external: boolean;
  readonly missingOwner: boolean;
  readonly externalBinding?: AutoswarmParentBinding;
  readonly state: AutoswarmNodeState;
  readonly latestCallId: AutoswarmCallId | null;
  readonly provider: string | null;
  readonly canonicalProvider: string | null;
  readonly model: string | null;
  readonly effort: string | null;
  readonly workspace: string | null;
  readonly updatedAt: string;
  readonly calls: ReadonlyArray<AutoswarmCallSummary>;
  readonly pendingApprovalCount: number;
  readonly needsUserCount: number;
  readonly messageCount: number;
  readonly children: ReadonlyArray<AutoswarmNodeSummary>;
}

export const AutoswarmNodeSummary: Schema.Codec<AutoswarmNodeSummary> = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  peerName: Schema.NullOr(Schema.String),
  ownerId: Schema.NullOr(Schema.String),
  controllerId: Schema.NullOr(Schema.String),
  external: Schema.Boolean,
  missingOwner: Schema.Boolean,
  externalBinding: Schema.optionalKey(AutoswarmParentBinding),
  state: AutoswarmNodeState,
  latestCallId: Schema.NullOr(AutoswarmCallId),
  provider: Schema.NullOr(Schema.String),
  canonicalProvider: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  effort: Schema.NullOr(Schema.String),
  workspace: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
  calls: Schema.Array(AutoswarmCallSummary),
  pendingApprovalCount: NonNegativeInt,
  needsUserCount: NonNegativeInt,
  messageCount: NonNegativeInt,
  children: Schema.Array(Schema.suspend(() => AutoswarmNodeSummary)),
});

export const AutoswarmSessionSummary = Schema.Struct({
  sessionId: Schema.String,
  root: AutoswarmNodeSummary,
  external: Schema.Boolean,
  controllerId: Schema.NullOr(Schema.String),
  counts: AutoswarmStateCounts,
  updatedAt: Schema.String,
  done: Schema.Boolean,
  messages: Schema.Array(AutoswarmMessageSummary),
  pendingApprovals: Schema.Array(AutoswarmApprovalSummary),
});
export type AutoswarmSessionSummary = typeof AutoswarmSessionSummary.Type;

export const AutoswarmCounts = Schema.Struct({
  enabled: Schema.Boolean,
  exists: Schema.Boolean,
  revision: NonNegativeInt,
  needsYou: NonNegativeInt,
  running: NonNegativeInt,
  total: NonNegativeInt,
});
export type AutoswarmCounts = typeof AutoswarmCounts.Type;

export const AutoswarmSessionsSnapshot = Schema.Struct({
  enabled: Schema.Boolean,
  homePath: Schema.String,
  exists: Schema.Boolean,
  revision: NonNegativeInt,
  scannedAt: IsoDateTime,
  truncated: Schema.Boolean,
  counts: AutoswarmCounts,
  sessions: Schema.Array(AutoswarmSessionSummary),
  assistants: Schema.Array(AutoswarmNodeSummary),
  warnings: Schema.Array(AutoswarmObserverWarning),
});
export type AutoswarmSessionsSnapshot = typeof AutoswarmSessionsSnapshot.Type;

export const AutoswarmToolKind = Schema.Literals([
  "read",
  "search",
  "edit",
  "execute",
  "fetch",
  "think",
  "other",
]);
export type AutoswarmToolKind = typeof AutoswarmToolKind.Type;

export const AutoswarmStreamEventKind = Schema.Literals([
  "message",
  "thought",
  "user",
  "tool",
  "plan",
  "usage",
  "turn",
  "error",
  "notice",
]);
export type AutoswarmStreamEventKind = typeof AutoswarmStreamEventKind.Type;

export const AutoswarmNormalizedEvent = Schema.Struct({
  seq: Schema.String,
  kind: AutoswarmStreamEventKind,
  id: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(Schema.String),
  replace: Schema.optionalKey(Schema.Boolean),
  title: Schema.optionalKey(Schema.String),
  toolKind: Schema.optionalKey(AutoswarmToolKind),
  status: Schema.optionalKey(Schema.String),
  input: Schema.optionalKey(Schema.String),
  output: Schema.optionalKey(Schema.String),
  outputDelta: Schema.optionalKey(Schema.Boolean),
  truncated: Schema.optionalKey(Schema.Boolean),
  limitBytes: Schema.optionalKey(NonNegativeInt),
  usage: Schema.optionalKey(
    Schema.Struct({
      inputTokens: Schema.optionalKey(NonNegativeInt),
      outputTokens: Schema.optionalKey(NonNegativeInt),
      cachedTokens: Schema.optionalKey(NonNegativeInt),
      costUsd: Schema.optionalKey(Schema.Number),
    }),
  ),
  /** Populated only when includeRaw=true and truncated to <= 2048 chars. */
  raw: Schema.optionalKey(Schema.String),
});
export type AutoswarmNormalizedEvent = typeof AutoswarmNormalizedEvent.Type;

export const AutoswarmStreamPage = Schema.Struct({
  available: Schema.Boolean,
  source: Schema.Literals(["events", "live", "none"]),
  events: Schema.Array(AutoswarmNormalizedEvent),
  /** Byte offset to pass as `before` for loading older events; 0 means replay boundary reached. */
  before: NonNegativeInt,
  end: NonNegativeInt,
  size: NonNegativeInt,
  captureTruncated: Schema.Boolean,
  oversizedLinesSkipped: NonNegativeInt,
  replayedBoundaryHit: Schema.Boolean,
});
export type AutoswarmStreamPage = typeof AutoswarmStreamPage.Type;

export const AutoswarmCallDetail = Schema.Struct({
  call: AutoswarmCallSummary,
  prompt: Schema.String,
  promptTruncated: Schema.Boolean,
  command: Schema.Array(Schema.String),
  returnMode: Schema.String,
  previousCall: Schema.NullOr(Schema.String),
  nativeSessionId: Schema.NullOr(Schema.String),
  nativeTransport: Schema.optionalKey(Schema.String),
  parent: Schema.NullOr(AutoswarmParentBinding),
  handle: Schema.NullOr(
    Schema.Struct({
      pid: Schema.Number,
      childPid: Schema.optionalKey(Schema.Number),
      phase: Schema.String,
      startedAt: Schema.String,
      account: Schema.String,
      nativeVersion: Schema.optionalKey(Schema.String),
      endpoint: Schema.optionalKey(Schema.String),
      diagnostic: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
  result: Schema.NullOr(
    Schema.Struct({
      outcome: Schema.Literals(["completed", "failed", "cancelled"]),
      content: Schema.String,
      contentTruncated: Schema.Boolean,
      error: Schema.NullOr(Schema.String),
      errorCode: Schema.optionalKey(Schema.String),
      exitCode: Schema.NullOr(Schema.Number),
      finishReason: Schema.NullOr(Schema.String),
      finishedAt: Schema.String,
    }),
  ),
  delivery: Schema.NullOr(
    Schema.Struct({
      state: Schema.String,
      continued: Schema.Boolean,
      at: Schema.String,
      mechanism: Schema.optionalKey(Schema.String),
      error: Schema.optionalKey(Schema.String),
    }),
  ),
  cancelledAt: Schema.NullOr(Schema.String),
  communicationError: Schema.NullOr(
    Schema.Struct({
      at: Schema.String,
      code: Schema.optionalKey(Schema.String),
      message: Schema.String,
    }),
  ),
  approvals: Schema.Array(AutoswarmApprovalSummary),
  messages: Schema.Array(AutoswarmMessageSummary),
  stream: AutoswarmStreamPage,
  warnings: Schema.Array(AutoswarmObserverWarning),
});
export type AutoswarmCallDetail = typeof AutoswarmCallDetail.Type;

export const AutoswarmListSessionsInput = Schema.Struct({});
export type AutoswarmListSessionsInput = typeof AutoswarmListSessionsInput.Type;

export const AutoswarmSubscribeSessionsInput = Schema.Struct({});
export type AutoswarmSubscribeSessionsInput = typeof AutoswarmSubscribeSessionsInput.Type;

export const AutoswarmSubscribeCountsInput = Schema.Struct({});
export type AutoswarmSubscribeCountsInput = typeof AutoswarmSubscribeCountsInput.Type;

export const AutoswarmGetCallDetailInput = Schema.Struct({
  callId: AutoswarmCallId,
  before: Schema.optionalKey(NonNegativeInt),
  maxLines: Schema.optionalKey(PositiveInt),
  includeRaw: Schema.optionalKey(Schema.Boolean),
});
export type AutoswarmGetCallDetailInput = typeof AutoswarmGetCallDetailInput.Type;

export const AutoswarmObserverErrorReason = Schema.Literals([
  "disabled",
  "home_rejected",
  "call_not_found",
  "invalid_id",
  "read_failed",
]);
export type AutoswarmObserverErrorReason = typeof AutoswarmObserverErrorReason.Type;

export class AutoswarmObserverError extends Schema.TaggedError<AutoswarmObserverError>()(
  "AutoswarmObserverError",
  {
    reason: AutoswarmObserverErrorReason,
    detail: TrimmedNonEmptyString,
    callId: Schema.optionalKey(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}
