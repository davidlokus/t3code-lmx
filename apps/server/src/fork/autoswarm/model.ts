import type {
  AutoswarmApprovalKind,
  AutoswarmApprovalSummary,
  AutoswarmCallId,
  AutoswarmCallState,
  AutoswarmCallSummary,
  AutoswarmCounts,
  AutoswarmMessageDeliveryState,
  AutoswarmMessageKind,
  AutoswarmMessageSummary,
  AutoswarmNodeState,
  AutoswarmNodeSummary,
  AutoswarmObserverWarning,
  AutoswarmParentBinding,
  AutoswarmSessionSummary,
  AutoswarmSessionsSnapshot,
  AutoswarmStateCounts,
} from "@t3tools/contracts/autoswarm";

import { canonicalizeProvider } from "./lens.ts";

export interface RawAutoswarmAgent {
  readonly agentId: string;
  readonly callId: string | null;
  readonly ownerId: string | null;
  readonly name: string | null;
  readonly title?: string;
  readonly deskController: boolean;
  readonly parent: AutoswarmParentBinding | null;
  readonly createdAt?: string;
}

export interface RawAutoswarmApproval {
  readonly requestId: string;
  readonly callId: AutoswarmCallId;
  readonly agentId: string;
  readonly kind: AutoswarmApprovalKind;
  readonly provider: string;
  readonly nativeRequestId: string | number;
  readonly nativeTurn: number;
  readonly workspace: string;
  readonly scopes: ReadonlyArray<string>;
  readonly delegateToParent: boolean;
  readonly userRequired: boolean;
  readonly pending: boolean;
  readonly createdAt: string;
  readonly summary: string;
  readonly responseFormat?: string;
  readonly responseHelp?: string;
  readonly nativeRequestPreview?: string;
  readonly decision?: AutoswarmApprovalSummary["decision"];
  readonly resolution?: AutoswarmApprovalSummary["resolution"];
  readonly replyError?: AutoswarmApprovalSummary["replyError"];
}

export interface RawAutoswarmCall {
  readonly callId: AutoswarmCallId;
  readonly agentId: string;
  readonly controllerId: string | null;
  readonly provider: string;
  readonly state: AutoswarmCallState;
  readonly model: string | null;
  readonly effort: string | null;
  readonly workspace: string;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly exitCode: number | null;
  readonly finishReason: string | null;
  readonly error: string | null;
  readonly prompt: string;
  readonly resultPreview: string | null;
  readonly nativeSessionId: string | null;
  readonly parent: AutoswarmParentBinding | null;
  readonly communicationName: string | null;
  readonly hasEventsStream: boolean;
  readonly hasLiveStream: boolean;
  readonly approvals: ReadonlyArray<RawAutoswarmApproval>;
}

export interface RawAutoswarmMessage {
  readonly messageId: string;
  readonly agentId: string;
  readonly kind: AutoswarmMessageKind;
  readonly from: string;
  readonly to: string;
  readonly content: string;
  readonly contentTruncated: boolean;
  readonly interrupt: boolean;
  readonly replyTo: string | null;
  readonly createdAt: string;
  readonly deliveryMode?: string;
  readonly deliveryState: AutoswarmMessageDeliveryState;
  readonly deliveryAt?: string;
  readonly deliveryMechanism?: string;
  readonly deliveryCallId?: string;
  readonly errorCode?: string;
  readonly error?: string;
  readonly reason?: string;
}

interface MutableNode {
  readonly id: string;
  name: string;
  peerName: string | null;
  ownerId: string | null;
  controllerId: string | null;
  readonly external: boolean;
  readonly missingOwner: boolean;
  externalBinding?: AutoswarmParentBinding;
  state: AutoswarmNodeState;
  latestCallId: AutoswarmCallId | null;
  latestState: AutoswarmCallState;
  provider: string | null;
  canonicalProvider: string | null;
  model: string | null;
  effort: string | null;
  workspace: string | null;
  updatedAt: string;
  readonly rawCalls: RawAutoswarmCall[];
  readonly approvals: AutoswarmApprovalSummary[];
  readonly children: MutableNode[];
}

const REQUEST_HEADER_RE = /##?\s*(?:My request|我的请求)[:：]?\s*/i;
const SKIP_TITLE_LINE_RE = /^(?:Files mentioned|Referenced chats|<)/i;
const PEER_SLUG_RE = /^[\w.-]+$/;
const DONE_STATES = new Set<AutoswarmNodeState>(["completed", "failed", "cancelled"]);

function extractTaskTitle(raw: string, fallback: string): string {
  const sections = raw.split(REQUEST_HEADER_RE);
  const candidateBlock = sections[sections.length - 1] ?? raw;
  for (const rawLine of candidateBlock.split(/\r?\n/)) {
    const cleaned = rawLine.replace(/^[#>\s]+/, "").trim();
    if (cleaned.length === 0 || SKIP_TITLE_LINE_RE.test(cleaned)) continue;
    return cleaned.slice(0, 60);
  }
  return fallback;
}

function previewText(text: string, maxChars = 160): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > maxChars ? `${collapsed.slice(0, maxChars)}…` : collapsed;
}

function isAssistantName(name: string | null): boolean {
  return name !== null && (name === "desk-assistant" || name.startsWith("desk-assistant."));
}

function maxTimestamp(a: string, b: string | null | undefined): string {
  if (!b) return a;
  return b > a ? b : a;
}

function flattenNodes(node: MutableNode): ReadonlyArray<MutableNode> {
  const result: MutableNode[] = [node];
  for (const child of node.children) {
    for (const descendant of flattenNodes(child)) {
      result.push(descendant);
    }
  }
  return result;
}

function toMessageSummary(raw: RawAutoswarmMessage): AutoswarmMessageSummary {
  return {
    messageId: raw.messageId,
    agentId: raw.agentId,
    kind: raw.kind,
    from: raw.from,
    to: raw.to,
    contentPreview: previewText(raw.content, 180),
    content: raw.content,
    contentTruncated: raw.contentTruncated,
    interrupt: raw.interrupt,
    replyTo: raw.replyTo,
    createdAt: raw.createdAt,
    ...(raw.deliveryMode === undefined ? {} : { deliveryMode: raw.deliveryMode }),
    deliveryState: raw.deliveryState,
    ...(raw.deliveryAt === undefined ? {} : { deliveryAt: raw.deliveryAt }),
    ...(raw.deliveryMechanism === undefined ? {} : { deliveryMechanism: raw.deliveryMechanism }),
    ...(raw.deliveryCallId === undefined ? {} : { deliveryCallId: raw.deliveryCallId }),
    ...(raw.errorCode === undefined ? {} : { errorCode: raw.errorCode }),
    ...(raw.error === undefined ? {} : { error: raw.error }),
    ...(raw.reason === undefined ? {} : { reason: raw.reason }),
  };
}

function toNodeSummary(
  node: MutableNode,
  approvalsByCallId: ReadonlyMap<string, ReadonlyArray<AutoswarmApprovalSummary>>,
  messagesByAgentId: ReadonlyMap<string, ReadonlyArray<AutoswarmMessageSummary>>,
): AutoswarmNodeSummary {
  const calls: AutoswarmCallSummary[] = node.rawCalls.map((call) => {
    const callApprovals = approvalsByCallId.get(call.callId) ?? [];
    const pendingApprovalCount = callApprovals.filter((a) => a.pending).length;
    const needsUserCount = callApprovals.filter((a) => a.needsUser).length;
    return {
      callId: call.callId,
      agentId: call.agentId,
      controllerId: call.controllerId,
      provider: call.provider,
      canonicalProvider: canonicalizeProvider(call.provider),
      state: call.state,
      model: call.model,
      effort: call.effort,
      workspace: call.workspace,
      createdAt: call.createdAt,
      startedAt: call.startedAt,
      finishedAt: call.finishedAt,
      exitCode: call.exitCode,
      finishReason: call.finishReason,
      error: call.error,
      promptPreview: previewText(call.prompt, 180),
      resultPreview: call.resultPreview,
      hasEventsStream: call.hasEventsStream,
      hasLiveStream: call.hasLiveStream,
      pendingApprovalCount,
      needsUserCount,
      totalApprovalCount: callApprovals.length,
    };
  });

  const sortedChildren = [...node.children].sort((a, b) => {
    if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
    return a.id.localeCompare(b.id);
  });

  return {
    id: node.id,
    name: node.name,
    peerName: node.peerName,
    ownerId: node.ownerId,
    controllerId: node.controllerId,
    external: node.external,
    missingOwner: node.missingOwner,
    ...(node.externalBinding === undefined ? {} : { externalBinding: node.externalBinding }),
    state: node.state,
    latestCallId: node.latestCallId,
    provider: node.provider,
    canonicalProvider: node.canonicalProvider,
    model: node.model,
    effort: node.effort,
    workspace: node.workspace,
    updatedAt: node.updatedAt,
    calls,
    pendingApprovalCount: node.approvals.filter((a) => a.pending).length,
    needsUserCount: node.approvals.filter((a) => a.needsUser).length,
    messageCount: messagesByAgentId.get(node.id)?.length ?? 0,
    children: sortedChildren.map((child) =>
      toNodeSummary(child, approvalsByCallId, messagesByAgentId),
    ),
  };
}

export function projectAutoswarmSnapshot(input: {
  readonly enabled: boolean;
  readonly homePath: string;
  readonly exists: boolean;
  readonly revision: number;
  readonly scannedAt: string;
  readonly truncated: boolean;
  readonly agents: ReadonlyArray<RawAutoswarmAgent>;
  readonly calls: ReadonlyArray<RawAutoswarmCall>;
  readonly messages: ReadonlyArray<RawAutoswarmMessage>;
  readonly warnings: ReadonlyArray<AutoswarmObserverWarning>;
}): AutoswarmSessionsSnapshot {
  const agentMap = new Map<string, RawAutoswarmAgent>();
  for (const agent of input.agents) {
    agentMap.set(agent.agentId, agent);
  }

  // Step 1: Identify single retained desk_controller and its desk-assistant children.
  const retainedDesks = input.agents.filter((agent) => agent.deskController);
  const deskControllerId = retainedDesks.length === 1 ? retainedDesks[0]?.agentId : undefined;
  const assistantIds = new Set<string>();
  if (deskControllerId !== undefined) {
    for (const agent of input.agents) {
      if (agent.ownerId === deskControllerId && isAssistantName(agent.name)) {
        assistantIds.add(agent.agentId);
      }
    }
  }

  // Step 2: Group calls by agentId and index native provider sessions for host aliasing.
  const callsByAgent = new Map<string, RawAutoswarmCall[]>();
  const aliases = new Map<string, string>();
  const nativeAgents = new Map<string, string>();

  for (const call of input.calls) {
    const id = call.agentId || call.callId;
    aliases.set(call.callId, id);
    if (!agentMap.has(id)) {
      agentMap.set(id, {
        agentId: id,
        callId: call.callId,
        ownerId: null,
        name: null,
        deskController: false,
        parent: null,
      });
    }
    const list = callsByAgent.get(id) ?? [];
    list.push(call);
    callsByAgent.set(id, list);
    if (call.nativeSessionId) {
      nativeAgents.set(`${canonicalizeProvider(call.provider)}:${call.nativeSessionId}`, id);
    }
  }

  // Step 3: Alias host controllers whose parent binding matches a managed worker's native session.
  for (const [agentId, rec] of agentMap) {
    if (rec.parent && rec.parent.host && rec.parent.sessionId) {
      const managed = nativeAgents.get(
        `${canonicalizeProvider(rec.parent.host)}:${rec.parent.sessionId}`,
      );
      if (managed !== undefined && managed !== agentId) {
        aliases.set(agentId, managed);
      }
    }
  }

  // Step 4: Finalize per-agent nodes.
  const nodes = new Map<string, MutableNode>();
  for (const [agentId, rawCalls] of callsByAgent) {
    rawCalls.sort((a, b) => {
      if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
      return a.callId.localeCompare(b.callId);
    });
    const rec = agentMap.get(agentId);
    const latest =
      (rec?.callId ? rawCalls.find((c) => c.callId === rec.callId) : undefined) ??
      rawCalls[rawCalls.length - 1]!;
    const first = rawCalls[0]!;
    const rawName =
      rec?.title || (rec?.name && !PEER_SLUG_RE.test(rec.name) ? rec.name : first.prompt);
    const displayName = extractTaskTitle(rawName, rec?.name || agentId);
    const rawOwner = rec?.ownerId ?? latest.controllerId ?? null;
    const resolvedOwner = rawOwner !== null ? (aliases.get(rawOwner) ?? rawOwner) : null;

    let updatedAt = latest.createdAt;
    for (const call of rawCalls) {
      updatedAt = maxTimestamp(updatedAt, call.finishedAt ?? call.startedAt ?? call.createdAt);
    }

    nodes.set(agentId, {
      id: agentId,
      name: displayName,
      peerName: rec?.name ?? latest.communicationName ?? null,
      ownerId: resolvedOwner,
      controllerId: latest.controllerId ?? resolvedOwner,
      external: false,
      missingOwner: false,
      state: latest.state,
      latestCallId: latest.callId,
      latestState: latest.state,
      provider: latest.provider,
      canonicalProvider: canonicalizeProvider(latest.provider),
      model: latest.model,
      effort: latest.effort,
      workspace: latest.workspace,
      updatedAt,
      rawCalls,
      approvals: [],
      children: [],
    });
  }

  // Step 5: Compute needsUser on approvals and promote node states (waiting > delegated > latest).
  const approvalsByCallId = new Map<string, AutoswarmApprovalSummary[]>();
  for (const node of nodes.values()) {
    const parentNode = node.ownerId !== null ? nodes.get(node.ownerId) : undefined;
    for (const call of node.rawCalls) {
      const list: AutoswarmApprovalSummary[] = [];
      for (const req of call.approvals) {
        const needsUser = Boolean(
          req.pending &&
          (req.userRequired ||
            !req.delegateToParent ||
            parentNode === undefined ||
            parentNode.latestState !== "running"),
        );
        const summary: AutoswarmApprovalSummary = {
          requestId: req.requestId,
          callId: req.callId,
          agentId: req.agentId,
          kind: req.kind,
          provider: req.provider,
          nativeRequestId: req.nativeRequestId,
          nativeTurn: req.nativeTurn,
          workspace: req.workspace,
          scopes: [...req.scopes],
          delegateToParent: req.delegateToParent,
          userRequired: req.userRequired,
          pending: req.pending,
          needsUser,
          createdAt: req.createdAt,
          summary: req.summary,
          ...(req.responseFormat === undefined ? {} : { responseFormat: req.responseFormat }),
          ...(req.responseHelp === undefined ? {} : { responseHelp: req.responseHelp }),
          ...(req.nativeRequestPreview === undefined
            ? {}
            : { nativeRequestPreview: req.nativeRequestPreview }),
          ...(req.decision === undefined ? {} : { decision: req.decision }),
          ...(req.resolution === undefined ? {} : { resolution: req.resolution }),
          ...(req.replyError === undefined ? {} : { replyError: req.replyError }),
        };
        list.push(summary);
        node.approvals.push(summary);
        node.updatedAt = maxTimestamp(node.updatedAt, req.createdAt);
      }
      approvalsByCallId.set(call.callId, list);
    }

    if (node.approvals.some((a) => a.needsUser)) {
      node.state = "waiting";
    } else if (node.approvals.some((a) => a.pending)) {
      node.state = "delegated";
    } else {
      node.state = node.latestState;
    }
  }

  // Index messages by agentId.
  const messagesByAgentId = new Map<string, AutoswarmMessageSummary[]>();
  for (const rawMsg of input.messages) {
    const summary = toMessageSummary(rawMsg);
    const list = messagesByAgentId.get(rawMsg.agentId) ?? [];
    list.push(summary);
    messagesByAgentId.set(rawMsg.agentId, list);
    const targetNode = nodes.get(rawMsg.agentId);
    if (targetNode !== undefined) {
      targetNode.updatedAt = maxTimestamp(targetNode.updatedAt, rawMsg.createdAt);
    }
  }
  for (const list of messagesByAgentId.values()) {
    list.sort((a, b) => {
      if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
      return a.messageId.localeCompare(b.messageId);
    });
  }

  // Step 6: Cycle detection, tree linking, assistant separation, and root session classification.
  const sessionRoots = new Map<string, MutableNode>();
  const assistantNodes: MutableNode[] = [];

  const ensureExternalRoot = (
    key: string,
    opts: {
      readonly name: string;
      readonly missingOwner: boolean;
      readonly controllerId: string | null;
      readonly binding?: AutoswarmParentBinding;
      readonly workspace: string | null;
      readonly updatedAt: string;
    },
  ): MutableNode => {
    const existing = sessionRoots.get(key);
    if (existing !== undefined) {
      existing.updatedAt = maxTimestamp(existing.updatedAt, opts.updatedAt);
      return existing;
    }
    const synthetic: MutableNode = {
      id: key,
      name: opts.name,
      peerName: null,
      ownerId: null,
      controllerId: opts.controllerId,
      external: true,
      missingOwner: opts.missingOwner,
      ...(opts.binding === undefined ? {} : { externalBinding: opts.binding }),
      state: "completed",
      latestCallId: null,
      latestState: "completed",
      provider: opts.binding?.host ?? null,
      canonicalProvider: opts.binding?.host ? canonicalizeProvider(opts.binding.host) : null,
      model: null,
      effort: null,
      workspace: opts.binding?.workspace ?? opts.workspace,
      updatedAt: opts.updatedAt,
      rawCalls: [],
      approvals: [],
      children: [],
    };
    sessionRoots.set(key, synthetic);
    return synthetic;
  };

  for (const node of nodes.values()) {
    if (assistantIds.has(node.id)) {
      assistantNodes.push(node);
      continue;
    }

    const owner = node.ownerId;
    const parent = owner !== null ? nodes.get(owner) : undefined;

    // Cycle check along ancestor owner pointers.
    let cycle = false;
    const visited = new Set<string>([node.id]);
    let cursor = parent;
    while (cursor !== undefined) {
      if (visited.has(cursor.id)) {
        cycle = true;
        break;
      }
      visited.add(cursor.id);
      cursor = cursor.ownerId !== null ? nodes.get(cursor.ownerId) : undefined;
    }

    if (parent !== undefined && !cycle) {
      parent.children.push(node);
      continue;
    }

    if (
      !cycle &&
      owner !== null &&
      (assistantIds.has(owner) || (deskControllerId !== undefined && owner === deskControllerId))
    ) {
      sessionRoots.set(node.id, node);
      continue;
    }

    const controller = owner !== null ? agentMap.get(owner) : undefined;
    const latest = node.rawCalls[node.rawCalls.length - 1];
    const binding = controller?.parent ?? latest?.parent ?? null;

    if (cycle || (owner !== null && owner.startsWith("call_") && parent === undefined)) {
      const unresolvedKey = `unresolved:${cycle ? [...visited].sort().join(":") : owner}`;
      const extRoot = ensureExternalRoot(unresolvedKey, {
        name: cycle ? "Cyclic ownership group" : `Unresolved owner (${owner ?? "unknown"})`,
        missingOwner: true,
        controllerId: owner,
        workspace: node.workspace,
        updatedAt: node.updatedAt,
      });
      extRoot.children.push(node);
    } else if (binding !== null && binding.sessionId) {
      const extKey = `external:${JSON.stringify([binding.host, binding.sessionId, binding.hostInstance ?? null])}`;
      const extRoot = ensureExternalRoot(extKey, {
        name: binding.title || `${binding.host} (${binding.sessionId.slice(0, 12)})`,
        missingOwner: false,
        controllerId: owner,
        binding,
        workspace: node.workspace,
        updatedAt: node.updatedAt,
      });
      extRoot.children.push(node);
    } else if (
      controller !== undefined &&
      controller.parent === null &&
      controller.callId === null
    ) {
      // Human CLI controller without parent binding: promote each child to a managed root session.
      sessionRoots.set(node.id, node);
    } else if (owner !== null) {
      const extKey = `external:${owner}`;
      const extRoot = ensureExternalRoot(extKey, {
        name: controller?.title || controller?.name || owner,
        missingOwner: false,
        controllerId: owner,
        workspace: node.workspace,
        updatedAt: node.updatedAt,
      });
      extRoot.children.push(node);
    } else {
      sessionRoots.set(node.id, node);
    }
  }

  // Finalize sessions with state counts, aggregated messages, pending approvals, and done flag.
  const sessions: AutoswarmSessionSummary[] = [];
  for (const [sessionId, root] of sessionRoots) {
    const members = root.external
      ? root.children.flatMap((child) => flattenNodes(child))
      : flattenNodes(root);

    let running = 0;
    let waiting = 0;
    let delegated = 0;
    let completed = 0;
    let failed = 0;
    let cancelled = 0;
    let interrupted = 0;
    let sessionUpdatedAt = root.updatedAt;

    const sessionMessages: AutoswarmMessageSummary[] = [];
    const seenMessageIds = new Set<string>();
    const pendingApprovals: AutoswarmApprovalSummary[] = [];

    for (const member of members) {
      switch (member.state) {
        case "running":
          running += 1;
          break;
        case "waiting":
          waiting += 1;
          break;
        case "delegated":
          delegated += 1;
          break;
        case "completed":
          completed += 1;
          break;
        case "failed":
          failed += 1;
          break;
        case "cancelled":
          cancelled += 1;
          break;
        case "interrupted":
          interrupted += 1;
          break;
      }
      sessionUpdatedAt = maxTimestamp(sessionUpdatedAt, member.updatedAt);

      for (const msg of messagesByAgentId.get(member.id) ?? []) {
        if (!seenMessageIds.has(msg.messageId)) {
          seenMessageIds.add(msg.messageId);
          sessionMessages.push(msg);
          sessionUpdatedAt = maxTimestamp(sessionUpdatedAt, msg.createdAt);
        }
      }
      for (const approval of member.approvals) {
        if (approval.pending) {
          pendingApprovals.push(approval);
        }
      }
    }

    if (root.external) {
      // Derive synthetic external root display state from member rollups.
      if (waiting > 0) root.state = "waiting";
      else if (delegated > 0) root.state = "delegated";
      else if (running > 0) root.state = "running";
      else if (interrupted > 0) root.state = "interrupted";
      else if (failed > 0) root.state = "failed";
      else if (cancelled > 0 && completed === 0) root.state = "cancelled";
      else root.state = "completed";
      root.updatedAt = sessionUpdatedAt;
    }

    sessionMessages.sort((a, b) => {
      if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
      return a.messageId.localeCompare(b.messageId);
    });
    pendingApprovals.sort((a, b) => {
      if (a.needsUser !== b.needsUser) return a.needsUser ? -1 : 1;
      if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
      return a.requestId.localeCompare(b.requestId);
    });

    const counts: AutoswarmStateCounts = {
      running,
      waiting,
      delegated,
      completed,
      failed,
      cancelled,
      interrupted,
      total: members.length,
    };

    const done = members.length > 0 && members.every((member) => DONE_STATES.has(member.state));

    sessions.push({
      sessionId,
      root: toNodeSummary(root, approvalsByCallId, messagesByAgentId),
      external: root.external,
      controllerId: root.controllerId,
      counts,
      updatedAt: sessionUpdatedAt,
      done,
      messages: sessionMessages,
      pendingApprovals,
    });
  }

  sessions.sort((a, b) => {
    if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
    return a.sessionId.localeCompare(b.sessionId);
  });

  assistantNodes.sort((a, b) => {
    if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
    return a.id.localeCompare(b.id);
  });

  const needsYouCount = sessions.filter((session) => session.counts.waiting > 0).length;
  const runningCount = sessions.filter(
    (session) =>
      session.counts.running > 0 || session.counts.delegated > 0 || session.counts.waiting > 0,
  ).length;

  const topCounts: AutoswarmCounts = {
    enabled: input.enabled,
    exists: input.exists,
    revision: input.revision,
    needsYou: needsYouCount,
    running: runningCount,
    total: sessions.length,
  };

  return {
    enabled: input.enabled,
    homePath: input.homePath,
    exists: input.exists,
    revision: input.revision,
    scannedAt: input.scannedAt,
    truncated: input.truncated,
    counts: topCounts,
    sessions,
    assistants: assistantNodes.map((node) =>
      toNodeSummary(node, approvalsByCallId, messagesByAgentId),
    ),
    warnings: [...input.warnings],
  };
}
