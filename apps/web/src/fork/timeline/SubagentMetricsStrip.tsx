// fork: subagent usage telemetry shared by the timeline card, the group header and the inspector (Wave 2A).

import { plural, part, useGT } from "gt-react";

import { cn } from "~/lib/utils";
import { formatCompactTokenCount, formatUsdCost, type SubagentUsageMetrics } from "./ompPayloads";

export function SubagentMetricsStrip({
  metrics,
  compact = false,
}: {
  readonly metrics: SubagentUsageMetrics | null;
  /** The compact strip sits on one line inside a dense timeline card. */
  readonly compact?: boolean;
}) {
  const gt = useGT();
  if (metrics === null) return null;
  const contextClassName =
    metrics.contextLevel === "destructive"
      ? "text-destructive"
      : metrics.contextLevel === "warning"
        ? "text-warning"
        : "text-muted-foreground";
  const items = (
    <>
      {metrics.toolUses !== null ? (
        <span>
          {gt`${plural(
            { count: metrics.toolUses },
            {
              one: part`${{ count: metrics.toolUses }} tool`,
              other: part`${{ count: metrics.toolUses }} tools`,
            },
          )}`}
        </span>
      ) : null}
      {metrics.totalTokens !== null ? (
        <span>{gt`${{ tokens: formatCompactTokenCount(metrics.totalTokens) }} tokens`}</span>
      ) : null}
      {metrics.contextPct !== null ? (
        <span className={contextClassName}>{gt`${{ percent: metrics.contextPct }}% context`}</span>
      ) : null}
      {metrics.costUsd !== null ? <span>{formatUsdCost(metrics.costUsd)}</span> : null}
    </>
  );
  // A span keeps the strip valid inside the phrasing content of a row button.
  return (
    <span
      className={cn(
        "flex min-w-0 flex-wrap items-center text-2xs tabular-nums",
        compact
          ? "gap-x-2 gap-y-0.5 text-muted-foreground"
          : "gap-x-3 gap-y-1 rounded-lg border border-border/65 bg-card/45 px-2.5 py-1.5",
      )}
    >
      {items}
    </span>
  );
}
