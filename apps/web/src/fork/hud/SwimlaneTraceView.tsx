import { useId, useState, type ReactNode } from "react";
import { T, useGT } from "gt-react";
import {
  AlertCircleIcon,
  BotIcon,
  BrainIcon,
  ClockIcon,
  MessageSquareTextIcon,
  TerminalIcon,
  XIcon,
} from "lucide-react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

export type TraceLaneAccent = "neutral" | "info" | "guest" | "warning" | "success" | "primary";

export type TraceBlockKind = "thinking" | "tool" | "waiting" | "failed" | "response" | "subagent";

export interface TraceBlockTarget {
  readonly kind: "subagent" | "message" | "timeline_row" | "none";
  readonly id: string;
}

export interface TraceBlock {
  readonly id: string;
  readonly laneId: string;
  readonly kind: TraceBlockKind;
  readonly label: string;
  readonly fullTitle: string;
  readonly summary: string | null;
  readonly leftPercent: number;
  readonly widthPercent: number;
  readonly durationLabel: string | null;
  readonly tokensLabel: string | null;
  readonly costLabel: string | null;
  readonly isActive: boolean;
  readonly target: TraceBlockTarget;
  readonly clusterCount?: number;
  readonly clusterMemberIds?: ReadonlyArray<string>;
}

export interface TraceLane {
  readonly id: string;
  readonly label: string;
  readonly sublabel: string | null;
  readonly isMain: boolean;
  readonly accent: TraceLaneAccent;
  readonly blocks: ReadonlyArray<TraceBlock>;
}

export interface TraceConnector {
  readonly id: string;
  readonly kind: "fork" | "join";
  readonly xPercent: number;
  readonly fromLaneIndex: number;
  readonly toLaneIndex: number;
  readonly accent: TraceLaneAccent;
}

export interface TraceGapMarker {
  readonly id: string;
  readonly xPercent: number;
  readonly label: string;
}

export interface TraceAxisTick {
  readonly id: string;
  readonly xPercent: number;
  readonly label: string;
}

export interface TraceTurnOption {
  readonly id: string;
  readonly label: string;
}

export interface SwimlaneTraceViewProps {
  readonly lanes: ReadonlyArray<TraceLane>;
  readonly connectors: ReadonlyArray<TraceConnector>;
  readonly gaps: ReadonlyArray<TraceGapMarker>;
  readonly ticks: ReadonlyArray<TraceAxisTick>;
  readonly totalDurationLabel: string | null;
  readonly gapSummaryLabel?: string | null;
  readonly turnOptions: ReadonlyArray<TraceTurnOption>;
  readonly selectedTurnId: string;
  readonly onSelectTurn: (turnId: string) => void;
  readonly onActivateBlock: (block: TraceBlock) => void;
  readonly variant?: "compact" | "expanded";
  readonly zoom?: 1 | 2 | 4;
  readonly onZoomChange?: (zoom: 1 | 2 | 4) => void;
  readonly selectedBlockId?: string | null;
  readonly selectedLaneId?: string | null;
  readonly onSelectLane?: (laneId: string | null) => void;
  readonly headerAction?: ReactNode;
  readonly className?: string;
}

const COMPACT_METRICS = { laneHeight: 22, laneGap: 6, laneStep: 28 } as const;
const EXPANDED_METRICS = { laneHeight: 30, laneGap: 10, laneStep: 40 } as const;

const ACCENT_BLOCK_CLASS: Record<TraceLaneAccent, string> = {
  neutral: "bg-secondary border-border text-foreground",
  info: "bg-info/18 border-info/55 text-info-foreground dark:border-info dark:bg-info/90 dark:text-background",
  guest:
    "bg-guest/18 border-guest/55 text-guest-foreground dark:border-guest dark:bg-guest/85 dark:text-background",
  warning:
    "bg-warning/20 border-warning/55 text-warning-foreground dark:border-warning dark:bg-warning/90 dark:text-background",
  success:
    "bg-success/18 border-success/55 text-success-foreground dark:border-success dark:bg-success/90 dark:text-background",
  primary:
    "bg-primary/18 border-primary/55 text-primary dark:border-primary dark:bg-primary dark:text-primary-foreground",
};

const ACCENT_STROKE_CLASS: Record<TraceLaneAccent, string> = {
  neutral: "stroke-foreground",
  info: "stroke-info",
  guest: "stroke-guest",
  warning: "stroke-warning",
  success: "stroke-success",
  primary: "stroke-primary",
};

const ACCENT_FILL_CLASS: Record<TraceLaneAccent, string> = {
  neutral: "fill-foreground",
  info: "fill-info",
  guest: "fill-guest",
  warning: "fill-warning",
  success: "fill-success",
  primary: "fill-primary",
};

const ACCENT_DOT_CLASS: Record<TraceLaneAccent, string> = {
  neutral: "bg-muted-foreground",
  info: "bg-info",
  guest: "bg-guest",
  warning: "bg-warning",
  success: "bg-success",
  primary: "bg-primary",
};

function blockSurfaceClass(kind: TraceBlockKind, accent: TraceLaneAccent): string {
  if (kind === "waiting") return "border-border/65 bg-background/40 text-muted-foreground";
  if (kind === "thinking") return "border-border/80 bg-foreground/12 text-foreground/85";
  if (kind === "response")
    return "border-foreground/90 bg-foreground/85 font-medium text-background";
  if (kind === "failed") return "border-error/55 bg-error-surface text-error-foreground";
  if (kind === "tool" && accent === "neutral") return ACCENT_BLOCK_CLASS.info;
  return ACCENT_BLOCK_CLASS[accent];
}

function blockIcon(kind: TraceBlockKind) {
  const className = "size-3 shrink-0 text-muted-foreground";
  if (kind === "failed") return <AlertCircleIcon aria-hidden className={className} />;
  if (kind === "subagent") return <BotIcon aria-hidden className={className} />;
  if (kind === "waiting") return <ClockIcon aria-hidden className={className} />;
  if (kind === "tool") return <TerminalIcon aria-hidden className={className} />;
  if (kind === "thinking") return <BrainIcon aria-hidden className={className} />;
  return <MessageSquareTextIcon aria-hidden className={className} />;
}

export function SwimlaneTraceView(props: SwimlaneTraceViewProps) {
  const gt = useGT();
  const [hoveredBlockId, setHoveredBlockId] = useState<string | null>(null);
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/gu, "");
  const hatchId = `swimlane-hatch-${reactId}`;
  const legendHatchId = `swimlane-legend-hatch-${reactId}`;

  const variant = props.variant ?? "compact";
  const isExpanded = variant === "expanded";
  const zoom = isExpanded ? (props.zoom ?? 1) : 1;
  const metrics = isExpanded ? EXPANDED_METRICS : COMPACT_METRICS;
  const hasFailedBlock = props.lanes.some((lane) =>
    lane.blocks.some((block) => block.kind === "failed"),
  );
  const isEmpty = props.lanes.every((lane) => lane.blocks.length === 0);
  const plotHeight = Math.max(
    metrics.laneHeight,
    props.lanes.length * metrics.laneStep - metrics.laneGap,
  );
  const showLaneLabels = props.lanes.length > 1 || isExpanded;
  const gapLabel = props.gapSummaryLabel ?? props.gaps[0]?.label ?? "";
  const trackStyle = zoom > 1 ? { minWidth: `${zoom * 100}%` } : undefined;

  return (
    <div
      data-testid="swimlane-trace-view"
      className={cn("flex min-w-0 flex-col gap-2", props.className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        {props.turnOptions.length > 1 ? (
          <div data-testid="swimlane-turn-selector" className="flex flex-wrap items-center gap-1">
            {props.turnOptions.map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={option.id === props.selectedTurnId}
                data-testid={`swimlane-turn-option-${option.id}`}
                onClick={() => props.onSelectTurn(option.id)}
                className={cn(
                  "cursor-pointer rounded-full border px-1.5 py-0.5 text-3xs leading-none outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  option.id === props.selectedTurnId
                    ? "border-border bg-foreground text-background"
                    : "border-border/60 text-muted-foreground hover:text-foreground",
                )}
              >
                {option.label}
              </button>
            ))}
          </div>
        ) : null}

        <div className="ms-auto flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <div
            data-testid="swimlane-legend"
            className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-3xs text-muted-foreground"
          >
            <span className="flex items-center gap-1">
              <span
                aria-hidden="true"
                className="size-2 rounded-xs border border-border/80 bg-foreground/15"
              />
              <T context="swimlane legend">Thinking</T>
            </span>
            <span className="flex items-center gap-1">
              <span
                aria-hidden="true"
                className="size-2 rounded-xs border border-info/55 bg-info/20 dark:border-info dark:bg-info/85"
              />
              <T context="swimlane legend">Tool call</T>
            </span>
            <span className="flex items-center gap-1">
              <svg
                aria-hidden="true"
                className="size-2 rounded-xs border border-border/65 text-muted-foreground"
              >
                <defs>
                  <pattern
                    id={legendHatchId}
                    width="3"
                    height="3"
                    patternUnits="userSpaceOnUse"
                    patternTransform="rotate(45)"
                  >
                    <line
                      x1="0"
                      y1="0"
                      x2="0"
                      y2="3"
                      stroke="currentColor"
                      strokeWidth="0.8"
                      strokeOpacity="0.5"
                    />
                  </pattern>
                </defs>
                <rect width="100%" height="100%" fill={`url(#${legendHatchId})`} />
              </svg>
              <T context="swimlane legend">Waiting</T>
            </span>
            {hasFailedBlock ? (
              <span className="flex items-center gap-1">
                <span
                  aria-hidden="true"
                  className="size-2 rounded-xs border border-error/55 bg-error-surface"
                />
                <T context="swimlane legend">Failed</T>
              </span>
            ) : null}
          </div>

          {isExpanded && props.onZoomChange ? (
            <div
              role="group"
              aria-label={gt`Timeline zoom`}
              data-testid="swimlane-zoom-controls"
              className="inline-flex items-center rounded-md border border-border/70 bg-muted/40 p-0.5 text-3xs"
            >
              {([1, 2, 4] as const).map((level) => (
                <button
                  key={level}
                  type="button"
                  aria-pressed={zoom === level}
                  onClick={() => props.onZoomChange?.(level)}
                  className={cn(
                    "cursor-pointer rounded-xs px-1.5 py-0.5 font-medium tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    zoom === level
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {level === 1 ? <T context="swimlane zoom fit">Fit</T> : `${level}x`}
                </button>
              ))}
            </div>
          ) : null}

          {props.headerAction ?? null}
        </div>
      </div>

      {isEmpty ? (
        <div
          data-testid="swimlane-trace-empty"
          className="rounded-lg border border-dashed border-border/60 bg-muted/20 px-2.5 py-3 text-center text-2xs text-muted-foreground"
        >
          <T context="swimlane trace empty state">No timed steps recorded for this turn yet.</T>
        </div>
      ) : (
        <div className={cn("min-w-0", zoom > 1 ? "overflow-x-auto pb-1" : "overflow-hidden")}>
          <div className="flex min-w-full flex-col gap-1.5" style={trackStyle}>
            <div className="flex items-stretch">
              {showLaneLabels ? (
                <div
                  className={cn(
                    "sticky left-0 z-20 flex shrink-0 flex-col border-r border-border/50 bg-card pr-2",
                    isExpanded ? "w-44 gap-2.5" : "w-16 gap-1.5 pr-1.5",
                  )}
                >
                  {props.lanes.map((lane) => {
                    const isSelectedLane = props.selectedLaneId === lane.id;
                    const rowClass = cn(
                      "flex items-center gap-1.5 truncate rounded-md text-left",
                      isExpanded ? "h-7.5 px-1.5 text-xs" : "h-5.5 text-3xs",
                      isSelectedLane && "bg-accent/70 text-foreground",
                    );
                    const inner = (
                      <>
                        {lane.isMain ? (
                          isExpanded ? (
                            <span
                              aria-hidden="true"
                              className="size-2 shrink-0 rounded-full bg-foreground/60"
                            />
                          ) : null
                        ) : (
                          <span
                            aria-hidden="true"
                            className={cn(
                              "shrink-0 rounded-full",
                              isExpanded ? "size-2" : "size-1.5",
                              ACCENT_DOT_CLASS[lane.accent],
                            )}
                          />
                        )}
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span
                            className={cn(
                              "min-w-0 truncate",
                              isSelectedLane
                                ? "font-medium text-foreground"
                                : isExpanded
                                  ? "font-medium text-foreground/85"
                                  : "text-muted-foreground",
                            )}
                          >
                            {lane.label}
                          </span>
                          {isExpanded && lane.sublabel ? (
                            <span className="min-w-0 truncate text-3xs text-muted-foreground">
                              {lane.sublabel}
                            </span>
                          ) : null}
                        </span>
                      </>
                    );
                    if (isExpanded && props.onSelectLane) {
                      return (
                        <button
                          key={lane.id}
                          type="button"
                          data-lane-sublabel={lane.sublabel ?? undefined}
                          aria-pressed={isSelectedLane}
                          onClick={() => props.onSelectLane?.(isSelectedLane ? null : lane.id)}
                          className={cn(
                            rowClass,
                            "cursor-pointer outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          )}
                        >
                          {inner}
                        </button>
                      );
                    }
                    return (
                      <div
                        key={lane.id}
                        data-lane-sublabel={lane.sublabel ?? undefined}
                        className={rowClass}
                      >
                        {inner}
                      </div>
                    );
                  })}
                </div>
              ) : null}

              <div
                className={cn(
                  "relative flex min-w-0 flex-1 flex-col",
                  isExpanded ? "gap-2.5 pl-1" : "gap-1.5",
                )}
              >
                <svg
                  aria-hidden="true"
                  data-testid="swimlane-connectors-svg"
                  className="pointer-events-none absolute inset-0 size-full overflow-visible text-muted-foreground"
                  width="100%"
                  height={plotHeight}
                >
                  <defs>
                    <pattern
                      id={hatchId}
                      width="6"
                      height="6"
                      patternUnits="userSpaceOnUse"
                      patternTransform="rotate(45)"
                    >
                      <line
                        x1="0"
                        y1="0"
                        x2="0"
                        y2="6"
                        stroke="currentColor"
                        strokeWidth="1.2"
                        strokeOpacity="0.32"
                      />
                    </pattern>
                  </defs>
                  {props.ticks.map((tick) => (
                    <line
                      key={`tick-${tick.id}`}
                      x1={`${tick.xPercent}%`}
                      x2={`${tick.xPercent}%`}
                      y1={0}
                      y2={plotHeight}
                      className="stroke-border/55"
                      strokeWidth={1}
                    />
                  ))}
                  {props.gaps.map((gap) => (
                    <line
                      key={`gap-${gap.id}`}
                      data-testid="swimlane-gap-marker"
                      x1={`${gap.xPercent}%`}
                      x2={`${gap.xPercent}%`}
                      y1={0}
                      y2={plotHeight}
                      className="stroke-warning/45"
                      strokeWidth={1}
                      strokeDasharray="2 3"
                    />
                  ))}
                  {props.connectors.map((connector) => {
                    const parentIndex =
                      connector.kind === "fork" ? connector.fromLaneIndex : connector.toLaneIndex;
                    const childIndex =
                      connector.kind === "fork" ? connector.toLaneIndex : connector.fromLaneIndex;
                    const parentY = parentIndex * metrics.laneStep + metrics.laneHeight / 2;
                    const childY = childIndex * metrics.laneStep + metrics.laneHeight / 2;
                    return (
                      <g key={connector.id}>
                        <line
                          data-testid={`swimlane-connector-${connector.id}`}
                          x1={`${connector.xPercent}%`}
                          x2={`${connector.xPercent}%`}
                          y1={parentY}
                          y2={childY}
                          className={cn(ACCENT_STROKE_CLASS[connector.accent], "opacity-70")}
                          strokeWidth={1}
                          strokeDasharray="2.5 2.5"
                        />
                        <circle
                          cx={`${connector.xPercent}%`}
                          cy={parentY}
                          r={2.5}
                          className="fill-background stroke-foreground"
                          strokeWidth={1.25}
                        />
                        <circle
                          cx={`${connector.xPercent}%`}
                          cy={childY}
                          r={2.5}
                          className={cn(ACCENT_FILL_CLASS[connector.accent], "stroke-background")}
                          strokeWidth={1}
                        />
                      </g>
                    );
                  })}
                </svg>

                {props.lanes.map((lane) => (
                  <div
                    key={lane.id}
                    data-testid={`swimlane-lane-${lane.id}`}
                    className={cn("relative w-full", isExpanded ? "h-7.5" : "h-5.5")}
                  >
                    {lane.blocks.map((block) => {
                      const isInteractive = block.target.kind !== "none" || isExpanded;
                      const isSelected = props.selectedBlockId === block.id;
                      const showLabel =
                        block.kind !== "waiting" &&
                        (isExpanded ? block.widthPercent >= 6.5 : block.widthPercent >= 18);
                      const ariaLabel =
                        block.durationLabel === null
                          ? gt({ context: "swimlane block accessible name" })`Step ${{
                              title: block.fullTitle,
                            }}`
                          : gt({ context: "swimlane block accessible name with duration" })`Step ${{
                              title: block.fullTitle,
                            }}, ${{ duration: block.durationLabel }}`;
                      const surfaceClass = cn(
                        "absolute inset-y-0 flex items-center gap-1 overflow-hidden border leading-none font-medium outline-none transition-opacity duration-150 hover:z-20 focus-visible:z-20 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        isExpanded ? "rounded-md text-2xs" : "rounded-sm text-4xs",
                        showLabel ? (isExpanded ? "px-2" : "px-1.5") : "justify-center px-0",
                        blockSurfaceClass(block.kind, lane.accent),
                        hoveredBlockId === block.id && "z-20 ring-1 ring-foreground/60",
                        isSelected && "z-30 ring-2 ring-foreground",
                      );
                      const minPx = isExpanded ? 3 : 2;
                      const positionStyle = {
                        left: `min(${block.leftPercent}%, calc(100% - ${minPx}px))`,
                        width: `max(${minPx}px, ${block.widthPercent}%)`,
                      };
                      const content = (
                        <>
                          {block.kind === "waiting" ? (
                            <svg
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0 size-full"
                            >
                              <rect width="100%" height="100%" fill={`url(#${hatchId})`} />
                            </svg>
                          ) : null}
                          {block.kind === "failed" && block.widthPercent >= 4 ? (
                            <XIcon aria-hidden className="size-2.5 shrink-0" />
                          ) : null}
                          {showLabel ? (
                            <span className="min-w-0 truncate">{block.label}</span>
                          ) : null}
                        </>
                      );
                      const element = isInteractive ? (
                        <button
                          key={block.id}
                          type="button"
                          data-testid={`swimlane-block-${block.id}`}
                          data-block-kind={block.kind}
                          data-active={block.isActive ? "true" : undefined}
                          aria-label={ariaLabel}
                          onClick={() => props.onActivateBlock(block)}
                          onPointerEnter={() => setHoveredBlockId(block.id)}
                          onPointerLeave={() => setHoveredBlockId(null)}
                          onFocus={() => setHoveredBlockId(block.id)}
                          onBlur={() => setHoveredBlockId(null)}
                          className={cn(surfaceClass, "cursor-pointer text-left")}
                          style={positionStyle}
                        >
                          {content}
                        </button>
                      ) : (
                        <div
                          key={block.id}
                          role="img"
                          tabIndex={0}
                          data-testid={`swimlane-block-${block.id}`}
                          data-block-kind={block.kind}
                          data-active={block.isActive ? "true" : undefined}
                          aria-label={ariaLabel}
                          onPointerEnter={() => setHoveredBlockId(block.id)}
                          onPointerLeave={() => setHoveredBlockId(null)}
                          onFocus={() => setHoveredBlockId(block.id)}
                          onBlur={() => setHoveredBlockId(null)}
                          className={surfaceClass}
                          style={positionStyle}
                        >
                          {content}
                        </div>
                      );
                      return (
                        <Tooltip key={block.id}>
                          <TooltipTrigger render={element} />
                          <TooltipPopup side="top" sideOffset={6} className="max-w-64">
                            <div className="flex min-w-0 flex-col gap-1">
                              <div className="flex items-center gap-1.5">
                                {blockIcon(block.kind)}
                                <span className="min-w-0 truncate font-semibold text-foreground">
                                  {block.fullTitle}
                                </span>
                              </div>
                              {block.summary === null ? null : (
                                <p className="line-clamp-3 text-2xs leading-snug text-muted-foreground wrap-anywhere">
                                  {block.summary}
                                </p>
                              )}
                              {block.durationLabel === null &&
                              block.tokensLabel === null &&
                              block.costLabel === null ? null : (
                                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-3xs tabular-nums text-foreground/85">
                                  {block.durationLabel === null ? null : (
                                    <span className="whitespace-nowrap">{block.durationLabel}</span>
                                  )}
                                  {block.tokensLabel === null ? null : (
                                    <span className="whitespace-nowrap">{block.tokensLabel}</span>
                                  )}
                                  {block.costLabel === null ? null : (
                                    <span className="whitespace-nowrap">{block.costLabel}</span>
                                  )}
                                </div>
                              )}
                              {block.target.kind === "subagent" ? (
                                <span className="text-3xs text-muted-foreground">
                                  <T context="swimlane tooltip action hint">Click to inspect</T>
                                </span>
                              ) : null}
                              {block.target.kind === "message" ||
                              block.target.kind === "timeline_row" ? (
                                <span className="text-3xs text-muted-foreground">
                                  <T context="swimlane tooltip action hint">
                                    Click to jump to step
                                  </T>
                                </span>
                              ) : null}
                            </div>
                          </TooltipPopup>
                        </Tooltip>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>

            <div data-testid="swimlane-axis" className="flex flex-col gap-1">
              <div className="flex">
                {showLaneLabels ? (
                  <div
                    className={cn(
                      "sticky left-0 z-20 shrink-0 bg-card",
                      isExpanded ? "w-44 pr-2" : "w-16 pr-1.5",
                    )}
                    aria-hidden="true"
                  />
                ) : null}
                <div className={cn("relative h-4 min-w-0 flex-1", isExpanded && "pl-1")}>
                  {props.ticks.map((tick, tickIndex) => {
                    const isFirst = tickIndex === 0 && props.ticks.length > 1;
                    const isLast = tickIndex === props.ticks.length - 1 && props.ticks.length > 1;
                    return (
                      <span
                        key={tick.id}
                        className={cn(
                          "absolute top-0 text-3xs whitespace-nowrap tabular-nums text-muted-foreground",
                          isFirst || isLast ? "" : "-translate-x-1/2",
                        )}
                        style={isLast ? { right: 0 } : { left: `${tick.xPercent}%` }}
                      >
                        {tick.label}
                      </span>
                    );
                  })}
                </div>
              </div>
              {props.gaps.length === 0 && props.totalDurationLabel === null ? null : (
                <div className="flex items-center justify-between gap-2">
                  {props.gaps.length === 0 ? null : (
                    <span className="flex min-w-0 items-center gap-1 text-3xs text-muted-foreground">
                      <span
                        aria-hidden="true"
                        className="h-2.5 w-px shrink-0 border-l border-dashed border-warning/60"
                      />
                      {gapLabel.length > 0 ? (
                        gapLabel
                      ) : (
                        <T context="swimlane axis gap hint">Idle gaps compressed</T>
                      )}
                    </span>
                  )}
                  {props.totalDurationLabel === null ? null : (
                    <span className="ms-auto shrink-0 rounded bg-info/15 px-1 py-px text-3xs font-medium tabular-nums text-info-foreground">
                      {props.totalDurationLabel}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
