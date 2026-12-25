import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import type {
  AutoswarmApprovalSummary,
  AutoswarmCallId,
  AutoswarmCallState,
  AutoswarmCallSummary,
  AutoswarmNodeState,
  AutoswarmNodeSummary,
  AutoswarmNormalizedEvent,
  AutoswarmSessionSummary,
  AutoswarmSessionsSnapshot,
  AutoswarmToolKind,
} from "@t3tools/contracts/autoswarm";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";

import { resolveAutoswarmProviderMeta } from "./autoswarmProviders";

export type AutoswarmListTab = "needs-you" | "running" | "all";
export type AutoswarmSessionView = "stream" | "messages" | "approvals";

export interface AutoswarmSearch {
  readonly env?: string | undefined;
  readonly session?: string | undefined;
  readonly call?: string | undefined;
  readonly tab?: AutoswarmListTab | undefined;
  readonly view?: AutoswarmSessionView | undefined;
}

const CALL_ID_EXACT_PATTERN = /^call_[a-f0-9]{1,64}$/;
const CALL_ID_EMBEDDED_PATTERN = /\b(call_[a-f0-9]{8,64})\b/g;
const MAX_HUD_EXTRACTED_CALL_IDS = 10;
const MAX_PARAM_LENGTH = 200;

function sliceSearchParam(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const sliced = value.slice(
    0,
    splitsSurrogatePair(value, MAX_PARAM_LENGTH) ? MAX_PARAM_LENGTH - 1 : MAX_PARAM_LENGTH,
  );
  const trimmed = sliced.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function validateAutoswarmSearch(raw: Record<string, unknown>): AutoswarmSearch {
  const callCandidate = sliceSearchParam(raw.call);
  const call =
    callCandidate !== undefined && CALL_ID_EXACT_PATTERN.test(callCandidate)
      ? callCandidate
      : undefined;
  const tab: AutoswarmListTab | undefined =
    raw.tab === "needs-you" || raw.tab === "running" || raw.tab === "all" ? raw.tab : undefined;
  const view: AutoswarmSessionView | undefined =
    raw.view === "stream" || raw.view === "messages" || raw.view === "approvals"
      ? raw.view
      : undefined;

  return {
    env: sliceSearchParam(raw.env),
    session: sliceSearchParam(raw.session),
    call,
    tab,
    view,
  };
}

export function sessionNeedsUser(session: AutoswarmSessionSummary): boolean {
  return (
    session.counts.waiting > 0 || session.pendingApprovals.some((approval) => approval.needsUser)
  );
}

export function sessionIsActive(session: AutoswarmSessionSummary): boolean {
  return (
    session.counts.running > 0 ||
    session.counts.waiting > 0 ||
    session.counts.delegated > 0 ||
    session.pendingApprovals.length > 0
  );
}

export function defaultAutoswarmListTab(
  sessions: ReadonlyArray<AutoswarmSessionSummary>,
): AutoswarmListTab {
  if (sessions.some(sessionNeedsUser)) return "needs-you";
  if (sessions.some(sessionIsActive)) return "running";
  return "all";
}

export interface FlatAutoswarmNode {
  readonly node: AutoswarmNodeSummary;
  readonly depth: number;
}

export function flattenSessionNodes(root: AutoswarmNodeSummary): ReadonlyArray<FlatAutoswarmNode> {
  const result: FlatAutoswarmNode[] = [];
  const visited = new Set<string>();
  const visit = (node: AutoswarmNodeSummary, depth: number) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    result.push({ node, depth });
    for (const child of node.children) {
      visit(child, depth + 1);
    }
  };
  visit(root, 0);
  return result;
}

function nodeMatchesQuery(node: AutoswarmNodeSummary, normalizedQuery: string): boolean {
  const providerMeta = node.provider ? resolveAutoswarmProviderMeta(node.provider) : null;
  const fields: ReadonlyArray<string | null | undefined> = [
    node.id,
    node.name,
    node.peerName,
    node.provider,
    node.canonicalProvider,
    providerMeta?.label,
    node.model,
    node.workspace,
    node.latestCallId,
    node.externalBinding?.title,
    node.externalBinding?.host,
  ];
  if (fields.some((field) => field?.toLowerCase().includes(normalizedQuery))) {
    return true;
  }
  for (const call of node.calls) {
    const callProviderMeta = resolveAutoswarmProviderMeta(call.canonicalProvider || call.provider);
    if (
      call.callId.toLowerCase().includes(normalizedQuery) ||
      call.promptPreview.toLowerCase().includes(normalizedQuery) ||
      call.provider.toLowerCase().includes(normalizedQuery) ||
      call.canonicalProvider.toLowerCase().includes(normalizedQuery) ||
      callProviderMeta.label.toLowerCase().includes(normalizedQuery) ||
      call.model?.toLowerCase().includes(normalizedQuery) ||
      call.workspace.toLowerCase().includes(normalizedQuery)
    ) {
      return true;
    }
  }
  return false;
}

export function filterAutoswarmSessions(
  sessions: ReadonlyArray<AutoswarmSessionSummary>,
  options: { readonly tab: AutoswarmListTab; readonly query: string },
): ReadonlyArray<AutoswarmSessionSummary> {
  const normalizedQuery = options.query.trim().toLowerCase();
  return sessions.filter((session) => {
    if (options.tab === "needs-you" && !sessionNeedsUser(session)) return false;
    if (options.tab === "running" && !sessionIsActive(session)) return false;
    if (!normalizedQuery) return true;
    if (session.sessionId.toLowerCase().includes(normalizedQuery)) return true;
    return flattenSessionNodes(session.root).some(({ node }) =>
      nodeMatchesQuery(node, normalizedQuery),
    );
  });
}

export function collectSessionProviders(root: AutoswarmNodeSummary): ReadonlyArray<string> {
  const seen = new Set<string>();
  const providers: string[] = [];
  for (const { node } of flattenSessionNodes(root)) {
    const raw = node.canonicalProvider ?? node.provider;
    if (raw) {
      const canonical = resolveAutoswarmProviderMeta(raw).canonicalId;
      if (!seen.has(canonical)) {
        seen.add(canonical);
        providers.push(canonical);
      }
    }
    for (const call of node.calls) {
      const canonical = resolveAutoswarmProviderMeta(
        call.canonicalProvider || call.provider,
      ).canonicalId;
      if (!seen.has(canonical)) {
        seen.add(canonical);
        providers.push(canonical);
      }
    }
  }
  return providers;
}

export function firstInspectableCallId(node: AutoswarmNodeSummary): AutoswarmCallId | null {
  for (const { node: candidate } of flattenSessionNodes(node)) {
    if (candidate.latestCallId !== null) return candidate.latestCallId;
    const latest = candidate.calls.at(-1);
    if (latest !== undefined) return latest.callId;
  }
  return null;
}

export interface LocatedAutoswarmCall {
  readonly session: AutoswarmSessionSummary | null;
  readonly node: AutoswarmNodeSummary;
  readonly call: AutoswarmCallSummary;
}

export function findAutoswarmCallTarget(
  sessions: ReadonlyArray<AutoswarmSessionSummary>,
  assistants: ReadonlyArray<AutoswarmNodeSummary>,
  callId: string,
): LocatedAutoswarmCall | null {
  for (const session of sessions) {
    for (const { node } of flattenSessionNodes(session.root)) {
      const call = node.calls.find((candidate) => candidate.callId === callId);
      if (call !== undefined) {
        return { session, node, call };
      }
    }
  }
  for (const assistant of assistants) {
    for (const { node } of flattenSessionNodes(assistant)) {
      const call = node.calls.find((candidate) => candidate.callId === callId);
      if (call !== undefined) {
        return { session: null, node, call };
      }
    }
  }
  return null;
}

/**
 * Indexes all session and assistant nodes across a snapshot so P2P messages
 * resolve sibling peers and keep `(@peerName)` even when `call.callId === node.id`.
 */
export function buildAutoswarmParticipantNameMap(
  snapshot: Pick<AutoswarmSessionsSnapshot, "sessions" | "assistants">,
): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  const registerTree = (root: AutoswarmNodeSummary) => {
    for (const { node } of flattenSessionNodes(root)) {
      const label =
        node.peerName && node.name !== node.peerName && node.name !== `@${node.peerName}`
          ? `${node.name} (@${node.peerName})`
          : node.name;
      names.set(node.id, label);
      if (node.latestCallId !== null && !names.has(node.latestCallId)) {
        names.set(node.latestCallId, label);
      }
      for (const call of node.calls) {
        if (!names.has(call.callId)) {
          names.set(call.callId, label);
        }
      }
    }
  };
  for (const session of snapshot.sessions) {
    registerTree(session.root);
  }
  for (const assistant of snapshot.assistants) {
    registerTree(assistant);
  }
  return names;
}

export type AutoswarmDisplayBlock =
  | {
      readonly kind: "message" | "thought" | "user";
      readonly key: string;
      readonly id: string | undefined;
      readonly text: string;
      readonly raw: string | undefined;
    }
  | {
      readonly kind: "tool";
      readonly key: string;
      readonly id: string | undefined;
      readonly title: string;
      readonly toolKind: AutoswarmToolKind;
      readonly status: string | undefined;
      readonly input: string | undefined;
      readonly output: string | undefined;
      readonly truncated: boolean;
      readonly raw: string | undefined;
    }
  | {
      readonly kind: "plan";
      readonly key: string;
      readonly text: string;
      readonly raw: string | undefined;
    }
  | {
      readonly kind: "usage";
      readonly key: string;
      readonly inputTokens: number | undefined;
      readonly outputTokens: number | undefined;
      readonly cachedTokens: number | undefined;
      readonly costUsd: number | undefined;
    }
  | {
      readonly kind: "turn";
      readonly key: string;
      readonly status: string | undefined;
      readonly text: string | undefined;
    }
  | {
      readonly kind: "error" | "notice";
      readonly key: string;
      readonly text: string;
      readonly limitBytes: number | undefined;
      readonly raw: string | undefined;
    };

/**
 * Collapses delta stream events (`message`/`thought` chunks and repeated `tool` updates)
 * into clean display blocks while preserving chronological order.
 */
export function foldAutoswarmStreamEvents(
  events: ReadonlyArray<AutoswarmNormalizedEvent>,
): ReadonlyArray<AutoswarmDisplayBlock> {
  const blocks: AutoswarmDisplayBlock[] = [];
  const toolIndexById = new Map<string, number>();
  let finalizedBlockIndex = -1;

  for (const event of events) {
    if (event.kind === "message" || event.kind === "thought") {
      const text = event.text ?? "";
      const previous = blocks.at(-1);
      const canMergeWithPrevious =
        previous !== undefined &&
        previous.kind === event.kind &&
        (event.id === undefined
          ? previous.id === undefined && finalizedBlockIndex !== blocks.length - 1
          : previous.id === event.id);

      if (canMergeWithPrevious) {
        blocks[blocks.length - 1] = {
          ...previous,
          text: event.replace === true ? text : `${previous.text}${text}`,
          raw: event.raw ?? previous.raw,
        };
        if (event.id === undefined && event.replace === true) {
          finalizedBlockIndex = blocks.length - 1;
        }
      } else if (text.length > 0 || event.raw !== undefined) {
        blocks.push({
          kind: event.kind,
          key: `${event.kind}:${event.seq}`,
          id: event.id,
          text,
          raw: event.raw,
        });
        if (event.id === undefined && event.replace === true) {
          finalizedBlockIndex = blocks.length - 1;
        }
      }
      continue;
    }

    if (event.kind === "user") {
      const text = event.text ?? "";
      if (text.length > 0 || event.raw !== undefined) {
        blocks.push({
          kind: "user",
          key: `user:${event.seq}`,
          id: event.id,
          text,
          raw: event.raw,
        });
      }
      continue;
    }

    if (event.kind === "tool") {
      const existingIndex = event.id !== undefined ? toolIndexById.get(event.id) : undefined;
      if (existingIndex !== undefined) {
        const existing = blocks[existingIndex];
        if (existing?.kind === "tool") {
          const nextOutput =
            event.output === undefined
              ? existing.output
              : event.outputDelta === true && existing.output !== undefined
                ? `${existing.output}${event.output}`
                : event.output;
          blocks[existingIndex] = {
            ...existing,
            title: event.title || existing.title,
            toolKind: event.toolKind ?? existing.toolKind,
            status: event.status ?? existing.status,
            input: event.input ?? existing.input,
            output: nextOutput,
            truncated: existing.truncated || event.truncated === true,
            raw: event.raw ?? existing.raw,
          };
          continue;
        }
      }
      const index = blocks.length;
      if (event.id !== undefined) {
        toolIndexById.set(event.id, index);
      }
      blocks.push({
        kind: "tool",
        key: `tool:${event.seq}`,
        id: event.id,
        title: event.title ?? event.id ?? "",
        toolKind: event.toolKind ?? "other",
        status: event.status,
        input: event.input,
        output: event.output,
        truncated: event.truncated === true,
        raw: event.raw,
      });
      continue;
    }

    if (event.kind === "plan") {
      if (event.text) {
        blocks.push({
          kind: "plan",
          key: `plan:${event.seq}`,
          text: event.text,
          raw: event.raw,
        });
      }
      continue;
    }

    if (event.kind === "usage") {
      if (event.usage !== undefined) {
        blocks.push({
          kind: "usage",
          key: `usage:${event.seq}`,
          inputTokens: event.usage.inputTokens,
          outputTokens: event.usage.outputTokens,
          cachedTokens: event.usage.cachedTokens,
          costUsd: event.usage.costUsd,
        });
      }
      continue;
    }

    if (event.kind === "turn") {
      toolIndexById.clear();
      blocks.push({
        kind: "turn",
        key: `turn:${event.seq}`,
        status: event.status,
        text: event.text,
      });
      continue;
    }

    const text = event.text ?? event.title ?? "";
    if (text.length > 0 || event.raw !== undefined) {
      blocks.push({
        kind: event.kind,
        key: `${event.kind}:${event.seq}`,
        text,
        limitBytes: event.limitBytes,
        raw: event.raw,
      });
    }
  }

  return blocks;
}

export function mergeOlderStreamEvents(
  olderEvents: ReadonlyArray<AutoswarmNormalizedEvent>,
  existingEvents: ReadonlyArray<AutoswarmNormalizedEvent>,
): ReadonlyArray<AutoswarmNormalizedEvent> {
  if (olderEvents.length === 0) return existingEvents;
  const seen = new Set(existingEvents.map((event) => event.seq));
  const prepended = olderEvents.filter((event) => !seen.has(event.seq));
  return prepended.length === 0 ? existingEvents : [...prepended, ...existingEvents];
}

export interface AutoswarmApprovalCliHints {
  readonly allowCommand: string;
  readonly denyCommand?: string;
}

export function buildApprovalCliCommands(
  approval: Pick<AutoswarmApprovalSummary, "requestId" | "kind" | "scopes">,
): AutoswarmApprovalCliHints {
  if (approval.kind === "interaction_required") {
    return {
      allowCommand: `autoswarm answer ${approval.requestId} --json '{}'`,
    };
  }
  const preferredScope = approval.scopes[0];
  const scopeFlag =
    preferredScope && /^[a-zA-Z0-9._:-]+$/.test(preferredScope) ? ` --scope ${preferredScope}` : "";
  return {
    allowCommand: `autoswarm approve ${approval.requestId} --allow${scopeFlag}`,
    denyCommand: `autoswarm approve ${approval.requestId} --deny`,
  };
}

function collectCallIdsFromText(text: string, seen: Set<string>, out: AutoswarmCallId[]): void {
  if (out.length >= MAX_HUD_EXTRACTED_CALL_IDS || !text.includes("call_")) return;
  for (const match of text.matchAll(CALL_ID_EMBEDDED_PATTERN)) {
    const id = match[1];
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id as AutoswarmCallId);
    if (out.length >= MAX_HUD_EXTRACTED_CALL_IDS) return;
  }
}

function collectCallIdsFromUnknown(
  value: unknown,
  seen: Set<string>,
  out: AutoswarmCallId[],
  depth = 0,
): void {
  if (
    out.length >= MAX_HUD_EXTRACTED_CALL_IDS ||
    value === null ||
    value === undefined ||
    depth > 3
  )
    return;
  if (typeof value === "string") {
    collectCallIdsFromText(value, seen, out);
    return;
  }
  if (Array.isArray(value)) {
    for (let index = value.length - 1; index >= 0; index -= 1) {
      collectCallIdsFromUnknown(value[index], seen, out, depth + 1);
      if (out.length >= MAX_HUD_EXTRACTED_CALL_IDS) return;
    }
    return;
  }
  if (typeof value === "object") {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collectCallIdsFromUnknown(entry, seen, out, depth + 1);
      if (out.length >= MAX_HUD_EXTRACTED_CALL_IDS) return;
    }
  }
}

/**
 * Extracts up to 10 unique `call_<hex>` references from a thread's projection
 * (messages, shell/tool items, and native subagents), newest-first.
 */
export function extractAutoSwarmCallIdsFromProjection(
  projection: Pick<ThreadStructure, "messages" | "turnItems" | "subagents"> | null | undefined,
): ReadonlyArray<AutoswarmCallId> {
  if (!projection) return [];
  const seen = new Set<string>();
  const out: AutoswarmCallId[] = [];

  for (let index = projection.turnItems.length - 1; index >= 0; index -= 1) {
    const item = projection.turnItems[index]!;
    if (item.title) collectCallIdsFromText(item.title, seen, out);
    switch (item.type) {
      case "command_execution":
        if (item.output) collectCallIdsFromText(item.output, seen, out);
        collectCallIdsFromText(item.input, seen, out);
        break;
      case "dynamic_tool":
        collectCallIdsFromUnknown(item.output, seen, out);
        collectCallIdsFromUnknown(item.input, seen, out);
        break;
      case "subagent":
        if (item.result) collectCallIdsFromText(item.result, seen, out);
        if (item.progress) collectCallIdsFromText(item.progress, seen, out);
        collectCallIdsFromText(item.prompt, seen, out);
        break;
      case "system_notice":
        collectCallIdsFromText(item.message, seen, out);
        break;
      case "notification":
        if (item.detail) collectCallIdsFromText(item.detail, seen, out);
        break;
      default:
        break;
    }
    if (out.length >= MAX_HUD_EXTRACTED_CALL_IDS) return out;
  }

  for (let index = projection.messages.length - 1; index >= 0; index -= 1) {
    const message = projection.messages[index]!;
    collectCallIdsFromText(message.text, seen, out);
    if (out.length >= MAX_HUD_EXTRACTED_CALL_IDS) return out;
  }

  for (let index = projection.subagents.length - 1; index >= 0; index -= 1) {
    const subagent = projection.subagents[index]!;
    if (subagent.result) collectCallIdsFromText(subagent.result, seen, out);
    if (subagent.progress) collectCallIdsFromText(subagent.progress, seen, out);
    if (subagent.title) collectCallIdsFromText(subagent.title, seen, out);
    if (out.length >= MAX_HUD_EXTRACTED_CALL_IDS) return out;
  }

  return out;
}

export type AutoswarmStatusBadgeVariant = "info" | "warning" | "success" | "error" | "secondary";

export function autoswarmStateBadgeVariant(
  state: AutoswarmNodeState | AutoswarmCallState,
): AutoswarmStatusBadgeVariant {
  switch (state) {
    case "running":
      return "info";
    case "waiting":
    case "delegated":
      return "warning";
    case "completed":
      return "success";
    case "failed":
      return "error";
    case "cancelled":
    case "interrupted":
      return "secondary";
  }
}

export function autoswarmStateDotClass(state: AutoswarmNodeState | AutoswarmCallState): string {
  switch (state) {
    case "running":
      return "bg-info";
    case "waiting":
    case "delegated":
      return "bg-warning";
    case "completed":
      return "bg-success";
    case "failed":
      return "bg-error";
    case "cancelled":
    case "interrupted":
      return "bg-muted-foreground/60";
  }
}

export function formatAutoswarmDuration(
  startedAt: string | null | undefined,
  finishedAt: string | null | undefined,
  nowMs: number,
): string | null {
  if (!startedAt) return null;
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs)) return null;
  const endMs = finishedAt ? Date.parse(finishedAt) : nowMs;
  if (!Number.isFinite(endMs)) return null;
  const diffMs = Math.max(0, endMs - startMs);
  if (diffMs < 1_000) return "<1s";
  const totalSeconds = Math.floor(diffMs / 1_000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

export function formatAutoswarmBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
