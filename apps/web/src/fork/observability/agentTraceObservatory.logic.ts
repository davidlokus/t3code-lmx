import type {
  SwimlaneAccent,
  SwimlaneBlockKind,
  SwimlaneBlockTarget,
  SwimlaneRawBlock,
  SwimlaneRawLane,
} from "~/fork/hud/swimlaneTrace.logic";
import { clusterSwimlaneLaneBlocks } from "~/fork/hud/swimlaneTrace.logic";

export interface ObservatoryStepRow {
  readonly id: string;
  readonly laneId: string;
  readonly laneLabel: string;
  readonly laneAccent: SwimlaneAccent;
  readonly isMain: boolean;
  readonly kind: SwimlaneBlockKind;
  readonly toolKey: string | null;
  readonly label: string;
  readonly fullTitle: string;
  readonly summary: string | null;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly tokens: number | null;
  readonly costUsd: number | null;
  readonly isActive: boolean;
  readonly target: SwimlaneBlockTarget;
}

/** Flatten all raw trace blocks into a chronological step feed for the observatory lower-left panel. */
export function buildObservatoryStepRows(
  lanes: ReadonlyArray<SwimlaneRawLane>,
): ReadonlyArray<ObservatoryStepRow> {
  const rows: Array<ObservatoryStepRow> = [];
  for (const lane of lanes) {
    for (const block of lane.blocks) {
      if (block.kind === "waiting") continue;
      rows.push({
        id: block.id,
        laneId: lane.id,
        laneLabel: lane.label,
        laneAccent: lane.accent,
        isMain: lane.isMain,
        kind: block.kind,
        toolKey: block.toolKey,
        label: block.label,
        fullTitle: block.fullTitle,
        summary: block.summary,
        startMs: block.startMs,
        endMs: block.endMs,
        durationMs: block.durationMs,
        tokens: block.tokens,
        costUsd: block.costUsd,
        isActive: block.isActive,
        target: block.target,
      });
    }
  }
  return rows.sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);
}

/** Cluster lane blocks for either compact sidebar HUD or expanded full-canvas observatory. */
export function buildClusteredLaneBlocks(
  blocks: ReadonlyArray<SwimlaneRawBlock>,
  options: {
    readonly variant: "compact" | "expanded";
    readonly zoom?: 1 | 2 | 4;
  },
): ReadonlyArray<SwimlaneRawBlock> {
  const zoom = options.variant === "expanded" ? (options.zoom ?? 1) : 1;
  const minSlotPercent = options.variant === "compact" ? 4.4 : 1.7 / zoom;
  const gapPercent = options.variant === "compact" ? 0.55 : 0.28 / zoom;
  return clusterSwimlaneLaneBlocks(blocks, { minSlotPercent, gapPercent });
}

export function filterObservatoryStepRows(
  rows: ReadonlyArray<ObservatoryStepRow>,
  filter: {
    readonly laneId: string | null;
    readonly memberIds: ReadonlySet<string> | null;
    readonly onlyFailed?: boolean;
  },
): ReadonlyArray<ObservatoryStepRow> {
  return rows.filter((row) => {
    if (filter.laneId !== null && row.laneId !== filter.laneId) return false;
    if (filter.memberIds !== null && filter.memberIds.size > 0 && !filter.memberIds.has(row.id)) {
      return false;
    }
    if (filter.onlyFailed && row.kind !== "failed") return false;
    return true;
  });
}
