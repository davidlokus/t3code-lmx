import { useGT } from "gt-react";

import { cn } from "~/lib/utils";

export type ContextWaffleTone =
  | "messages"
  | "systemPrompt"
  | "systemBase"
  | "compactionBase"
  | "tools"
  | "skills"
  | "subagents"
  | "rules"
  | "mcpTools"
  | "plugins"
  | "memories"
  | "custom"
  | "unspecified"
  | "free";

export interface ContextWaffleCell {
  readonly index: number;
  readonly key: string;
  readonly tone: ContextWaffleTone;
  readonly pastThreshold: boolean;
  readonly isFirstOfBucket: boolean;
}

export interface ContextWaffleGridProps {
  readonly columns: number;
  readonly rows: number;
  readonly cells: ReadonlyArray<ContextWaffleCell>;
  readonly usedPercent: number | null;
  readonly thresholdRowPercent: number | null;
  readonly hoveredKey: string | null;
  readonly onHoverKeyChange: (key: string | null) => void;
  readonly className?: string;
}

export const WAFFLE_TONE_CLASS: Record<ContextWaffleTone, string> = {
  messages: "bg-info",
  systemPrompt: "bg-guest",
  systemBase: "bg-guest",
  compactionBase: "bg-warning",
  tools: "bg-success",
  skills: "bg-info/65",
  subagents: "bg-primary",
  rules: "bg-muted-foreground/45",
  mcpTools: "bg-warning",
  plugins: "bg-muted-foreground/55",
  memories: "bg-guest/60",
  custom: "bg-muted-foreground/35",
  unspecified: "bg-muted-foreground/30",
  free: "bg-muted inset-ring inset-ring-border/70",
};

const PAST_THRESHOLD_FREE_CLASS = "bg-warning/12 inset-ring inset-ring-warning/30";

export function ContextWaffleGrid(props: ContextWaffleGridProps) {
  const gt = useGT();
  const safeColumns = Number.isFinite(props.columns) ? Math.max(1, Math.floor(props.columns)) : 20;
  const clampedUsedPercent =
    props.usedPercent !== null && Number.isFinite(props.usedPercent)
      ? Math.max(0, Math.min(100, props.usedPercent))
      : null;

  return (
    <div
      data-testid="composer-context-bar"
      data-waffle-grid="true"
      data-columns={safeColumns}
      data-rows={props.rows}
      role={clampedUsedPercent === null ? "img" : "meter"}
      aria-label={gt`Context usage`}
      aria-valuenow={clampedUsedPercent ?? undefined}
      aria-valuemin={clampedUsedPercent === null ? undefined : 0}
      aria-valuemax={clampedUsedPercent === null ? undefined : 100}
      onPointerLeave={() => props.onHoverKeyChange(null)}
      className={cn("rounded-lg border border-border/55 bg-muted/25 p-2", props.className)}
    >
      <div
        className="relative grid gap-0.75"
        style={{ gridTemplateColumns: `repeat(${safeColumns}, minmax(0, 1fr))` }}
      >
        {props.cells.map((cell) => {
          const state =
            props.hoveredKey === null
              ? "idle"
              : props.hoveredKey === cell.key
                ? "active"
                : "dimmed";
          return (
            <div
              key={cell.index}
              data-testid={
                cell.isFirstOfBucket && cell.tone !== "free"
                  ? `composer-context-segment-${cell.key}`
                  : undefined
              }
              data-waffle-cell={cell.index}
              data-bucket={cell.key}
              data-state={state}
              data-past-threshold={cell.pastThreshold ? "true" : undefined}
              onPointerEnter={() => props.onHoverKeyChange(cell.key)}
              className={cn(
                "aspect-square rounded-xs transition-opacity duration-150",
                cell.tone === "free" && cell.pastThreshold
                  ? PAST_THRESHOLD_FREE_CLASS
                  : WAFFLE_TONE_CLASS[cell.tone],
                state === "dimmed" ? "opacity-35" : "opacity-100",
                state === "active" && "ring-1 ring-foreground/45",
              )}
            />
          );
        })}
        {props.thresholdRowPercent === null ? null : (
          // The line lives inside the grid so the frame padding never shifts it off a row boundary.
          <div
            data-testid="composer-context-threshold-line"
            aria-hidden="true"
            className="pointer-events-none absolute -inset-x-0.5 -translate-y-1/2 border-t border-dashed border-warning/85"
            style={{ top: `clamp(1px, ${props.thresholdRowPercent}%, calc(100% - 1px))` }}
          />
        )}
      </div>
    </div>
  );
}
