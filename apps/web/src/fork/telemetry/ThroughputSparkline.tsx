import { useId, useState } from "react";
import { T, useGT, useMessages } from "gt-react";

import { formatHudCompactDuration } from "~/fork/hud/hudMetrics.logic";
import { cn } from "~/lib/utils";

import { formatTelemetryTokens } from "./composerContextCard.logic";
import {
  buildThroughputSparklineGeometry,
  formatTokensPerSecond,
  nearestSparklineCoordIndex,
  SPARKLINE_HEIGHT,
  SPARKLINE_PAD_X,
  SPARKLINE_WIDTH,
  type ThroughputSparklineCoord,
  type ThroughputSparklinePoint,
} from "./composerSessionStats.logic";

const TAG_CLASS =
  "rounded border border-border/60 bg-background/60 px-1.5 py-0.5 text-3xs leading-none";

function hasDetails(point: ThroughputSparklinePoint | undefined): boolean {
  if (point === undefined) return false;
  return (
    point.outputTokens !== null ||
    point.ttftMs !== null ||
    point.tpsMode !== null ||
    point.retries > 0
  );
}

function formatClockTime(timestampMs: number | null, locale: string): string {
  if (timestampMs === null) return "";
  try {
    return new Date(timestampMs).toLocaleTimeString(locale, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  } catch {
    return "";
  }
}

export function ThroughputSparkline(props: {
  readonly points: ReadonlyArray<ThroughputSparklinePoint>;
  readonly average: number | null;
  readonly locale: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const gradientId = `throughput-sparkline-${useId().replace(/[^a-zA-Z0-9_-]/gu, "")}`;
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const geometry = buildThroughputSparklineGeometry(props.points, props.average);
  if (geometry === null) return null;

  const { coords } = geometry;
  const last = coords[coords.length - 1]!;
  const hovered: ThroughputSparklineCoord | undefined =
    hoveredIndex === null ? undefined : coords[hoveredIndex];
  const detail: ThroughputSparklineCoord | undefined =
    hovered ?? (hasDetails(last) ? last : coords.findLast((coord) => hasDetails(coord)));
  const showDetail = coords.some((coord) => hasDetails(coord));
  const hoverMeta = hovered
    ? [hovered.model, formatClockTime(hovered.timestampMs, props.locale)]
        .filter((part) => part.length > 0)
        .join(" ")
    : "";
  const modeLabel =
    detail?.tpsMode === "stream"
      ? gt({ context: "throughput measurement mode" })`Stream`
      : detail?.tpsMode === "whole"
        ? gt({ context: "throughput measurement mode" })`End-to-end`
        : null;

  const moveHover = (delta: number) => {
    const start = hoveredIndex ?? (delta > 0 ? -1 : coords.length);
    setHoveredIndex(Math.max(0, Math.min(coords.length - 1, start + delta)));
  };

  return (
    <div
      data-testid="throughput-sparkline"
      className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-muted/35 px-2.5 py-2"
    >
      <div className="flex items-baseline justify-between gap-2 text-3xs tabular-nums">
        {hovered ? (
          <span
            data-testid="throughput-sparkline-readout"
            className="shrink-0 text-xs font-semibold text-foreground"
          >
            {`#${hovered.index} ${formatTokensPerSecond(hovered.tps)}`}
          </span>
        ) : (
          <span className="shrink-0 text-xs text-muted-foreground">
            <T context="session stats sparkline title">Recent throughput</T>
          </span>
        )}
        <span
          data-testid="throughput-sparkline-meta"
          className="min-w-0 truncate text-right text-muted-foreground"
        >
          {hovered
            ? hoverMeta || gt`Single request`
            : props.average !== null
              ? gt`Last ${{ count: coords.length }} avg ${{ speed: formatTokensPerSecond(props.average) }}`
              : gt`Last ${{ count: coords.length }}`}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${SPARKLINE_WIDTH} ${SPARKLINE_HEIGHT}`}
        role="img"
        tabIndex={0}
        aria-label={gt`Recent request throughput sparkline`}
        data-testid="throughput-sparkline-svg"
        className="block h-13 w-full cursor-crosshair overflow-visible rounded-sm text-primary outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onPointerMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setHoveredIndex(
            nearestSparklineCoordIndex(coords, {
              clientX: event.clientX,
              rectLeft: rect.left,
              rectWidth: rect.width,
              rectHeight: rect.height,
            }),
          );
        }}
        onPointerLeave={() => setHoveredIndex(null)}
        onBlur={() => setHoveredIndex(null)}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") {
            event.preventDefault();
            moveHover(-1);
          } else if (event.key === "ArrowRight") {
            event.preventDefault();
            moveHover(1);
          } else if (event.key === "Escape" && hoveredIndex !== null) {
            event.stopPropagation();
            setHoveredIndex(null);
          }
        }}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity={0.24} />
            <stop offset="100%" stopColor="currentColor" stopOpacity={0} />
          </linearGradient>
        </defs>
        {geometry.averageY !== null ? (
          <line
            data-testid="throughput-sparkline-mean"
            x1={SPARKLINE_PAD_X}
            x2={SPARKLINE_WIDTH - SPARKLINE_PAD_X}
            y1={geometry.averageY}
            y2={geometry.averageY}
            strokeWidth={1}
            strokeDasharray="3 3"
            className="stroke-muted-foreground opacity-55"
          />
        ) : null}
        <path d={geometry.areaPath} fill={`url(#${gradientId})`} />
        <path
          data-testid="throughput-sparkline-line"
          d={geometry.linePath}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {hovered ? (
          <>
            <line
              data-testid="throughput-sparkline-crosshair"
              x1={hovered.x}
              x2={hovered.x}
              y1={2}
              y2={SPARKLINE_HEIGHT - 2}
              strokeWidth={1}
              strokeDasharray="2 2"
              className="stroke-foreground opacity-35"
            />
            <circle
              data-testid="throughput-sparkline-dot"
              cx={hovered.x}
              cy={hovered.y}
              r={3.5}
              strokeWidth={2}
              className="fill-popover stroke-primary"
            />
          </>
        ) : (
          <>
            <circle cx={last.x} cy={last.y} r={4.5} fill="currentColor" opacity={0.22} />
            <circle
              data-testid="throughput-sparkline-last"
              cx={last.x}
              cy={last.y}
              r={2.5}
              fill="currentColor"
            />
          </>
        )}
      </svg>

      {showDetail && detail ? (
        <div
          data-testid="throughput-sparkline-detail"
          data-active={hovered ? "true" : undefined}
          className="flex min-h-5 items-center justify-between gap-2 text-3xs text-muted-foreground tabular-nums"
        >
          <span className="flex min-w-0 items-center gap-2.5">
            {detail.outputTokens !== null ? (
              <span data-testid="throughput-sparkline-output" className="whitespace-nowrap">
                {gt({ context: "output tokens of one request" })`Output ${{
                  tokens: formatTelemetryTokens(detail.outputTokens),
                }}`}
              </span>
            ) : null}
            {detail.ttftMs !== null ? (
              <span data-testid="throughput-sparkline-ttft" className="whitespace-nowrap">
                {gt({ context: "time to first token of one request" })`TTFT ${{
                  duration: formatHudCompactDuration(detail.ttftMs, m),
                }}`}
              </span>
            ) : null}
          </span>
          <span className="flex shrink-0 items-center gap-1">
            {detail.retries > 0 ? (
              <span
                data-testid="throughput-sparkline-retries"
                className={cn(TAG_CLASS, "border-warning/40 bg-warning/10 text-warning-foreground")}
              >
                {gt`Retries ${{ count: detail.retries }}`}
              </span>
            ) : null}
            {modeLabel !== null ? (
              <span data-testid="throughput-sparkline-mode" className={TAG_CLASS}>
                {modeLabel}
              </span>
            ) : null}
          </span>
        </div>
      ) : null}
    </div>
  );
}
