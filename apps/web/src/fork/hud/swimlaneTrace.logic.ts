import type {
  ThreadStructure,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import type { NodeId, ProviderTurnId } from "@t3tools/contracts/baseSchemas";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { mSource, msg } from "gt-react";

import { type MessageResolver } from "~/i18n/messages";

export type SwimlaneAccent = "neutral" | "info" | "guest" | "warning" | "success" | "primary";
export type SwimlaneBlockKind =
  | "thinking"
  | "tool"
  | "waiting"
  | "failed"
  | "response"
  | "subagent";

export interface SwimlaneBlockTarget {
  readonly kind: "subagent" | "message" | "timeline_row" | "none";
  readonly id: string;
}

export interface SwimlaneRawBlock {
  readonly id: string;
  readonly laneId: string;
  readonly kind: SwimlaneBlockKind;
  readonly toolKey: string | null;
  readonly label: string;
  readonly fullTitle: string;
  readonly summary: string | null;
  readonly startMs: number;
  readonly endMs: number;
  readonly leftPercent: number;
  readonly widthPercent: number;
  readonly durationMs: number;
  readonly tokens: number | null;
  readonly costUsd: number | null;
  readonly isActive: boolean;
  readonly target: SwimlaneBlockTarget;
  readonly clusterCount?: number;
  readonly clusterMemberIds?: ReadonlyArray<string>;
  readonly clusterToolCounts?: ReadonlyArray<{ readonly key: string; readonly count: number }>;
}

export interface SwimlaneRawLane {
  readonly id: string;
  readonly label: string;
  readonly sublabel: string | null;
  readonly isMain: boolean;
  readonly accent: SwimlaneAccent;
  readonly subagentId: NodeId | null;
  readonly blocks: ReadonlyArray<SwimlaneRawBlock>;
}

export interface SwimlaneRawConnector {
  readonly id: string;
  readonly kind: "fork" | "join";
  readonly xPercent: number;
  readonly fromLaneIndex: number;
  readonly toLaneIndex: number;
  readonly accent: SwimlaneAccent;
}

export interface SwimlaneRawGap {
  readonly id: string;
  readonly xPercent: number;
  readonly durationMs: number;
}

export interface SwimlaneRawTick {
  readonly id: string;
  readonly xPercent: number;
  readonly offsetMs: number;
}

export interface SwimlaneTurnChoice {
  readonly id: string;
  readonly kind: "latest" | "all" | "turn";
  readonly ordinal: number | null;
}

export interface SwimlaneTraceData {
  readonly lanes: ReadonlyArray<SwimlaneRawLane>;
  readonly connectors: ReadonlyArray<SwimlaneRawConnector>;
  readonly gaps: ReadonlyArray<SwimlaneRawGap>;
  readonly ticks: ReadonlyArray<SwimlaneRawTick>;
  readonly totalDurationMs: number | null;
  readonly turnChoices: ReadonlyArray<SwimlaneTurnChoice>;
  readonly effectiveTurnId: string;
  readonly overflowSubagentCount: number;
  readonly hasTimedData: boolean;
}

type TraceProjection = Pick<
  ThreadStructure,
  "thread" | "providerTurns" | "turnItems" | "subagents" | "runs"
>;

type ToolItem = Extract<
  ThreadStructureTurnItem,
  {
    readonly type:
      | "command_execution"
      | "file_change"
      | "file_search"
      | "web_search"
      | "dynamic_tool";
  }
>;

const SUBAGENT_ACCENTS: ReadonlyArray<Exclude<SwimlaneAccent, "neutral">> = [
  "info",
  "guest",
  "warning",
  "success",
  "primary",
];

const MAX_SWIMLANE_SUBAGENTS = 10;
const MIN_GAP_COMPRESS_MS = 4_000;
const GAP_COMPRESS_RATIO = 0.25;
const GAP_VISUAL_FRACTION = 0.045;
const MIN_BLOCK_WIDTH_PERCENT = 1.6;
const MIN_WAITING_MS = 150;
const SUMMARY_MAX_LENGTH = 160;

function isToolItem(item: ThreadStructureTurnItem): item is ToolItem {
  return (
    item.type === "command_execution" ||
    item.type === "file_change" ||
    item.type === "file_search" ||
    item.type === "web_search" ||
    item.type === "dynamic_tool"
  );
}

function toMs(value: DateTime.Utc | null | undefined): number | null {
  return value == null ? null : DateTime.toEpochMillis(value);
}

function clampSummary(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value.trim().replace(/\s+/gu, " ");
  if (cleaned.length === 0) return null;
  return cleaned.length > SUMMARY_MAX_LENGTH
    ? `${cleaned.slice(0, SUMMARY_MAX_LENGTH - 1)}…`
    : cleaned;
}

function shortBasename(filePath: string): string {
  const trimmed = filePath.trim();
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return slash >= 0 && slash < trimmed.length - 1 ? trimmed.slice(slash + 1) : trimmed;
}

function dynamicToolSummary(input: unknown): string | null {
  if (typeof input === "string") return clampSummary(input);
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  for (const key of [
    "path",
    "file_path",
    "filePath",
    "command",
    "query",
    "pattern",
    "url",
    "name",
  ]) {
    const candidate = record[key];
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return clampSummary(candidate);
    }
  }
  return null;
}

function toolFailed(item: ToolItem): boolean {
  return (
    item.status === "failed" ||
    (item.type === "command_execution" &&
      ((item.exitCode !== undefined && item.exitCode !== 0) ||
        item.outputIndicatesFailure === true))
  );
}

function describeTool(
  item: ToolItem,
  resolve: MessageResolver,
): {
  readonly toolKey: string;
  readonly label: string;
  readonly fullTitle: string;
  readonly summary: string | null;
} {
  const customTitle = item.title?.trim() || null;
  switch (item.type) {
    case "command_execution": {
      const cmd = clampSummary(item.input);
      const firstToken = cmd?.split(" ")[0] ?? null;
      const shellLabel = resolve(msg({ context: "HUD tool activity chip" })`Shell`);
      return {
        toolKey: "command_execution",
        label: customTitle ?? firstToken ?? shellLabel,
        fullTitle: customTitle ?? shellLabel,
        summary: cmd,
      };
    }
    case "file_change": {
      const base = shortBasename(item.fileName);
      const counts =
        item.additions !== undefined || item.deletions !== undefined
          ? ` (+${item.additions ?? 0} -${item.deletions ?? 0})`
          : "";
      return {
        toolKey: "file_change",
        label: customTitle ?? base,
        fullTitle: customTitle ?? base,
        summary: clampSummary(`${item.fileName}${counts}`),
      };
    }
    case "file_search": {
      const searchLabel = resolve(msg({ context: "HUD tool activity chip" })`Search`);
      return {
        toolKey: "file_search",
        label: customTitle ?? searchLabel,
        fullTitle: customTitle ?? searchLabel,
        summary: clampSummary(item.pattern),
      };
    }
    case "web_search": {
      const webLabel = resolve(msg({ context: "HUD tool activity chip" })`Web`);
      return {
        toolKey: "web_search",
        label: customTitle ?? webLabel,
        fullTitle: customTitle ?? webLabel,
        summary: clampSummary(item.patterns?.join(", ")),
      };
    }
    case "dynamic_tool": {
      const rawName = item.toolName?.trim() || "dynamic_tool";
      const display = customTitle ?? rawName;
      return {
        toolKey: rawName.toLowerCase(),
        label: display,
        fullTitle: display,
        summary: dynamicToolSummary(item.input),
      };
    }
  }
}

function subagentCanonicalKey(agent: OrchestrationV2Subagent): string {
  if (agent.remoteChild !== undefined) {
    return `remote:${JSON.stringify([agent.remoteChild.environmentId, agent.remoteChild.threadId])}`;
  }
  return agent.childThreadId === null ? `agent:${agent.id}` : `child:${agent.childThreadId}`;
}

function dedupeSubagents(
  subagents: ReadonlyArray<OrchestrationV2Subagent>,
): ReadonlyArray<OrchestrationV2Subagent> {
  const byKey = new Map<string, OrchestrationV2Subagent>();
  for (const agent of subagents) {
    const key = subagentCanonicalKey(agent);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, agent);
      continue;
    }
    const replace =
      Number(isOrchestrationV2WorkActive(agent.status)) >
        Number(isOrchestrationV2WorkActive(existing.status)) ||
      DateTime.toEpochMillis(agent.updatedAt) > DateTime.toEpochMillis(existing.updatedAt);
    const [chosen, other] = replace ? [agent, existing] : [existing, agent];
    byKey.set(key, chosen.usage === undefined ? { ...chosen, usage: other.usage } : chosen);
  }
  return [...byKey.values()];
}

function subagentTotalTokens(agent: OrchestrationV2Subagent): number | null {
  const usage = agent.usage;
  if (!usage) return null;
  if (typeof usage.totalTokens === "number" && Number.isFinite(usage.totalTokens)) {
    return usage.totalTokens;
  }
  if (
    typeof usage.inputTokens === "number" &&
    Number.isFinite(usage.inputTokens) &&
    typeof usage.outputTokens === "number" &&
    Number.isFinite(usage.outputTokens)
  ) {
    return usage.inputTokens + usage.outputTokens;
  }
  return null;
}

type Interval = [startMs: number, endMs: number];

function mergeIntervals(intervals: ReadonlyArray<Interval>): Array<Interval> {
  if (intervals.length === 0) return [];
  const sorted = intervals
    .filter(([start, end]) => Number.isFinite(start) && Number.isFinite(end) && end >= start)
    .map(([start, end]): Interval => [start, end])
    .sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  const merged: Array<Interval> = [];
  for (const interval of sorted) {
    const previous = merged.at(-1);
    if (previous && interval[0] <= previous[1]) {
      previous[1] = Math.max(previous[1], interval[1]);
    } else {
      merged.push(interval);
    }
  }
  return merged;
}

function subtractIntervals(
  targets: ReadonlyArray<Interval>,
  busy: ReadonlyArray<Interval>,
): Array<Interval> {
  const result: Array<Interval> = [];
  for (const [targetStart, targetEnd] of targets) {
    let cursor = targetStart;
    for (const [busyStart, busyEnd] of busy) {
      if (busyEnd <= cursor) continue;
      if (busyStart >= targetEnd) break;
      if (busyStart > cursor) {
        result.push([cursor, busyStart]);
      }
      cursor = Math.max(cursor, busyEnd);
      if (cursor >= targetEnd) break;
    }
    if (cursor < targetEnd) {
      result.push([cursor, targetEnd]);
    }
  }
  return result;
}

interface AxisSegment {
  readonly startMs: number;
  readonly endMs: number;
  readonly visualStart: number;
  readonly visualEnd: number;
  readonly compressed: boolean;
}

function buildCompressedAxis(
  intervals: ReadonlyArray<Interval>,
  originMs: number,
  endMs: number,
): {
  readonly mapX: (ms: number) => number;
  readonly gaps: ReadonlyArray<SwimlaneRawGap>;
  readonly ticks: ReadonlyArray<SwimlaneRawTick>;
} {
  const totalSpanMs = Math.max(1, endMs - originMs);
  const merged = mergeIntervals(intervals);
  const activeTotalMs = merged.reduce((sum, [start, end]) => sum + Math.max(1, end - start), 0);
  const thresholdMs = Math.max(MIN_GAP_COMPRESS_MS, activeTotalMs * GAP_COMPRESS_RATIO);
  const gapVisualSize = Math.max(activeTotalMs * GAP_VISUAL_FRACTION, 1);

  const segments: Array<AxisSegment> = [];
  let cursorMs = originMs;
  let visualCursor = 0;

  for (const [start, end] of merged) {
    const clampedStart = Math.max(originMs, Math.min(endMs, start));
    const clampedEnd = Math.max(clampedStart, Math.min(endMs, end));
    if (clampedStart > cursorMs) {
      const gapMs = clampedStart - cursorMs;
      const shouldCompress = totalSpanMs > MIN_GAP_COMPRESS_MS && gapMs > thresholdMs;
      const visualLen = shouldCompress ? gapVisualSize : gapMs;
      segments.push({
        startMs: cursorMs,
        endMs: clampedStart,
        visualStart: visualCursor,
        visualEnd: visualCursor + visualLen,
        compressed: shouldCompress,
      });
      visualCursor += visualLen;
    }
    if (clampedEnd > clampedStart) {
      const activeLen = clampedEnd - clampedStart;
      segments.push({
        startMs: clampedStart,
        endMs: clampedEnd,
        visualStart: visualCursor,
        visualEnd: visualCursor + activeLen,
        compressed: false,
      });
      visualCursor += activeLen;
    }
    cursorMs = Math.max(cursorMs, clampedEnd);
  }
  if (cursorMs < endMs) {
    const tailLen = endMs - cursorMs;
    segments.push({
      startMs: cursorMs,
      endMs,
      visualStart: visualCursor,
      visualEnd: visualCursor + tailLen,
      compressed: false,
    });
    visualCursor += tailLen;
  }

  const totalVisual = Math.max(1, visualCursor);
  const mapX = (ms: number): number => {
    if (ms <= originMs) return 0;
    if (ms >= endMs) return 100;
    for (const seg of segments) {
      if (ms <= seg.endMs) {
        const span = Math.max(1, seg.endMs - seg.startMs);
        const ratio = Math.max(0, Math.min(1, (ms - seg.startMs) / span));
        const visual = seg.visualStart + ratio * (seg.visualEnd - seg.visualStart);
        return (visual / totalVisual) * 100;
      }
    }
    return 100;
  };

  const gaps: Array<SwimlaneRawGap> = [];
  segments.forEach((seg, index) => {
    if (!seg.compressed) return;
    const midVisual = (seg.visualStart + seg.visualEnd) / 2;
    gaps.push({
      id: `gap-${index}`,
      xPercent: (midVisual / totalVisual) * 100,
      durationMs: seg.endMs - seg.startMs,
    });
  });

  const ticks: Array<SwimlaneRawTick> = [{ id: "tick-0", xPercent: 0, offsetMs: 0 }];
  const tickCount = 3;
  for (let step = 1; step < tickCount; step++) {
    const targetVisual = (totalVisual * step) / tickCount;
    const owner = segments.find(
      (seg) => targetVisual >= seg.visualStart && targetVisual <= seg.visualEnd,
    );
    if (!owner || owner.compressed) continue;
    const segVisual = Math.max(1, owner.visualEnd - owner.visualStart);
    const ratio = (targetVisual - owner.visualStart) / segVisual;
    const ms = owner.startMs + ratio * (owner.endMs - owner.startMs);
    const xPercent = (targetVisual / totalVisual) * 100;
    const previous = ticks.at(-1);
    if (previous && xPercent - previous.xPercent < 14) continue;
    ticks.push({
      id: `tick-${step}`,
      xPercent,
      offsetMs: Math.max(0, Math.round(ms - originMs)),
    });
  }
  const endOffsetMs = Math.max(0, Math.round(endMs - originMs));
  const lastTick = ticks.at(-1);
  if (!lastTick || 100 - lastTick.xPercent >= 12) {
    ticks.push({ id: "tick-end", xPercent: 100, offsetMs: endOffsetMs });
  }

  return { mapX, gaps, ticks };
}

function resolveItemBounds(
  item: ThreadStructureTurnItem,
  nowMs: number,
): { readonly startMs: number; readonly endMs: number; readonly isActive: boolean } | null {
  const start = toMs(item.startedAt);
  if (start === null) return null;
  const completed = toMs(item.completedAt);
  const isActive = completed === null && isOrchestrationV2WorkActive(item.status);
  const updated = "updatedAt" in item ? toMs(item.updatedAt) : null;
  const rawEnd = completed ?? (isActive && Number.isFinite(nowMs) ? nowMs : (updated ?? start));
  return { startMs: start, endMs: Math.max(start, rawEnd), isActive };
}

function orderTurns(turns: ReadonlyArray<OrchestrationV2ProviderTurn>) {
  return turns
    .filter((turn) => !turn.promptDropped)
    .toSorted((left, right) => {
      if (left.providerThreadId === right.providerThreadId) {
        return left.ordinal - right.ordinal;
      }
      const leftAt = toMs(left.startedAt ?? left.completedAt) ?? -Infinity;
      const rightAt = toMs(right.startedAt ?? right.completedAt) ?? -Infinity;
      return leftAt - rightAt;
    });
}

function makeUnplacedBlock(
  item: ThreadStructureTurnItem,
  laneId: string,
  nowMs: number,
  resolve: MessageResolver,
): Omit<SwimlaneRawBlock, "leftPercent" | "widthPercent"> | null {
  if (item.type === "reasoning") {
    const bounds = resolveItemBounds(item, nowMs);
    if (!bounds) return null;
    const thinkingLabel = resolve(msg({ context: "swimlane trace block label" })`Thinking`);
    return {
      id: item.id,
      laneId,
      kind: "thinking",
      toolKey: null,
      label: thinkingLabel,
      fullTitle: item.title?.trim() || thinkingLabel,
      summary: null,
      startMs: bounds.startMs,
      endMs: bounds.endMs,
      durationMs: Math.max(0, bounds.endMs - bounds.startMs),
      tokens: null,
      costUsd: null,
      isActive: bounds.isActive,
      target: { kind: "timeline_row", id: item.id },
    };
  }
  if (item.type === "assistant_message") {
    const bounds = resolveItemBounds(item, nowMs);
    if (!bounds) return null;
    return {
      id: item.id,
      laneId,
      kind: "response",
      toolKey: null,
      label: resolve(msg({ context: "swimlane trace block label" })`Reply`),
      fullTitle:
        item.title?.trim() ||
        resolve(msg({ context: "swimlane trace block title" })`Assistant response`),
      summary: null,
      startMs: bounds.startMs,
      endMs: bounds.endMs,
      durationMs: Math.max(0, bounds.endMs - bounds.startMs),
      tokens: null,
      costUsd: null,
      isActive: bounds.isActive || item.streaming,
      target: { kind: "message", id: item.messageId },
    };
  }
  if (isToolItem(item) && item.toolNonExecutionKind === undefined) {
    const bounds = resolveItemBounds(item, nowMs);
    if (!bounds) return null;
    const info = describeTool(item, resolve);
    const failed = toolFailed(item);
    const waiting = !failed && item.status === "waiting";
    return {
      id: item.id,
      laneId,
      kind: failed ? "failed" : waiting ? "waiting" : "tool",
      toolKey: info.toolKey,
      label: info.label,
      fullTitle: info.fullTitle,
      summary: info.summary,
      startMs: bounds.startMs,
      endMs: bounds.endMs,
      durationMs: Math.max(0, bounds.endMs - bounds.startMs),
      tokens: null,
      costUsd: null,
      isActive: bounds.isActive,
      target: { kind: "timeline_row", id: item.id },
    };
  }
  return null;
}

export function hasSwimlaneTimedData(projection: TraceProjection | null | undefined): boolean {
  if (!projection) return false;
  for (const agent of projection.subagents) {
    if (agent.startedAt !== null) return true;
  }
  for (const item of projection.turnItems) {
    if (item.startedAt === null) continue;
    if (item.type === "reasoning" || item.type === "assistant_message") return true;
    if (isToolItem(item) && item.toolNonExecutionKind === undefined) return true;
  }
  return false;
}

export function hasActiveSwimlaneSpan(projection: TraceProjection | null | undefined): boolean {
  if (!projection) return false;
  if (projection.providerTurns.some((turn) => turn.status === "running")) return true;
  if (
    projection.subagents.some(
      (agent) => agent.startedAt !== null && isOrchestrationV2WorkActive(agent.status),
    )
  ) {
    return true;
  }
  return projection.turnItems.some(
    (item) =>
      item.startedAt !== null &&
      item.completedAt === null &&
      isOrchestrationV2WorkActive(item.status) &&
      (item.type === "reasoning" ||
        item.type === "assistant_message" ||
        (isToolItem(item) && item.toolNonExecutionKind === undefined)),
  );
}

export function deriveSwimlaneTrace(input: {
  readonly projection: TraceProjection | null | undefined;
  readonly nowMs: number;
  readonly selectedTurnId?: string;
  readonly resolve?: MessageResolver;
}): SwimlaneTraceData {
  const { projection, nowMs } = input;
  const resolve = input.resolve ?? mSource;
  const requestedTurnId = input.selectedTurnId ?? "latest";
  if (!projection) {
    return {
      lanes: [],
      connectors: [],
      gaps: [],
      ticks: [],
      totalDurationMs: null,
      turnChoices: [],
      effectiveTurnId: "all",
      overflowSubagentCount: 0,
      hasTimedData: false,
    };
  }

  const orderedTurns = orderTurns(projection.providerTurns);
  const turnChoices: Array<SwimlaneTurnChoice> =
    orderedTurns.length > 1
      ? [
          { id: "latest", kind: "latest", ordinal: null },
          { id: "all", kind: "all", ordinal: null },
          ...orderedTurns.map((turn, index) => ({
            id: turn.id,
            kind: "turn" as const,
            ordinal: index + 1,
          })),
        ]
      : orderedTurns.length === 1
        ? [{ id: "all", kind: "all", ordinal: null }]
        : [];

  const validChoiceIds = new Set(turnChoices.map((choice) => choice.id));
  const effectiveTurnId =
    turnChoices.length === 0
      ? "all"
      : validChoiceIds.has(requestedTurnId)
        ? requestedTurnId
        : turnChoices[0]!.id;

  let scopedTurn: OrchestrationV2ProviderTurn | null = null;
  if (effectiveTurnId === "latest" && orderedTurns.length > 0) {
    scopedTurn = orderedTurns.at(-1) ?? null;
  } else if (effectiveTurnId !== "all") {
    scopedTurn = orderedTurns.find((turn) => turn.id === effectiveTurnId) ?? null;
  }

  const scopedTurnId: ProviderTurnId | null = scopedTurn?.id ?? null;
  const scopedItems =
    scopedTurnId === null
      ? projection.turnItems
      : projection.turnItems.filter((item) => item.providerTurnId === scopedTurnId);

  const subagentItemTurnIds = new Map<NodeId, Set<ProviderTurnId>>();
  for (const item of projection.turnItems) {
    if (item.type === "subagent" && item.providerTurnId !== null) {
      let set = subagentItemTurnIds.get(item.subagentId);
      if (!set) {
        set = new Set();
        subagentItemTurnIds.set(item.subagentId, set);
      }
      set.add(item.providerTurnId);
    }
  }

  const scopedRunIds = new Set(
    scopedItems.map((item) => item.runId).filter((runId) => runId !== null),
  );
  const turnStartMs = scopedTurn ? toMs(scopedTurn.startedAt) : null;
  const turnEndMs = scopedTurn
    ? (toMs(scopedTurn.completedAt) ??
      (scopedTurn.status === "running" && Number.isFinite(nowMs) ? nowMs : null))
    : null;

  const dedupedSubagents = dedupeSubagents(projection.subagents);
  const matchingSubagents = dedupedSubagents.filter((agent) => {
    if (scopedTurnId === null) return true;
    if (subagentItemTurnIds.get(agent.id)?.has(scopedTurnId)) return true;
    if (agent.runId !== null && scopedRunIds.has(agent.runId)) return true;
    const agentStart = toMs(agent.startedAt);
    if (agentStart !== null && turnStartMs !== null) {
      const upper = scopedTurn?.status === "running" ? Infinity : (turnEndMs ?? nowMs);
      if (agentStart >= turnStartMs && agentStart <= upper) return true;
    }
    return false;
  });

  const timedSubagents = matchingSubagents
    .map((agent) => {
      const start = toMs(agent.startedAt);
      if (start === null) return null;
      const completed = toMs(agent.completedAt);
      const isActive = completed === null && isOrchestrationV2WorkActive(agent.status);
      const end = Math.max(
        start,
        completed ??
          (isActive && Number.isFinite(nowMs) ? nowMs : (toMs(agent.updatedAt) ?? start)),
      );
      return { agent, startMs: start, endMs: end, isActive, settled: completed !== null };
    })
    .filter((entry) => entry !== null)
    .sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);

  const visibleSubagents = timedSubagents.slice(0, MAX_SWIMLANE_SUBAGENTS);
  const overflowSubagentCount = Math.max(0, timedSubagents.length - visibleSubagents.length);
  const visibleSubagentIds = new Set(visibleSubagents.map((entry) => entry.agent.id));

  const mainUnplaced: Array<Omit<SwimlaneRawBlock, "leftPercent" | "widthPercent">> = [];
  const childUnplacedByAgent = new Map<
    NodeId,
    Array<Omit<SwimlaneRawBlock, "leftPercent" | "widthPercent">>
  >();

  for (const item of scopedItems) {
    if (item.nodeId !== null && visibleSubagentIds.has(item.nodeId)) {
      if (item.type === "subagent") continue;
      const block = makeUnplacedBlock(item, `subagent:${item.nodeId}`, nowMs, resolve);
      if (block) {
        const list = childUnplacedByAgent.get(item.nodeId) ?? [];
        list.push(block);
        childUnplacedByAgent.set(item.nodeId, list);
      }
      continue;
    }
    const block = makeUnplacedBlock(item, "main", nowMs, resolve);
    if (block) mainUnplaced.push(block);
  }

  const subagentIntervals: Array<Interval> = timedSubagents.map((entry) => [
    entry.startMs,
    entry.endMs,
  ]);
  const mainBusyIntervals = mergeIntervals(
    mainUnplaced.map((block): Interval => [block.startMs, block.endMs]),
  );
  const mergedSubagentIntervals = mergeIntervals(subagentIntervals);
  const mainWaitIntervals = subtractIntervals(mergedSubagentIntervals, mainBusyIntervals);

  mainWaitIntervals.forEach(([waitStart, waitEnd], index) => {
    const durationMs = waitEnd - waitStart;
    if (durationMs < MIN_WAITING_MS) return;
    mainUnplaced.push({
      id: `main-wait-${index}`,
      laneId: "main",
      kind: "waiting",
      toolKey: null,
      label: resolve(msg({ context: "swimlane trace block label" })`Waiting`),
      fullTitle: resolve(msg({ context: "swimlane trace block title" })`Waiting for subagents`),
      summary: null,
      startMs: waitStart,
      endMs: waitEnd,
      durationMs,
      tokens: null,
      costUsd: null,
      isActive: false,
      target: { kind: "none", id: "" },
    });
  });

  mainUnplaced.sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);

  const rawLanes: Array<{
    readonly id: string;
    readonly label: string;
    readonly sublabel: string | null;
    readonly isMain: boolean;
    readonly accent: SwimlaneAccent;
    readonly subagentId: NodeId | null;
    readonly blocks: Array<Omit<SwimlaneRawBlock, "leftPercent" | "widthPercent">>;
  }> = [
    {
      id: "main",
      label: resolve(msg({ context: "swimlane main thread lane label" })`Main`),
      sublabel: null,
      isMain: true,
      accent: "neutral",
      subagentId: null,
      blocks: mainUnplaced,
    },
  ];

  visibleSubagents.forEach((entry, index) => {
    const { agent, startMs, endMs, isActive } = entry;
    const accent = SUBAGENT_ACCENTS[index % SUBAGENT_ACCENTS.length]!;
    const title = formatSubagentDisplayTitle(agent.title ?? agent.id).trim() || agent.id;
    const laneId = `subagent:${agent.id}`;
    const childBlocks = childUnplacedByAgent.get(agent.id);
    const kind: SwimlaneBlockKind =
      agent.status === "failed"
        ? "failed"
        : agent.status === "waiting" || agent.status === "pending"
          ? "waiting"
          : "subagent";
    const summary = clampSummary((isActive ? agent.progress : null) ?? agent.prompt);
    const agentTokens = subagentTotalTokens(agent);
    const agentCostUsd =
      typeof agent.usage?.costUsd === "number" && Number.isFinite(agent.usage.costUsd)
        ? agent.usage.costUsd
        : null;
    const subagentTarget: SwimlaneBlockTarget = { kind: "subagent", id: agent.id };
    let blocks: Array<Omit<SwimlaneRawBlock, "leftPercent" | "widthPercent">>;
    if (childBlocks && childBlocks.length > 0) {
      const sortedChildren = childBlocks
        .toSorted((left, right) => left.startMs - right.startMs || left.endMs - right.endMs)
        .map((child, childIndex, list) => ({
          ...child,
          target: subagentTarget,
          ...(childIndex === list.length - 1 ? { tokens: agentTokens, costUsd: agentCostUsd } : {}),
        }));
      if (agent.status === "failed" && !sortedChildren.some((child) => child.kind === "failed")) {
        sortedChildren.push({
          id: `subagent-failed-${agent.id}`,
          laneId,
          kind: "failed",
          toolKey: null,
          label: resolve(msg({ context: "swimlane legend" })`Failed`),
          fullTitle: title,
          summary,
          startMs: Math.max(startMs, sortedChildren.at(-1)!.endMs),
          endMs: Math.max(endMs, sortedChildren.at(-1)!.endMs),
          durationMs: agent.usage?.durationMs ?? Math.max(0, endMs - startMs),
          tokens: agentTokens,
          costUsd: agentCostUsd,
          isActive: false,
          target: subagentTarget,
        });
      }
      blocks = sortedChildren;
    } else {
      blocks = [
        {
          id: `subagent-span-${agent.id}`,
          laneId,
          kind,
          toolKey: null,
          label: title,
          fullTitle: title,
          summary,
          startMs,
          endMs,
          durationMs: agent.usage?.durationMs ?? Math.max(0, endMs - startMs),
          tokens: agentTokens,
          costUsd: agentCostUsd,
          isActive,
          target: subagentTarget,
        },
      ];
    }
    rawLanes.push({
      id: laneId,
      label: title,
      sublabel: agent.executedModel ?? agent.model ?? agent.modelSelection?.model ?? null,
      isMain: false,
      accent,
      subagentId: agent.id,
      blocks,
    });
  });

  const allIntervals: Array<Interval> = [];
  let minMs = Infinity;
  let maxMs = -Infinity;
  for (const lane of rawLanes) {
    for (const block of lane.blocks) {
      minMs = Math.min(minMs, block.startMs);
      maxMs = Math.max(maxMs, block.endMs);
      allIntervals.push([block.startMs, block.endMs]);
    }
  }

  if (!Number.isFinite(minMs) || !Number.isFinite(maxMs)) {
    return {
      lanes: [],
      connectors: [],
      gaps: [],
      ticks: [],
      totalDurationMs: null,
      turnChoices,
      effectiveTurnId,
      overflowSubagentCount,
      hasTimedData: false,
    };
  }

  const originMs = turnStartMs !== null ? Math.min(minMs, turnStartMs) : minMs;
  const endMs = Math.max(originMs + 1, turnEndMs !== null ? Math.max(maxMs, turnEndMs) : maxMs);
  const { mapX, gaps, ticks } = buildCompressedAxis(allIntervals, originMs, endMs);

  const lanes: Array<SwimlaneRawLane> = rawLanes
    .filter((lane) => lane.isMain || lane.blocks.length > 0)
    .map((lane) => ({
      id: lane.id,
      label: lane.label,
      sublabel: lane.sublabel,
      isMain: lane.isMain,
      accent: lane.accent,
      subagentId: lane.subagentId,
      blocks: lane.blocks.map((block) => {
        const left = Math.max(0, Math.min(100 - MIN_BLOCK_WIDTH_PERCENT, mapX(block.startMs)));
        const right = Math.max(left, Math.min(100, mapX(block.endMs)));
        const width = Math.min(100 - left, Math.max(MIN_BLOCK_WIDTH_PERCENT, right - left));
        return {
          ...block,
          leftPercent: left,
          widthPercent: width,
        };
      }),
    }));

  const laneIndexBySubagentId = new Map<NodeId, number>();
  lanes.forEach((lane, laneIndex) => {
    if (lane.subagentId !== null) laneIndexBySubagentId.set(lane.subagentId, laneIndex);
  });

  const connectors: Array<SwimlaneRawConnector> = [];
  visibleSubagents.forEach((entry, index) => {
    const laneIndex = laneIndexBySubagentId.get(entry.agent.id);
    if (laneIndex === undefined) return;
    const accent = SUBAGENT_ACCENTS[index % SUBAGENT_ACCENTS.length]!;
    connectors.push({
      id: `fork-${entry.agent.id}`,
      kind: "fork",
      xPercent: Math.max(0, Math.min(100, mapX(entry.startMs))),
      fromLaneIndex: 0,
      toLaneIndex: laneIndex,
      accent,
    });
    if (entry.settled) {
      connectors.push({
        id: `join-${entry.agent.id}`,
        kind: "join",
        xPercent: Math.max(0, Math.min(100, mapX(entry.endMs))),
        fromLaneIndex: laneIndex,
        toLaneIndex: 0,
        accent,
      });
    }
  });

  return {
    lanes,
    connectors,
    gaps,
    ticks,
    totalDurationMs: Math.max(0, maxMs - originMs),
    turnChoices,
    effectiveTurnId,
    overflowSubagentCount,
    hasTimedData: lanes.some((lane) => lane.blocks.length > 0),
  };
}

function canClusterKind(kind: SwimlaneBlockKind): boolean {
  return kind === "tool" || kind === "thinking" || kind === "waiting" || kind === "subagent";
}

function addNullable(left: number | null, right: number | null): number | null {
  if (left === null && right === null) return null;
  return (left ?? 0) + (right ?? 0);
}

/**
 * Collapses dense adjacent same-kind blocks within a lane so high-step sessions stay crisp
 * and non-overlapping at any viewport width. Failed and final response blocks are never merged.
 */
export function clusterSwimlaneLaneBlocks(
  blocks: ReadonlyArray<SwimlaneRawBlock>,
  options: {
    readonly minSlotPercent: number;
    readonly gapPercent?: number;
  },
): ReadonlyArray<SwimlaneRawBlock> {
  if (blocks.length <= 1) return blocks;
  const minSlot = Math.max(0.25, options.minSlotPercent);
  const gap = Math.max(0, options.gapPercent ?? Math.min(0.6, minSlot * 0.2));

  type MutableCluster = {
    first: SwimlaneRawBlock;
    members: Array<SwimlaneRawBlock>;
    leftPercent: number;
    rightPercent: number;
    endMs: number;
    durationMs: number;
    tokens: number | null;
    costUsd: number | null;
    isActive: boolean;
    toolCounts: Map<string, number>;
  };

  const clusters: Array<MutableCluster> = [];
  const registerTool = (counts: Map<string, number>, block: SwimlaneRawBlock) => {
    const key = block.toolKey ?? block.label;
    counts.set(key, (counts.get(key) ?? 0) + (block.clusterCount ?? 1));
  };

  for (const block of blocks) {
    const right = Math.min(100, block.leftPercent + block.widthPercent);
    const prev = clusters.at(-1);
    const shouldMerge =
      prev !== undefined &&
      prev.first.kind === block.kind &&
      canClusterKind(block.kind) &&
      block.leftPercent <
        prev.leftPercent + Math.max(prev.rightPercent - prev.leftPercent, minSlot) + gap;

    if (shouldMerge && prev) {
      prev.members.push(block);
      prev.rightPercent = Math.max(prev.rightPercent, right);
      prev.endMs = Math.max(prev.endMs, block.endMs);
      prev.durationMs += block.durationMs;
      prev.tokens = addNullable(prev.tokens, block.tokens);
      prev.costUsd = addNullable(prev.costUsd, block.costUsd);
      prev.isActive = prev.isActive || block.isActive;
      registerTool(prev.toolCounts, block);
    } else {
      const toolCounts = new Map<string, number>();
      registerTool(toolCounts, block);
      clusters.push({
        first: block,
        members: [block],
        leftPercent: block.leftPercent,
        rightPercent: right,
        endMs: block.endMs,
        durationMs: block.durationMs,
        tokens: block.tokens,
        costUsd: block.costUsd,
        isActive: block.isActive,
        toolCounts,
      });
    }
  }

  const materialized: Array<SwimlaneRawBlock> = clusters.map((cluster) => {
    const widthPercent = Math.min(
      100 - cluster.leftPercent,
      Math.max(minSlot * 0.65, cluster.rightPercent - cluster.leftPercent),
    );
    if (cluster.members.length === 1) {
      return {
        ...cluster.first,
        widthPercent,
      };
    }
    const sortedTools = [...cluster.toolCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([key, count]) => ({ key, count }));
    const uniformToolKey = cluster.members.every(
      (member) => member.toolKey !== null && member.toolKey === cluster.first.toolKey,
    )
      ? cluster.first.toolKey
      : null;
    const count = cluster.members.reduce((sum, member) => sum + (member.clusterCount ?? 1), 0);
    return {
      ...cluster.first,
      id: `cluster:${cluster.first.id}:${count}`,
      toolKey: uniformToolKey,
      endMs: cluster.endMs,
      durationMs: cluster.durationMs,
      tokens: cluster.tokens,
      costUsd: cluster.costUsd,
      isActive: cluster.isActive,
      leftPercent: cluster.leftPercent,
      widthPercent,
      clusterCount: count,
      clusterMemberIds: cluster.members.map((member) => member.id),
      clusterToolCounts: sortedTools,
    };
  });

  // Final non-overlapping right-edge pass so neighboring blocks never stack over each other.
  return materialized.map((block, index) => {
    const next = materialized[index + 1];
    if (!next) {
      const clampedWidth = Math.max(0.4, Math.min(block.widthPercent, 100 - block.leftPercent));
      return clampedWidth === block.widthPercent ? block : { ...block, widthPercent: clampedWidth };
    }
    const maxWidth = Math.max(0.4, next.leftPercent - block.leftPercent - gap);
    if (block.widthPercent <= maxWidth) return block;
    return {
      ...block,
      widthPercent: maxWidth,
    };
  });
}
