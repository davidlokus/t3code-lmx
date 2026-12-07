import { describe, expect, it } from "vite-plus/test";

import type { SwimlaneRawBlock, SwimlaneRawLane } from "~/fork/hud/swimlaneTrace.logic";

import {
  buildClusteredLaneBlocks,
  buildObservatoryStepRows,
  filterObservatoryStepRows,
} from "./agentTraceObservatory.logic";

function makeBlock(
  overrides: Partial<SwimlaneRawBlock> & { readonly id: string },
): SwimlaneRawBlock {
  return {
    laneId: "main",
    kind: "tool",
    toolKey: "read",
    label: "Read",
    fullTitle: "Read",
    summary: null,
    startMs: 0,
    endMs: 1_000,
    leftPercent: 0,
    widthPercent: 2,
    durationMs: 1_000,
    tokens: null,
    costUsd: null,
    isActive: false,
    target: { kind: "timeline_row", id: overrides.id },
    ...overrides,
  };
}

describe("agentTraceObservatory.logic", () => {
  it("flattens non-waiting lane blocks chronologically and filters by lane, cluster, or failure", () => {
    const lanes: ReadonlyArray<SwimlaneRawLane> = [
      {
        id: "main",
        label: "Main",
        sublabel: null,
        isMain: true,
        accent: "neutral",
        subagentId: null,
        blocks: [
          makeBlock({ id: "m-1", startMs: 100, endMs: 500 }),
          makeBlock({ id: "m-wait", kind: "waiting", startMs: 500, endMs: 3_000 }),
          makeBlock({ id: "m-err", kind: "failed", startMs: 3_100, endMs: 4_000 }),
        ],
      },
      {
        id: "subagent:s1",
        label: "Scout",
        sublabel: "gemini-4-neon",
        isMain: false,
        accent: "guest",
        subagentId: null,
        blocks: [
          makeBlock({
            id: "s-1",
            laneId: "subagent:s1",
            kind: "subagent",
            startMs: 600,
            endMs: 2_800,
          }),
        ],
      },
    ];

    const rows = buildObservatoryStepRows(lanes);
    expect(rows.map((row) => row.id)).toEqual(["m-1", "s-1", "m-err"]);

    expect(
      filterObservatoryStepRows(rows, { laneId: "subagent:s1", memberIds: null }).map((r) => r.id),
    ).toEqual(["s-1"]);
    expect(
      filterObservatoryStepRows(rows, { laneId: null, memberIds: new Set(["m-1", "m-err"]) }).map(
        (r) => r.id,
      ),
    ).toEqual(["m-1", "m-err"]);
    expect(
      filterObservatoryStepRows(rows, { laneId: null, memberIds: null, onlyFailed: true }).map(
        (r) => r.id,
      ),
    ).toEqual(["m-err"]);
  });

  it("clusters more aggressively in compact sidebar mode than expanded 4x observatory mode", () => {
    const burst = Array.from({ length: 40 }, (_, index) =>
      makeBlock({
        id: `b-${index}`,
        startMs: index * 1_000,
        endMs: index * 1_000 + 800,
        leftPercent: index * 2.2,
        widthPercent: 1.4,
      }),
    );
    const compact = buildClusteredLaneBlocks(burst, { variant: "compact" });
    const expanded4x = buildClusteredLaneBlocks(burst, { variant: "expanded", zoom: 4 });
    expect(compact.length).toBeLessThan(expanded4x.length);
  });
});
