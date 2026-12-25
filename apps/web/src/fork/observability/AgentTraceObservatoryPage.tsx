import { useAtomValue } from "@effect/atom-react";
import { secondTick } from "@t3tools/client-runtime/clock";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  latestProviderTurnTokenUsage,
  type ContextWindowSnapshot,
} from "@t3tools/client-runtime/state/context-window";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { isOrchestrationV2WorkActive } from "@t3tools/contracts/orchestrationV2";
import { useNavigate } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, useLocale, useMessages } from "gt-react";
import {
  AlertCircleIcon,
  ArrowLeftIcon,
  BotIcon,
  BrainIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  CopyIcon,
  ExternalLinkIcon,
  FilterXIcon,
  MessageSquareTextIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import {
  deriveComposerContextBreakdown,
  deriveSessionTelemetryMetrics,
  formatHudCompactDuration,
} from "~/fork/hud/hudMetrics.logic";
import {
  deriveSwimlaneTrace,
  hasActiveSwimlaneSpan,
  type SwimlaneRawBlock,
  type SwimlaneTurnChoice,
} from "~/fork/hud/swimlaneTrace.logic";
import {
  SwimlaneTraceView,
  type TraceBlock,
  type TraceLane,
  type TraceTurnOption,
} from "~/fork/hud/SwimlaneTraceView";
import {
  ComposerContextCard,
  type ThreadHudCompactContext,
} from "~/fork/telemetry/ComposerContextCard";
import { formatTelemetryTokens } from "~/fork/telemetry/composerContextCard.logic";
import { formatTelemetryCurrency } from "~/fork/telemetry/composerSessionStats.logic";
import { ComposerSessionStatsCard } from "~/fork/telemetry/ComposerSessionStatsCard";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useNowMinute } from "~/hooks/useNowMinute";
import { openSideThread } from "~/lib/sideChatPane";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useQuietThreadProjection } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { buildThreadRouteParams } from "~/threadRoutes";

import {
  buildClusteredLaneBlocks,
  buildObservatoryStepRows,
  filterObservatoryStepRows,
  type ObservatoryStepRow,
} from "./agentTraceObservatory.logic";

export interface AgentTraceObservatoryPageProps {
  readonly threadRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadTitle: string;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly requestedModel: string | null | undefined;
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly compactContext?: ThreadHudCompactContext | undefined;
  readonly onClose: () => void;
}

type FeedTab = "steps" | "subagents" | "raw";

const EMPTY_SETTINGS_ATOM = Atom.make<ServerSettings | null>(null).pipe(
  Atom.withLabel("trace-observatory:empty-settings"),
);

const noopSubscribe = () => () => {};

function toolDisplayName(name: string, gt: ReturnType<typeof useGT>): string {
  switch (name.toLowerCase()) {
    case "command_execution":
    case "bash":
    case "shell":
      return gt({ context: "HUD tool activity chip" })`Shell`;
    case "file_change":
    case "edit":
    case "multiedit":
      return gt({ context: "HUD tool activity chip" })`Edit`;
    case "read":
      return gt({ context: "HUD tool activity chip" })`Read`;
    case "write":
      return gt({ context: "HUD tool activity chip" })`Write`;
    case "file_search":
    case "grep":
      return gt({ context: "HUD tool activity chip" })`Search`;
    case "find":
    case "glob":
      return gt({ context: "HUD tool activity chip" })`Find`;
    case "web_search":
      return gt({ context: "HUD tool activity chip" })`Web`;
    case "fetch":
    case "webfetch":
    case "web_fetch":
      return gt({ context: "HUD tool activity chip" })`Fetch`;
    case "todo":
    case "todowrite":
    case "todo_write":
      return gt({ context: "HUD tool activity chip" })`Todo`;
    case "task":
    case "agent":
      return gt({ context: "HUD tool activity chip" })`Task`;
    case "dynamic_tool":
      return gt({ context: "HUD tool activity chip" })`Tool`;
    default:
      return name;
  }
}

function turnChoiceLabel(choice: SwimlaneTurnChoice, gt: ReturnType<typeof useGT>): string {
  if (choice.kind === "latest") return gt({ context: "swimlane turn selector" })`Latest`;
  if (choice.kind === "all") return gt({ context: "swimlane turn selector" })`All`;
  return gt({ context: "swimlane turn selector ordinal" })`T${{ ordinal: choice.ordinal ?? 0 }}`;
}

function formatBlockDisplay(
  block: SwimlaneRawBlock,
  gt: ReturnType<typeof useGT>,
): { readonly label: string; readonly fullTitle: string; readonly summary: string | null } {
  const clusterCount = block.clusterCount ?? 1;
  if (clusterCount > 1) {
    const baseName =
      block.toolKey !== null
        ? toolDisplayName(block.toolKey, gt)
        : block.kind === "thinking"
          ? gt({ context: "swimlane legend" })`Thinking`
          : block.kind === "waiting"
            ? gt({ context: "swimlane legend" })`Waiting`
            : gt({ context: "swimlane cluster label" })`Tools`;
    const toolBreakdown =
      block.clusterToolCounts && block.clusterToolCounts.length > 0
        ? block.clusterToolCounts
            .slice(0, 4)
            .map((entry) => `${toolDisplayName(entry.key, gt)} ×${entry.count}`)
            .join(", ")
        : null;
    return {
      label: `${baseName} ×${clusterCount}`,
      fullTitle: `${baseName} ×${clusterCount}`,
      summary: toolBreakdown ?? block.summary,
    };
  }
  const title = block.toolKey !== null ? toolDisplayName(block.toolKey, gt) : block.fullTitle;
  const label = block.toolKey !== null ? toolDisplayName(block.toolKey, gt) : block.label;
  return { label, fullTitle: title, summary: block.summary };
}

function stepIcon(kind: ObservatoryStepRow["kind"]) {
  const cls = "size-3.5 shrink-0";
  if (kind === "failed") return <AlertCircleIcon aria-hidden className={cn(cls, "text-error")} />;
  if (kind === "subagent") return <BotIcon aria-hidden className={cn(cls, "text-guest")} />;
  if (kind === "thinking")
    return <BrainIcon aria-hidden className={cn(cls, "text-muted-foreground")} />;
  if (kind === "response")
    return <MessageSquareTextIcon aria-hidden className={cn(cls, "text-foreground")} />;
  return <TerminalIcon aria-hidden className={cn(cls, "text-info")} />;
}

function laneDotClass(accent: ObservatoryStepRow["laneAccent"]): string {
  switch (accent) {
    case "info":
      return "bg-info";
    case "guest":
      return "bg-guest";
    case "warning":
      return "bg-warning";
    case "success":
      return "bg-success";
    case "primary":
      return "bg-primary";
    default:
      return "bg-foreground/50";
  }
}

function subagentStatusTone(
  status: OrchestrationV2Subagent["status"],
): "info" | "warning" | "success" | "error" | "secondary" {
  switch (status) {
    case "running":
    case "pending":
      return "info";
    case "waiting":
      return "warning";
    case "completed":
      return "success";
    case "failed":
      return "error";
    default:
      return "secondary";
  }
}

function latestDeliveredTurn(
  turns: ReadonlyArray<OrchestrationV2ProviderTurn>,
): OrchestrationV2ProviderTurn | null {
  let latest: OrchestrationV2ProviderTurn | null = null;
  for (const turn of turns) {
    if (turn.promptDropped) continue;
    if (!latest || turn.ordinal >= latest.ordinal) latest = turn;
  }
  return latest;
}

function scrollChatToTarget(target: ObservatoryStepRow["target"]): void {
  if (typeof document === "undefined" || target.kind === "none") return;
  const escape =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape
      : (v: string) => v.replaceAll('"', '\\"');
  const selector =
    target.kind === "message"
      ? `[data-message-id="${escape(target.id)}"]`
      : target.kind === "timeline_row"
        ? `[data-timeline-row-id="${escape(target.id)}"]`
        : null;
  if (!selector) return;
  window.requestAnimationFrame(() => {
    document.querySelector(selector)?.scrollIntoView({ behavior: "smooth", block: "center" });
  });
}

import { useTraceObservatoryStore } from "./traceObservatoryStore";

export interface AgentTraceObservatoryHostProps extends Omit<
  AgentTraceObservatoryPageProps,
  "onClose"
> {
  readonly threadKey: string;
}

export function AgentTraceObservatoryHost(props: AgentTraceObservatoryHostProps) {
  const isOpen = useTraceObservatoryStore((state) => state.openThreadKey === props.threadKey);
  const close = useTraceObservatoryStore((state) => state.close);
  if (!isOpen) return null;
  return <AgentTraceObservatoryPage {...props} onClose={close} />;
}

function AgentTraceObservatoryPage(props: AgentTraceObservatoryPageProps) {
  const { onClose } = props;
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const navigate = useNavigate();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => toastManager.add({ type: "error", title: gt`Could not copy` }),
  });

  const [selectedTurnId, setSelectedTurnId] = useState("latest");
  const [zoom, setZoom] = useState<1 | 2 | 4>(1);
  const [feedTab, setFeedTab] = useState<FeedTab>("steps");
  const [selectedLaneId, setSelectedLaneId] = useState<string | null>(null);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [selectedMemberIds, setSelectedMemberIds] = useState<ReadonlySet<string> | null>(null);
  const [onlyFailed, setOnlyFailed] = useState(false);
  const [expandedStepIds, setExpandedStepIds] = useState<Readonly<Record<string, boolean>>>({});

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds global Escape keydown listener to close the observatory overlay while mounted.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const quietThread = useQuietThreadProjection(props.threadRef);
  const projection = quietThread?.projection ?? null;
  const nowMinute = useNowMinute();
  const [mountNowMs] = useState(() => Date.now());
  const parsedMinute = Date.parse(`${nowMinute}:00Z`);
  const nowMinuteMs = Number.isFinite(parsedMinute) ? parsedMinute : mountNowMs;

  const hasActiveSpan = projection !== null && hasActiveSwimlaneSpan(projection);
  const nowMs = useSyncExternalStore(
    hasActiveSpan ? secondTick.subscribe : noopSubscribe,
    secondTick.getSnapshot,
    secondTick.getSnapshot,
  );

  const providersByEnvironment = useEnvironmentProviders();
  const providers = providersByEnvironment.get(props.environmentId);
  const effectiveProviderInstanceId =
    props.providerInstanceId ?? projection?.thread.modelSelection.instanceId ?? null;
  const activeProvider =
    effectiveProviderInstanceId === null
      ? undefined
      : providers?.find((entry) => entry.instanceId === effectiveProviderInstanceId);
  const isAntigravityThread = activeProvider?.driver === "antigravity";

  const serverSettings = useAtomValue(
    serverEnvironment.settingsValueAtom(props.environmentId) ?? EMPTY_SETTINGS_ATOM,
  );

  const antigravityTelemetryAtom = isAntigravityThread
    ? serverEnvironment.antigravitySessionTelemetry({
        environmentId: props.environmentId,
        input: { threadId: props.threadId },
      })
    : null;
  const { data: richTelemetryData } = useEnvironmentQuery(antigravityTelemetryAtom);
  const richTelemetry = richTelemetryData?.available ? richTelemetryData : null;

  const liveTokenUsage = latestProviderTurnTokenUsage(projection?.providerTurns ?? [], projection);
  const session = deriveSessionTelemetryMetrics({
    projection,
    contextWindow: props.contextWindow,
    liveTokenUsage,
    requestedModel: props.requestedModel,
    nowMs: nowMinuteMs,
    settings: serverSettings ?? undefined,
  });
  const contextBreakdown = deriveComposerContextBreakdown({
    projection,
    contextWindow: props.contextWindow,
    liveTokenUsage,
  });
  const latestTurn = latestDeliveredTurn(projection?.providerTurns ?? []);

  const trace =
    projection === null
      ? null
      : deriveSwimlaneTrace({
          projection,
          nowMs,
          selectedTurnId,
          resolve: m,
        });

  const allStepRows = trace === null ? [] : buildObservatoryStepRows(trace.lanes);
  const failedCount = allStepRows.filter((row) => row.kind === "failed").length;
  const visibleStepRows = filterObservatoryStepRows(allStepRows, {
    laneId: selectedLaneId,
    memberIds: selectedMemberIds,
    onlyFailed,
  });

  const viewLanes: ReadonlyArray<TraceLane> =
    trace === null
      ? []
      : trace.lanes.map((lane) => {
          const clustered = buildClusteredLaneBlocks(lane.blocks, { variant: "expanded", zoom });
          return {
            id: lane.id,
            label: lane.label,
            sublabel: lane.sublabel,
            isMain: lane.isMain,
            accent: lane.accent,
            blocks: clustered.map((block) => {
              const display = formatBlockDisplay(block, gt);
              return {
                id: block.id,
                laneId: block.laneId,
                kind: block.kind,
                label: display.label,
                fullTitle: display.fullTitle,
                summary: display.summary,
                leftPercent: block.leftPercent,
                widthPercent: block.widthPercent,
                durationLabel:
                  block.durationMs > 0 ? formatHudCompactDuration(block.durationMs, m) : null,
                tokensLabel:
                  block.tokens !== null
                    ? gt`${{ tokens: formatTelemetryTokens(block.tokens) }} tokens`
                    : null,
                costLabel:
                  block.costUsd !== null
                    ? formatTelemetryCurrency(block.costUsd, "USD", locale)
                    : null,
                isActive: block.isActive,
                target: block.target,
                ...(block.clusterCount !== undefined ? { clusterCount: block.clusterCount } : {}),
                ...(block.clusterMemberIds !== undefined
                  ? { clusterMemberIds: block.clusterMemberIds }
                  : {}),
              };
            }),
          };
        });

  const traceTurnOptions: ReadonlyArray<TraceTurnOption> =
    trace === null
      ? []
      : trace.turnChoices.map((choice) => ({
          id: choice.id,
          label: turnChoiceLabel(choice, gt),
        }));
  const totalGapMs = trace === null ? 0 : trace.gaps.reduce((sum, gap) => sum + gap.durationMs, 0);

  const subagents = projection?.subagents ?? [];
  const totalToolCalls = allStepRows.filter(
    (row) => row.kind === "tool" || row.kind === "failed",
  ).length;
  const totalTokens =
    richTelemetry?.stats?.totalTokens ??
    (session.cumulativeTokens.total > 0 ? session.cumulativeTokens.total : null) ??
    liveTokenUsage?.usedTokens ??
    null;
  const isRunning =
    hasActiveSpan ||
    latestTurn?.status === "running" ||
    subagents.some((agent) => isOrchestrationV2WorkActive(agent.status));

  const panelRef = scopeThreadRef(props.environmentId, props.threadId);
  const openSubagentInPanel = (agent: OrchestrationV2Subagent) => {
    const title = formatSubagentDisplayTitle(agent.title ?? agent.id).trim() || agent.id;
    props.onClose();
    if (agent.childThreadId !== null) {
      openSideThread({
        threadRef: scopeThreadRef(props.environmentId, agent.childThreadId),
        panelRef,
        intent: "panel",
        navigate: (routeRef) =>
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(routeRef),
          }),
      });
      return;
    }
    if (agent.remoteChild !== undefined) {
      useRightPanelStore.getState().openLinkedThread(panelRef, {
        viaEnvironmentId: props.environmentId,
        environmentId: agent.remoteChild.environmentId,
        threadId: agent.remoteChild.threadId,
        label: agent.remoteChild.label,
        title,
      });
      return;
    }
    if (agent.origin !== "app_owned") {
      useRightPanelStore.getState().openSubagent(panelRef, agent.id, title);
    }
  };

  const handleActivateBlock = (block: TraceBlock) => {
    if (selectedBlockId === block.id) {
      setSelectedBlockId(null);
      setSelectedMemberIds(null);
      return;
    }
    setSelectedBlockId(block.id);
    setSelectedLaneId(block.laneId);
    setFeedTab("steps");
    if (block.clusterMemberIds && block.clusterMemberIds.length > 0) {
      setSelectedMemberIds(new Set(block.clusterMemberIds));
    } else {
      setSelectedMemberIds(new Set([block.id]));
      setExpandedStepIds((prev) => ({ ...prev, [block.id]: true }));
    }
  };

  const clearSelection = () => {
    setSelectedBlockId(null);
    setSelectedLaneId(null);
    setSelectedMemberIds(null);
    setOnlyFailed(false);
  };

  const rawPayloadObject =
    selectedBlockId !== null
      ? (allStepRows.filter((row) =>
          selectedMemberIds ? selectedMemberIds.has(row.id) : row.id === selectedBlockId,
        ) ?? null)
      : {
          threadId: props.threadId,
          turn: trace?.effectiveTurnId ?? selectedTurnId,
          totalDurationMs: trace?.totalDurationMs ?? null,
          stepCount: allStepRows.length,
          subagentCount: subagents.length,
          steps: allStepRows.slice(0, 120),
        };
  const rawJson = JSON.stringify(rawPayloadObject, null, 2);

  const selectedLaneLabel =
    selectedLaneId === null
      ? null
      : (trace?.lanes.find((lane) => lane.id === selectedLaneId)?.label ?? selectedLaneId);

  return (
    <section
      aria-label={gt`Agent trace observatory`}
      data-testid="agent-trace-observatory-page"
      className="absolute inset-0 z-40 flex min-h-0 min-w-0 flex-col bg-background"
    >
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border/70 bg-background/95 py-3 pl-5 pr-40">
        <div className="flex min-w-0 items-center gap-3">
          <Button
            size="xs"
            variant="outline"
            data-testid="trace-observatory-back"
            onClick={props.onClose}
          >
            <ArrowLeftIcon aria-hidden />
            <span>
              <T context="trace observatory back button">Back to chat</T>
            </span>
          </Button>
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex min-w-0 items-center gap-2">
              <h1 className="min-w-0 truncate text-sm font-semibold text-foreground">
                {props.threadTitle}
              </h1>
              <Badge size="sm" variant={isRunning ? "info" : failedCount > 0 ? "error" : "success"}>
                {isRunning ? (
                  <T context="trace run status">Running</T>
                ) : failedCount > 0 ? (
                  <T context="trace run status">Completed with errors</T>
                ) : (
                  <T context="trace run status">Completed</T>
                )}
              </Badge>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-2xs text-muted-foreground tabular-nums">
              {trace?.totalDurationMs != null ? (
                <span className="inline-flex items-center gap-1">
                  <ClockIcon aria-hidden className="size-3" />
                  {formatHudCompactDuration(trace.totalDurationMs, m)}
                </span>
              ) : null}
              <span className="inline-flex items-center gap-1">
                <BotIcon aria-hidden className="size-3" />
                {gt`${{ count: subagents.length }} subagents`}
              </span>
              <span className="inline-flex items-center gap-1">
                <WrenchIcon aria-hidden className="size-3" />
                {gt`${{ count: totalToolCalls }} tool calls`}
              </span>
              {totalTokens !== null ? (
                <span>{gt`${{ tokens: formatTelemetryTokens(totalTokens) }} tokens`}</span>
              ) : null}
            </div>
          </div>
        </div>
        <span className="hidden text-2xs text-muted-foreground sm:inline">
          <T context="trace observatory close hint">Press Esc to return</T>
        </span>
      </header>

      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <div className="mx-auto flex w-full max-w-7xl flex-col gap-4">
          <div className="rounded-xl border border-border/80 bg-card p-4">
            {trace !== null ? (
              <SwimlaneTraceView
                variant="expanded"
                zoom={zoom}
                onZoomChange={setZoom}
                lanes={viewLanes}
                connectors={trace.connectors}
                gaps={trace.gaps.map((gap) => ({
                  id: gap.id,
                  xPercent: gap.xPercent,
                  label: gt`${{ duration: formatHudCompactDuration(gap.durationMs, m) }} idle compressed`,
                }))}
                gapSummaryLabel={
                  trace.gaps.length > 0
                    ? gt`${{ duration: formatHudCompactDuration(totalGapMs, m) }} idle compressed`
                    : null
                }
                ticks={trace.ticks.map((tick) => ({
                  id: tick.id,
                  xPercent: tick.xPercent,
                  label: formatHudCompactDuration(tick.offsetMs, m),
                }))}
                totalDurationLabel={
                  trace.totalDurationMs !== null
                    ? formatHudCompactDuration(trace.totalDurationMs, m)
                    : null
                }
                turnOptions={traceTurnOptions}
                selectedTurnId={trace.effectiveTurnId}
                onSelectTurn={(nextTurn) => {
                  setSelectedTurnId(nextTurn);
                  clearSelection();
                }}
                selectedBlockId={selectedBlockId}
                selectedLaneId={selectedLaneId}
                onSelectLane={(nextLane) => {
                  setSelectedLaneId(nextLane);
                  setSelectedBlockId(null);
                  setSelectedMemberIds(null);
                }}
                onActivateBlock={handleActivateBlock}
              />
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            <div className="flex min-w-0 flex-col rounded-xl border border-border/80 bg-card xl:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5">
                <div
                  role="tablist"
                  aria-label={gt`Trace detail views`}
                  className="inline-flex items-center rounded-lg bg-muted/60 p-0.5 text-xs"
                >
                  {(
                    [
                      { id: "steps", label: gt({ context: "trace detail tab" })`Steps` },
                      { id: "subagents", label: gt({ context: "trace detail tab" })`Subagents` },
                      { id: "raw", label: gt({ context: "trace detail tab" })`Raw` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={feedTab === tab.id}
                      onClick={() => setFeedTab(tab.id)}
                      className={cn(
                        "cursor-pointer rounded-md px-2.5 py-1 font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        feedTab === tab.id
                          ? "bg-background text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {failedCount > 0 && feedTab === "steps" ? (
                    <button
                      type="button"
                      aria-pressed={onlyFailed}
                      onClick={() => setOnlyFailed((v) => !v)}
                      className={cn(
                        "cursor-pointer rounded-full border px-2 py-0.5 text-3xs font-medium outline-none transition-colors",
                        onlyFailed
                          ? "border-error/60 bg-error-surface text-error-foreground"
                          : "border-border/65 text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {gt`Errors (${{ count: failedCount }})`}
                    </button>
                  ) : null}
                  {selectedLaneLabel !== null || selectedMemberIds !== null ? (
                    <Button size="xs" variant="ghost" onClick={clearSelection}>
                      <FilterXIcon aria-hidden />
                      <span>
                        {selectedMemberIds && selectedMemberIds.size > 1
                          ? gt`Cluster (${{ count: selectedMemberIds.size }})`
                          : (selectedLaneLabel ?? gt`Clear filter`)}
                      </span>
                    </Button>
                  ) : null}
                  {feedTab === "raw" ? (
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      onClick={() => copyToClipboard(rawJson)}
                    >
                      {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                      <span>{isCopied ? gt`Copied` : gt`Copy JSON`}</span>
                    </Button>
                  ) : null}
                </div>
              </div>

              <div className="min-h-64 max-h-136 overflow-y-auto p-3">
                {feedTab === "steps" ? (
                  visibleStepRows.length === 0 ? (
                    <div className="flex h-40 items-center justify-center text-xs text-muted-foreground">
                      <T context="trace observatory empty steps">
                        No matching steps for this view.
                      </T>
                    </div>
                  ) : (
                    <ol className="relative flex flex-col gap-1">
                      {visibleStepRows.map((row) => {
                        const expanded = expandedStepIds[row.id] === true;
                        const title =
                          row.toolKey !== null ? toolDisplayName(row.toolKey, gt) : row.fullTitle;
                        const durationText =
                          row.durationMs > 0 ? formatHudCompactDuration(row.durationMs, m) : null;
                        return (
                          <li
                            key={row.id}
                            className={cn(
                              "rounded-lg border border-border/55 bg-background/40 transition-colors",
                              selectedBlockId === row.id && "border-foreground/50 bg-accent/35",
                            )}
                          >
                            <button
                              type="button"
                              aria-expanded={expanded}
                              onClick={() =>
                                setExpandedStepIds((prev) => ({
                                  ...prev,
                                  [row.id]: !prev[row.id],
                                }))
                              }
                              className="flex w-full cursor-pointer items-center gap-2.5 px-3 py-2 text-left text-xs outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                            >
                              <span
                                aria-hidden
                                className={cn(
                                  "size-2 shrink-0 rounded-full",
                                  laneDotClass(row.laneAccent),
                                )}
                              />
                              {stepIcon(row.kind)}
                              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span className="truncate font-medium text-foreground">
                                    {title}
                                  </span>
                                  {!row.isMain ? (
                                    <span className="shrink-0 rounded bg-muted px-1.5 py-px text-3xs text-muted-foreground">
                                      {row.laneLabel}
                                    </span>
                                  ) : null}
                                </div>
                                {row.summary ? (
                                  <span className="truncate text-2xs text-muted-foreground">
                                    {row.summary}
                                  </span>
                                ) : null}
                              </div>
                              <div className="flex shrink-0 items-center gap-2 text-2xs tabular-nums">
                                {row.kind === "failed" ? (
                                  <span className="font-medium text-error-foreground">
                                    {durationText
                                      ? gt`Failed (${{ duration: durationText }})`
                                      : gt`Failed`}
                                  </span>
                                ) : durationText ? (
                                  <span className="text-muted-foreground">{durationText}</span>
                                ) : null}
                                {row.tokens !== null ? (
                                  <span className="text-muted-foreground">
                                    {formatTelemetryTokens(row.tokens)}
                                  </span>
                                ) : null}
                                {expanded ? (
                                  <ChevronDownIcon
                                    aria-hidden
                                    className="size-3.5 text-muted-foreground"
                                  />
                                ) : (
                                  <ChevronRightIcon
                                    aria-hidden
                                    className="size-3.5 text-muted-foreground"
                                  />
                                )}
                              </div>
                            </button>
                            {expanded ? (
                              <div className="flex flex-col gap-2 border-t border-border/50 px-3 py-2.5 text-xs">
                                {row.summary ? (
                                  <pre className="max-h-48 overflow-auto rounded-md border border-border/60 bg-muted/40 p-2.5 font-mono text-2xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-foreground/90">
                                    {row.summary}
                                  </pre>
                                ) : null}
                                <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground tabular-nums">
                                  <div className="flex flex-wrap items-center gap-3">
                                    {durationText ? <span>{durationText}</span> : null}
                                    {row.tokens !== null ? (
                                      <span>
                                        {gt`${{ tokens: formatTelemetryTokens(row.tokens) }} tokens`}
                                      </span>
                                    ) : null}
                                    {row.costUsd !== null ? (
                                      <span>
                                        {formatTelemetryCurrency(row.costUsd, "USD", locale)}
                                      </span>
                                    ) : null}
                                  </div>
                                  {row.target.kind === "subagent" ? (
                                    <Button
                                      size="xs"
                                      variant="outline"
                                      onClick={() => {
                                        const agent = subagents.find(
                                          (candidate) => candidate.id === row.target.id,
                                        );
                                        if (agent) openSubagentInPanel(agent);
                                      }}
                                    >
                                      <ExternalLinkIcon aria-hidden />
                                      <span>
                                        <T context="trace step action">Inspect subagent</T>
                                      </span>
                                    </Button>
                                  ) : row.target.kind === "message" ||
                                    row.target.kind === "timeline_row" ? (
                                    <Button
                                      size="xs"
                                      variant="outline"
                                      onClick={() => {
                                        props.onClose();
                                        scrollChatToTarget(row.target);
                                      }}
                                    >
                                      <ExternalLinkIcon aria-hidden />
                                      <span>
                                        <T context="trace step action">Jump to chat</T>
                                      </span>
                                    </Button>
                                  ) : null}
                                </div>
                              </div>
                            ) : null}
                          </li>
                        );
                      })}
                    </ol>
                  )
                ) : feedTab === "subagents" ? (
                  subagents.length === 0 ? (
                    <div className="flex h-40 items-center justify-center text-xs text-muted-foreground">
                      <T context="trace observatory empty subagents">
                        No subagents were spawned in this thread.
                      </T>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {subagents.map((agent) => {
                        const title =
                          formatSubagentDisplayTitle(agent.title ?? agent.id).trim() || agent.id;
                        const started = agent.startedAt
                          ? DateTime.toEpochMillis(agent.startedAt)
                          : null;
                        const completed = agent.completedAt
                          ? DateTime.toEpochMillis(agent.completedAt)
                          : null;
                        const durationMs =
                          agent.usage?.durationMs ??
                          (started !== null && completed !== null
                            ? Math.max(0, completed - started)
                            : null);
                        const modelName =
                          agent.executedModel ?? agent.model ?? agent.modelSelection?.model ?? null;
                        return (
                          <div
                            key={agent.id}
                            className="flex flex-col gap-1.5 rounded-lg border border-border/65 bg-background/40 p-3"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2">
                                <BotIcon aria-hidden className="size-3.5 shrink-0 text-guest" />
                                <span className="truncate text-xs font-medium text-foreground">
                                  {title}
                                </span>
                                <Badge size="sm" variant={subagentStatusTone(agent.status)}>
                                  {agent.status}
                                </Badge>
                              </div>
                              <Button
                                size="xs"
                                variant="ghost"
                                onClick={() => openSubagentInPanel(agent)}
                              >
                                <ExternalLinkIcon aria-hidden />
                                <span>
                                  <T context="trace subagent inspect action">Inspect</T>
                                </span>
                              </Button>
                            </div>
                            {agent.prompt ? (
                              <p className="line-clamp-2 text-2xs text-muted-foreground">
                                {agent.prompt}
                              </p>
                            ) : null}
                            <div className="flex flex-wrap items-center gap-3 text-3xs text-muted-foreground tabular-nums">
                              {modelName ? <span>{modelName}</span> : null}
                              {durationMs !== null ? (
                                <span>{formatHudCompactDuration(durationMs, m)}</span>
                              ) : null}
                              {agent.usage?.costUsd != null ? (
                                <span>
                                  {formatTelemetryCurrency(agent.usage.costUsd, "USD", locale)}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )
                ) : (
                  <pre className="overflow-auto rounded-lg border border-border/60 bg-muted/35 p-3 font-mono text-2xs leading-relaxed text-foreground/90">
                    {rawJson}
                  </pre>
                )}
              </div>
            </div>

            <div className="flex min-w-0 flex-col gap-4 xl:col-span-5">
              <div className="rounded-xl border border-border/80 bg-card p-1">
                <ComposerSessionStatsCard
                  richTelemetry={richTelemetry}
                  fallbackSession={session}
                  requestedModel={props.requestedModel}
                  latestTurn={latestTurn}
                  locale={locale}
                  pricingSettings={serverSettings ?? undefined}
                />
              </div>

              <div className="rounded-xl border border-border/80 bg-card p-1">
                <ComposerContextCard
                  richContext={richTelemetry?.context ?? null}
                  fallbackBreakdown={contextBreakdown}
                  compactContext={props.compactContext}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
