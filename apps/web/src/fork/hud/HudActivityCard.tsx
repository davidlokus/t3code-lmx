import { secondTick } from "@t3tools/client-runtime/clock";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2RemoteTaskChild } from "@t3tools/contracts/orchestrationV2";
import { useNavigate } from "@tanstack/react-router";
import { BotIcon, ChevronRightIcon, Maximize2Icon, WrenchIcon } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { T, useGT, useLocale, useMessages } from "gt-react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { buildClusteredLaneBlocks } from "~/fork/observability/agentTraceObservatory.logic";
import { useTraceObservatoryStore } from "~/fork/observability/traceObservatoryStore";
import { formatTelemetryTokens } from "~/fork/telemetry/composerContextCard.logic";
import { formatTelemetryCurrency } from "~/fork/telemetry/composerSessionStats.logic";
import { useSideThreadTrigger } from "~/hooks/useSideThreadTrigger";
import { openSideThread } from "~/lib/sideChatPane";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useLinkedThreadOpener } from "~/state/linkedThreadView";
import { buildThreadRouteParams } from "~/threadRoutes";
import {
  formatHudCompactDuration,
  type HudActivityMetrics,
  type HudSubagentEntry,
  type HudSubagentStatus,
  type HudToolEntry,
} from "./hudMetrics.logic";
import {
  deriveSwimlaneTrace,
  hasActiveSwimlaneSpan,
  hasSwimlaneTimedData,
  type SwimlaneTurnChoice,
} from "./swimlaneTrace.logic";
import { SwimlaneTraceView, type TraceBlock, type TraceTurnOption } from "./SwimlaneTraceView";

const SUBAGENT_DOT_CLASS: Record<HudSubagentStatus, string> = {
  running: "bg-info",
  waiting: "bg-warning",
  completed: "bg-success",
  failed: "bg-error",
  cancelled: "bg-muted-foreground/60",
};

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

function subagentStatusLabel(status: HudSubagentStatus, gt: ReturnType<typeof useGT>): string {
  switch (status) {
    case "running":
      return gt({ context: "HUD subagent status" })`Running`;
    case "waiting":
      return gt({ context: "HUD subagent status" })`Waiting`;
    case "completed":
      return gt({ context: "HUD subagent status" })`Completed`;
    case "failed":
      return gt({ context: "HUD subagent status" })`Failed`;
    case "cancelled":
      return gt({ context: "HUD subagent status" })`Cancelled`;
  }
}

function HudLiveSubagentDuration(props: { readonly startedAtMs: number }) {
  const m = useMessages();
  const nowMs = useSyncExternalStore(
    secondTick.subscribe,
    secondTick.getSnapshot,
    secondTick.getSnapshot,
  );
  return (
    <span className="shrink-0 text-3xs text-muted-foreground tabular-nums">
      {formatHudCompactDuration(Math.max(0, nowMs - props.startedAtMs), m)}
    </span>
  );
}

function SubagentRowContent(props: {
  readonly agent: HudSubagentEntry;
  readonly interactive: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { agent, interactive } = props;
  const statusText = subagentStatusLabel(agent.status, gt);
  return (
    <>
      <span
        aria-hidden
        className={cn("size-1.5 shrink-0 rounded-full", SUBAGENT_DOT_CLASS[agent.status])}
      />
      <span className="sr-only">{statusText},</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium text-foreground/90">{agent.title}</span>
        {agent.model ? (
          <span
            data-testid="hud-subagent-model"
            className="truncate text-3xs text-muted-foreground"
          >
            {agent.model}
          </span>
        ) : null}
      </span>
      {agent.isActive && agent.startedAtMs !== null ? (
        <HudLiveSubagentDuration startedAtMs={agent.startedAtMs} />
      ) : agent.durationMs !== null ? (
        <span className="shrink-0 text-3xs text-muted-foreground tabular-nums">
          {formatHudCompactDuration(agent.durationMs, m)}
        </span>
      ) : null}
      {interactive ? (
        <ChevronRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground/70" />
      ) : null}
    </>
  );
}

const HUD_SUBAGENT_BUTTON_CLASS =
  "flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-1.5 py-1 text-left text-2xs outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function HudRemoteSubagentRow(props: {
  readonly agent: HudSubagentEntry;
  readonly remoteChild: OrchestrationV2RemoteTaskChild;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const panelRef = scopeThreadRef(props.environmentId, props.threadId);
  const trigger = useSideThreadTrigger();
  const opener = useLinkedThreadOpener(panelRef, props.remoteChild, props.agent.title);
  if (!opener) {
    return (
      <div
        data-testid="hud-subagent-row"
        className="flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-2xs"
      >
        <SubagentRowContent agent={props.agent} interactive={false} />
      </div>
    );
  }
  return (
    <button
      type="button"
      data-testid="hud-subagent-row"
      {...trigger((intent) => opener.open(intent))}
      className={HUD_SUBAGENT_BUTTON_CLASS}
    >
      <SubagentRowContent agent={props.agent} interactive />
    </button>
  );
}

function HudLocalSubagentRow(props: {
  readonly agent: HudSubagentEntry;
  readonly childThreadId: ThreadId;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const navigate = useNavigate();
  const trigger = useSideThreadTrigger();
  const panelRef = scopeThreadRef(props.environmentId, props.threadId);
  const targetRef = scopeThreadRef(props.environmentId, props.childThreadId);
  return (
    <button
      type="button"
      data-testid="hud-subagent-row"
      {...trigger((intent) => {
        openSideThread({
          threadRef: targetRef,
          panelRef,
          intent,
          navigate: (routeRef) =>
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(routeRef),
            }),
        });
      })}
      className={HUD_SUBAGENT_BUTTON_CLASS}
    >
      <SubagentRowContent agent={props.agent} interactive />
    </button>
  );
}

function toolChipClass(tool: HudToolEntry): string {
  switch (tool.status) {
    case "running":
      return "border-info/25 bg-info/12 text-info-foreground";
    case "failed":
      return "border-error/30 bg-error/15 text-error-foreground";
    case "partial_failure":
      return "border-warning/30 bg-warning/15 text-warning-foreground";
    case "completed":
      return "border-border/65 bg-muted/45 text-foreground/85";
  }
}

type ActivityViewMode = "list" | "trace";

type ActivityTraceProjection = Pick<
  ThreadStructure,
  "thread" | "providerTurns" | "turnItems" | "subagents" | "runs"
>;

function turnChoiceLabel(choice: SwimlaneTurnChoice, gt: ReturnType<typeof useGT>): string {
  switch (choice.kind) {
    case "latest":
      return gt({ context: "swimlane turn scope option" })`Latest`;
    case "all":
      return gt({ context: "swimlane turn scope option" })`All`;
    case "turn":
      return gt({ context: "swimlane turn scope short label" })`T${{
        ordinal: choice.ordinal ?? 1,
      }}`;
  }
}

function scrollToTimelineTarget(
  target: TraceBlock["target"],
  projection: ActivityTraceProjection | null | undefined,
): void {
  if (typeof document === "undefined") return;
  const escape = (value: string) =>
    typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(value) : value;
  if (target.kind === "message") {
    const node = document.querySelector(`[data-message-id="${escape(target.id)}"]`);
    node?.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
  if (target.kind === "timeline_row") {
    const direct = document.querySelector(`[data-timeline-row-id="${escape(target.id)}"]`);
    if (direct) {
      direct.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    const item = projection?.turnItems.find((candidate) => candidate.id === target.id);
    if (!item || item.providerTurnId === null) return;
    const turnMessage = projection?.turnItems.find(
      (candidate) =>
        candidate.providerTurnId === item.providerTurnId && candidate.type === "assistant_message",
    );
    if (turnMessage && turnMessage.type === "assistant_message") {
      document
        .querySelector(`[data-message-id="${escape(turnMessage.messageId)}"]`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }
}

const noopSubscribe = () => () => {};

function HudActivityTraceBody(props: {
  readonly projection: ActivityTraceProjection;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly selectedTurnId: string;
  readonly onSelectTurn: (turnId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const navigate = useNavigate();
  const hasActiveSpan = hasActiveSwimlaneSpan(props.projection);
  const nowMs = useSyncExternalStore(
    hasActiveSpan ? secondTick.subscribe : noopSubscribe,
    secondTick.getSnapshot,
    secondTick.getSnapshot,
  );
  const trace = deriveSwimlaneTrace({
    projection: props.projection,
    nowMs,
    selectedTurnId: props.selectedTurnId,
    resolve: m,
  });
  const panelRef = scopeThreadRef(props.environmentId, props.threadId);

  const handleActivateBlock = (block: TraceBlock) => {
    if (block.target.kind === "subagent") {
      const agent = props.projection.subagents.find(
        (candidate) => candidate.id === block.target.id,
      );
      if (!agent) return;
      const title = formatSubagentDisplayTitle(agent.title ?? agent.id).trim() || agent.id;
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
      return;
    }
    scrollToTimelineTarget(block.target, props.projection);
  };

  const traceTurnOptions: ReadonlyArray<TraceTurnOption> = trace.turnChoices.map((choice) => ({
    id: choice.id,
    label: turnChoiceLabel(choice, gt),
  }));
  const totalGapMs = trace.gaps.reduce((sum, gap) => sum + gap.durationMs, 0);
  const threadKey = scopedThreadKey(panelRef);
  const expandLabel = gt({ context: "HUD trace expand canvas tooltip" })`Open full trace canvas`;

  return (
    <>
      <SwimlaneTraceView
        variant="compact"
        headerAction={
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-testid="hud-trace-open-observatory"
                  aria-label={expandLabel}
                  onClick={() => useTraceObservatoryStore.getState().open(threadKey)}
                  className="inline-flex size-5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                />
              }
            >
              <Maximize2Icon aria-hidden className="size-3" />
            </TooltipTrigger>
            <TooltipPopup side="top">{expandLabel}</TooltipPopup>
          </Tooltip>
        }
        lanes={trace.lanes.map((lane) => ({
          id: lane.id,
          label: lane.label,
          sublabel: lane.sublabel,
          isMain: lane.isMain,
          accent: lane.accent,
          blocks: buildClusteredLaneBlocks(lane.blocks, { variant: "compact" }).map((block) => {
            const clusterCount = block.clusterCount ?? 1;
            const baseTitle =
              block.toolKey !== null ? toolDisplayName(block.toolKey, gt) : block.fullTitle;
            const baseLabel =
              block.toolKey !== null ? toolDisplayName(block.toolKey, gt) : block.label;
            const clusterBase =
              block.toolKey !== null
                ? toolDisplayName(block.toolKey, gt)
                : block.kind === "thinking"
                  ? gt({ context: "swimlane legend" })`Thinking`
                  : block.kind === "waiting"
                    ? gt({ context: "swimlane legend" })`Waiting`
                    : gt({ context: "swimlane cluster label" })`Tools`;
            const clusterSummary =
              clusterCount > 1 && block.clusterToolCounts && block.clusterToolCounts.length > 0
                ? block.clusterToolCounts
                    .slice(0, 4)
                    .map((entry) => `${toolDisplayName(entry.key, gt)} ×${entry.count}`)
                    .join(", ")
                : block.summary;
            return {
              id: block.id,
              laneId: block.laneId,
              kind: block.kind,
              label: clusterCount > 1 ? `${clusterBase} ×${clusterCount}` : baseLabel,
              fullTitle: clusterCount > 1 ? `${clusterBase} ×${clusterCount}` : baseTitle,
              summary: clusterSummary,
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
            };
          }),
        }))}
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
          trace.totalDurationMs !== null ? formatHudCompactDuration(trace.totalDurationMs, m) : null
        }
        turnOptions={traceTurnOptions}
        selectedTurnId={trace.effectiveTurnId}
        onSelectTurn={props.onSelectTurn}
        onActivateBlock={handleActivateBlock}
      />
      {trace.overflowSubagentCount > 0 ? (
        <span className="px-1 text-3xs text-muted-foreground tabular-nums">
          {gt`+${{ count: trace.overflowSubagentCount }} more subagents`}
        </span>
      ) : null}
    </>
  );
}

export function HudActivityCard(props: {
  readonly metrics: HudActivityMetrics;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projection?: ActivityTraceProjection | null | undefined;
}) {
  const gt = useGT();
  const [viewMode, setViewMode] = useState<ActivityViewMode>("list");
  const [selectedTurnId, setSelectedTurnId] = useState<string>("latest");
  const { metrics } = props;
  if (metrics.isEmpty) return null;

  const canShowTrace = hasSwimlaneTimedData(props.projection);
  const activeView: ActivityViewMode = canShowTrace ? viewMode : "list";

  return (
    <section
      aria-label={gt`Thread activity`}
      data-testid="hud-activity-card"
      data-view={activeView}
      className="flex flex-col gap-2 rounded-xl border border-border/65 bg-card/65 p-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-2xs font-semibold tracking-wide text-muted-foreground">
          <T context="HUD card title">Activity</T>
        </span>
        <div className="flex shrink-0 items-center gap-1.5 text-3xs text-muted-foreground tabular-nums">
          {canShowTrace ? (
            <div
              role="group"
              aria-label={gt`Activity view mode`}
              className="inline-flex rounded-md bg-muted/65 p-0.5"
            >
              <button
                type="button"
                aria-pressed={activeView === "list"}
                data-testid="hud-activity-view-list"
                onClick={() => setViewMode("list")}
                className={cn(
                  "cursor-pointer rounded-sm px-1.5 py-px text-3xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  activeView === "list"
                    ? "bg-background text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <T context="HUD activity view toggle">List</T>
              </button>
              <button
                type="button"
                aria-pressed={activeView === "trace"}
                data-testid="hud-activity-view-trace"
                onClick={() => setViewMode("trace")}
                className={cn(
                  "cursor-pointer rounded-sm px-1.5 py-px text-3xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  activeView === "trace"
                    ? "bg-background text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <T context="HUD activity view toggle">Trace</T>
              </button>
            </div>
          ) : null}
          {metrics.totalSubagentCount > 0 ? (
            <span className="inline-flex items-center gap-0.5">
              <BotIcon aria-hidden className="size-3" />
              <span>{metrics.totalSubagentCount}</span>
            </span>
          ) : null}
          {metrics.totalToolCalls > 0 ? (
            <span className="inline-flex items-center gap-0.5">
              <WrenchIcon aria-hidden className="size-3" />
              <span>{metrics.totalToolCalls}</span>
            </span>
          ) : null}
        </div>
      </div>

      {activeView === "trace" && props.projection ? (
        <HudActivityTraceBody
          projection={props.projection}
          environmentId={props.environmentId}
          threadId={props.threadId}
          selectedTurnId={selectedTurnId}
          onSelectTurn={setSelectedTurnId}
        />
      ) : (
        <>
          {metrics.subagents.length > 0 ? (
            <div className="flex flex-col gap-0.5" data-testid="hud-subagents-list">
              {metrics.subagents.map((agent) =>
                agent.childThreadId !== null ? (
                  <HudLocalSubagentRow
                    key={agent.id}
                    agent={agent}
                    childThreadId={agent.childThreadId}
                    environmentId={props.environmentId}
                    threadId={props.threadId}
                  />
                ) : agent.remoteChild !== null ? (
                  <HudRemoteSubagentRow
                    key={agent.id}
                    agent={agent}
                    remoteChild={agent.remoteChild}
                    environmentId={props.environmentId}
                    threadId={props.threadId}
                  />
                ) : agent.origin !== "app_owned" ? (
                  <button
                    key={agent.id}
                    type="button"
                    data-testid="hud-subagent-row"
                    className={HUD_SUBAGENT_BUTTON_CLASS}
                    onClick={() =>
                      useRightPanelStore
                        .getState()
                        .openSubagent(
                          scopeThreadRef(props.environmentId, props.threadId),
                          agent.id,
                          agent.title,
                        )
                    }
                  >
                    <SubagentRowContent agent={agent} interactive />
                  </button>
                ) : (
                  <div
                    key={agent.id}
                    data-testid="hud-subagent-row"
                    className="flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-2xs"
                  >
                    <SubagentRowContent agent={agent} interactive={false} />
                  </div>
                ),
              )}
              {metrics.overflowSubagentCount > 0 ? (
                <span className="px-1.5 text-3xs text-muted-foreground tabular-nums">
                  +{metrics.overflowSubagentCount}
                </span>
              ) : null}
            </div>
          ) : null}

          {metrics.tools.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1" data-testid="hud-tools-list">
              {metrics.tools.map((tool) => (
                <span
                  key={tool.name}
                  data-testid="hud-tool-chip"
                  data-tool-status={tool.status}
                  className={cn(
                    "inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-3xs font-medium tabular-nums",
                    toolChipClass(tool),
                  )}
                >
                  {tool.status === "running" ? (
                    <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-info" />
                  ) : null}
                  <span className="truncate">{toolDisplayName(tool.name, gt)}</span>
                  {tool.totalCount > 1 ? <span>×{tool.totalCount}</span> : null}
                  {tool.failedCount > 0 ? (
                    <span
                      data-testid="hud-tool-failure-badge"
                      className="font-semibold text-error-foreground"
                    >
                      !{tool.failedCount}
                    </span>
                  ) : null}
                </span>
              ))}
              {metrics.overflowToolCount > 0 ? (
                <span className="rounded-md bg-muted/50 px-1.5 py-0.5 text-3xs text-muted-foreground tabular-nums">
                  +{metrics.overflowToolCount}
                </span>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
