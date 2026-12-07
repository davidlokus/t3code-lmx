import { useState } from "react";
import { useGT } from "gt-react";
import { CpuIcon } from "lucide-react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

export type TurnTelemetrySegmentKind = "input" | "cached" | "output";

export interface TurnTelemetryKpi {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly tooltip?: string;
}

export interface TurnTelemetrySegment {
  readonly kind: TurnTelemetrySegmentKind;
  readonly label: string;
  readonly formattedTokens: string;
  readonly percent: number;
  readonly tooltip?: string;
}

export interface ModelTurnTelemetryCardProps {
  readonly modelName: string;
  readonly phaseLabel: string;
  readonly mode: "performance" | "summary";
  readonly kpis: ReadonlyArray<TurnTelemetryKpi>;
  readonly segments: ReadonlyArray<TurnTelemetrySegment>;
  readonly cacheHitLabel?: string | null;
  readonly className?: string;
}

const SEGMENT_CLASS: Record<TurnTelemetrySegmentKind, string> = {
  input: "bg-info",
  cached: "bg-guest",
  output: "bg-muted-foreground/65",
};

function TurnTelemetryKpiCell(props: { readonly kpi: TurnTelemetryKpi }) {
  const cell = (
    <div data-testid={`model-turn-kpi-${props.kpi.id}`} className="flex min-w-0 flex-col gap-0.5">
      <span className="truncate text-3xs text-muted-foreground">{props.kpi.label}</span>
      <span className="truncate text-xs font-semibold tracking-tight text-foreground">
        {props.kpi.value}
      </span>
    </div>
  );
  if (props.kpi.tooltip === undefined) return cell;
  return (
    <Tooltip>
      <TooltipTrigger render={cell} />
      <TooltipPopup side="top" className="max-w-64">
        {props.kpi.tooltip}
      </TooltipPopup>
    </Tooltip>
  );
}

export function ModelTurnTelemetryCard(props: ModelTurnTelemetryCardProps) {
  const gt = useGT();
  const [hoveredKind, setHoveredKind] = useState<TurnTelemetrySegmentKind | null>(null);
  const hasSegments = props.segments.some((segment) => segment.percent > 0);

  return (
    <div
      data-testid="model-turn-telemetry-card"
      data-mode={props.mode}
      className={cn(
        "flex flex-col gap-2 rounded-lg border border-border/65 bg-muted/30 px-2.5 py-2",
        props.className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                data-testid="model-turn-telemetry-model"
                className="flex min-w-0 items-center gap-1.5"
              />
            }
          >
            <CpuIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
            <span className="min-w-0 truncate text-xs font-semibold tracking-tight text-foreground">
              {props.modelName}
            </span>
          </TooltipTrigger>
          <TooltipPopup side="top" className="max-w-64">
            {props.modelName}
          </TooltipPopup>
        </Tooltip>
        <span
          data-testid="model-turn-telemetry-phase"
          className="shrink-0 text-3xs whitespace-nowrap text-muted-foreground"
        >
          {props.phaseLabel}
        </span>
      </div>

      <div
        className={cn(
          "grid gap-2 tabular-nums",
          props.kpis.length === 4 ? "grid-cols-4" : "grid-cols-2",
        )}
      >
        {props.kpis.map((kpi) => (
          <TurnTelemetryKpiCell key={kpi.id} kpi={kpi} />
        ))}
      </div>

      {hasSegments ? (
        <>
          <div
            data-testid="model-turn-telemetry-bar"
            role="img"
            aria-label={gt({ context: "model turn token split bar" })`Token split`}
            className="flex h-1.5 w-full gap-0.5 overflow-hidden rounded-full bg-muted"
          >
            {props.segments.map((segment) => {
              if (segment.percent <= 0) return null;
              const state =
                hoveredKind === null ? "idle" : hoveredKind === segment.kind ? "active" : "dimmed";
              return (
                <div
                  key={segment.kind}
                  data-testid={`model-turn-segment-${segment.kind}`}
                  data-state={state}
                  onPointerEnter={() => setHoveredKind(segment.kind)}
                  onPointerLeave={() => setHoveredKind(null)}
                  className={cn(
                    "h-full min-w-[3px] rounded-full transition-opacity duration-150",
                    SEGMENT_CLASS[segment.kind],
                    state === "dimmed" ? "opacity-35" : "opacity-100",
                  )}
                  style={{ width: `${segment.percent}%` }}
                />
              );
            })}
          </div>

          <div
            data-testid="model-turn-telemetry-legend"
            className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-3xs tabular-nums"
          >
            {props.segments.map((segment) => {
              const state =
                hoveredKind === null ? "idle" : hoveredKind === segment.kind ? "active" : "dimmed";
              const entry = (
                <span
                  key={segment.kind}
                  data-testid={`model-turn-legend-${segment.kind}`}
                  data-state={state}
                  onPointerEnter={() => setHoveredKind(segment.kind)}
                  onPointerLeave={() => setHoveredKind(null)}
                  className={cn(
                    "flex items-center gap-1 transition-opacity duration-150",
                    state === "dimmed" ? "opacity-35" : "opacity-100",
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn("size-2 shrink-0 rounded-xs", SEGMENT_CLASS[segment.kind])}
                  />
                  <span className="text-muted-foreground">{segment.label}</span>
                  <span className="font-medium text-foreground/90">{segment.formattedTokens}</span>
                </span>
              );
              if (segment.tooltip === undefined) return entry;
              return (
                <Tooltip key={segment.kind}>
                  <TooltipTrigger render={entry} />
                  <TooltipPopup side="top" className="max-w-64">
                    {segment.tooltip}
                  </TooltipPopup>
                </Tooltip>
              );
            })}
            {props.cacheHitLabel === undefined || props.cacheHitLabel === null ? null : (
              <span className="ms-auto text-3xs font-medium text-guest-foreground">
                {props.cacheHitLabel}
              </span>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
