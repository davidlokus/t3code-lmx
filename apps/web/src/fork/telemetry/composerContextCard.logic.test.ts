import { describe, expect, it } from "vite-plus/test";

import type {
  AntigravityContextCategory,
  AntigravityContextTelemetry,
  AntigravityModelContextEntry,
} from "./antigravityTelemetryTypes";
import {
  buildContextWaffleGrid,
  CONTEXT_WAFFLE_COLUMNS,
  CONTEXT_WAFFLE_ROWS,
  formatTelemetryPercent,
  formatTelemetryTokens,
  modelContextTone,
  resolveComposerContextCard,
  type ComposerContextFallbackBreakdown,
} from "./composerContextCard.logic";

function category(
  overrides: Partial<AntigravityContextCategory> & Pick<AntigravityContextCategory, "label">,
): AntigravityContextCategory {
  return {
    key: overrides.label,
    tokens: 0,
    reportedTokens: 0,
    percent: null,
    tone: "active",
    children: [],
    ...overrides,
  };
}

function modelEntry(
  overrides: Partial<AntigravityModelContextEntry>,
): AntigravityModelContextEntry {
  return {
    key: "model",
    role: "execution",
    shortName: "Flash",
    fullName: "Gemini 3 Flash",
    usedTokens: 10_000,
    maxTokens: 100_000,
    usedPercent: 10,
    compactions: 0,
    isCurrent: false,
    ...overrides,
  };
}

function richContext(
  overrides: Partial<AntigravityContextTelemetry> = {},
): AntigravityContextTelemetry {
  return {
    usedTokens: 218_000,
    maxTokens: 512_000,
    reportedMaxTokens: 512_000,
    usedPercent: 42.6,
    freePercent: 57.4,
    inputTokens: 2_000,
    cacheReadTokens: 198_000,
    outputTokens: 1_200,
    compactedPending: false,
    preCompactUsedTokens: null,
    preCompactPercent: null,
    compactions: 0,
    hasOrchestrator: false,
    models: [],
    categories: [
      category({
        label: "Remaining space",
        key: "free",
        tone: "free",
        tokens: 294_000,
        percent: 57.4,
      }),
      category({ label: "Unspecified", tokens: 1_000, percent: 0.2 }),
      category({ label: "MCP Tools", tokens: 4_000, percent: 0.8 }),
      category({ label: "Rules", tokens: 3_000, percent: 0.6 }),
      category({ label: "Subagents", tokens: 100, percent: 0.02 }),
      category({ label: "Skills", tokens: 2_000, percent: 0.4 }),
      category({
        label: "Tools",
        tokens: 20_000,
        percent: 3.9,
        children: [
          { label: "run_command", tokens: 12_000, percent: 2.3 },
          { label: "view_file", tokens: 8_000, percent: 1.6 },
          { label: "empty", tokens: 0, percent: 0 },
        ],
      }),
      category({
        label: "System Prompt",
        tokens: 4_900,
        percent: 1,
        children: [{ label: "System Prompt", tokens: 4_900, percent: 1 }],
      }),
      category({ label: "Chat Messages", tokens: 183_000, percent: 35.7 }),
    ],
    ...overrides,
  };
}

function fallbackBreakdown(
  overrides: Partial<NonNullable<ComposerContextFallbackBreakdown>> = {},
): NonNullable<ComposerContextFallbackBreakdown> {
  const bucket = (
    key: NonNullable<ComposerContextFallbackBreakdown>["buckets"][number]["key"],
    tokens: number | null,
  ) => ({
    key,
    tokens,
    percentOfContext: tokens === null ? 0 : (tokens / 200_000) * 100,
    percentOfUsed: 0,
  });
  return {
    usedTokens: 120_000,
    maxTokens: 200_000,
    usedPercentage: 60,
    usageTone: "normal",
    autoCompactThreshold: null,
    autoCompactTickPercent: null,
    over200k: false,
    hasCompaction: false,
    isApproximate: true,
    buckets: [
      bucket("messages", 80_000),
      bucket("systemBase", 20_000),
      bucket("tools", 20_000),
      bucket("mcpTools", 0),
      bucket("subagents", 0),
      bucket("remaining", 80_000),
    ],
    cacheSplit: {
      cacheReuseTokens: 90_000,
      cacheReusePercent: 90,
      newInputTokens: 10_000,
      newInputPercent: 10,
    },
    ...overrides,
  };
}

describe("resolveComposerContextCard", () => {
  it("orders Antigravity categories canonically with free space last", () => {
    const model = resolveComposerContextCard({
      richContext: richContext(),
      fallbackBreakdown: null,
    });

    expect(model?.source).toBe("antigravity");
    expect(model?.rows.map((row) => row.kind)).toEqual([
      "messages",
      "systemPrompt",
      "tools",
      "skills",
      "subagents",
      "rules",
      "mcpTools",
      "unspecified",
      "free",
    ]);
    expect(model?.rows.every((row) => !row.approximate)).toBe(true);
  });

  it("keeps tiny segments visible and never paints free space", () => {
    const rows = resolveComposerContextCard({
      richContext: richContext(),
      fallbackBreakdown: null,
    })!.rows;

    expect(rows.find((row) => row.kind === "subagents")?.segmentPercent).toBe(0.4);
    expect(rows.find((row) => row.kind === "messages")?.segmentPercent).toBe(35.7);
    expect(rows.find((row) => row.kind === "free")?.segmentPercent).toBe(0);
  });

  it("drops empty children and a lone child that repeats its parent", () => {
    const rows = resolveComposerContextCard({
      richContext: richContext(),
      fallbackBreakdown: null,
    })!.rows;

    expect(rows.find((row) => row.kind === "tools")?.children).toEqual([
      { label: "run_command", tokens: 12_000, percent: 2.3, key: "Tools-0" },
      { label: "view_file", tokens: 8_000, percent: 1.6, key: "Tools-1" },
    ]);
    expect(rows.find((row) => row.kind === "systemPrompt")?.children).toEqual([]);
  });

  it("keeps unknown categories under their reported label and disambiguates keys", () => {
    const rows = resolveComposerContextCard({
      richContext: richContext({
        categories: [
          category({ label: "Workspace index", key: "dup", tokens: 500, percent: null }),
          category({ label: "Chat Messages", key: "dup", tokens: 1_000, percent: null }),
        ],
      }),
      fallbackBreakdown: null,
    })!.rows;

    expect(rows.map((row) => [row.key, row.kind, row.rawLabel])).toEqual([
      ["dup-1", "messages", "Chat Messages"],
      ["dup", "custom", "Workspace index"],
    ]);
    expect(rows[1]?.percent).toBeCloseTo((500 / 512_000) * 100);
  });

  it("splits the latest step input into cached and new shares", () => {
    const model = resolveComposerContextCard({
      richContext: richContext(),
      fallbackBreakdown: null,
    });

    expect(model?.stepCache).toEqual({
      cachedTokens: 198_000,
      newTokens: 2_000,
      cachedPercent: 99,
      newPercent: 1,
    });
  });

  it("hides the step cache split while compaction is still estimated", () => {
    const model = resolveComposerContextCard({
      richContext: richContext({ compactedPending: true, preCompactPercent: 88 }),
      fallbackBreakdown: null,
    });

    expect(model?.compactedPending).toBe(true);
    expect(model?.preCompactPercent).toBe(88);
    expect(model?.stepCache).toBeNull();
  });

  it("lists orchestrator models only when more than one model shares the context", () => {
    const models = [
      modelEntry({ key: "plan", role: "planner", isCurrent: true }),
      modelEntry({ key: "exec" }),
    ];
    expect(
      resolveComposerContextCard({
        richContext: richContext({ hasOrchestrator: true, models }),
        fallbackBreakdown: null,
      })?.models,
    ).toEqual(models);
    expect(
      resolveComposerContextCard({
        richContext: richContext({ hasOrchestrator: true, models: models.slice(0, 1) }),
        fallbackBreakdown: null,
      })?.models,
    ).toEqual([]);
    expect(
      resolveComposerContextCard({
        richContext: richContext({ hasOrchestrator: false, models }),
        fallbackBreakdown: null,
      })?.models,
    ).toEqual([]);
  });

  it("falls back to the estimated breakdown without empty optional buckets", () => {
    const model = resolveComposerContextCard({
      richContext: null,
      fallbackBreakdown: fallbackBreakdown({ hasCompaction: true }),
    });

    expect(model?.source).toBe("estimated");
    expect(model?.usedPercent).toBe(60);
    expect(model?.rows.map((row) => [row.kind, row.approximate])).toEqual([
      ["messages", true],
      ["compactionBase", true],
      ["tools", true],
      ["free", false],
    ]);
    expect(model?.stepCache).toEqual({
      cachedTokens: 90_000,
      newTokens: 10_000,
      cachedPercent: 90,
      newPercent: 10,
    });
  });

  it("hides remaining space when the fallback has no window size", () => {
    const base = fallbackBreakdown();
    const model = resolveComposerContextCard({
      richContext: null,
      fallbackBreakdown: {
        ...base,
        maxTokens: null,
        usedPercentage: null,
        buckets: base.buckets.map((bucket) =>
          bucket.key === "remaining" ? { ...bucket, tokens: null } : bucket,
        ),
      },
    });

    expect(model?.rows.some((row) => row.kind === "free")).toBe(false);
    expect(model?.usedPercent).toBeNull();
  });

  it("prefers rich telemetry and returns null without any source", () => {
    expect(
      resolveComposerContextCard({
        richContext: richContext(),
        fallbackBreakdown: fallbackBreakdown(),
      })?.source,
    ).toBe("antigravity");
    expect(resolveComposerContextCard({ richContext: null, fallbackBreakdown: null })).toBeNull();
  });
});

describe("context card formatting", () => {
  it("formats percentages and token counts", () => {
    expect(formatTelemetryPercent(42.64)).toBe("42.6%");
    expect(formatTelemetryPercent(0.04)).toBe("<0.1%");
    expect(formatTelemetryPercent(null)).toBe("–");
    expect(formatTelemetryTokens(217_900)).toBe("218k");
    expect(formatTelemetryTokens(-1)).toBe("–");
  });

  it("tones model bars by usage", () => {
    expect(modelContextTone(null)).toBe("normal");
    expect(modelContextTone(79.9)).toBe("normal");
    expect(modelContextTone(80)).toBe("warning");
    expect(modelContextTone(95)).toBe("error");
  });
});

describe("buildContextWaffleGrid", () => {
  it("allocates exactly 160 cells with minimum 1 visible cell for tiny active buckets", () => {
    const model = resolveComposerContextCard({
      richContext: richContext(),
      fallbackBreakdown: null,
    })!;
    const grid = buildContextWaffleGrid(model);

    expect(grid.columns).toBe(CONTEXT_WAFFLE_COLUMNS);
    expect(grid.rows).toBe(CONTEXT_WAFFLE_ROWS);
    expect(grid.cells).toHaveLength(160);
    expect(grid.thresholdRowPercent).toBeNull();
    // Subagents is 0.02% (~0.032 cells) and must still keep 1 visible cell.
    expect(grid.cells.filter((cell) => cell.tone === "subagents")).toHaveLength(1);
    expect(grid.cells.filter((cell) => cell.tone === "messages").length).toBeGreaterThan(50);
    expect(grid.cells.filter((cell) => cell.tone === "free").length).toBeGreaterThan(80);
    expect(grid.cells.filter((cell) => cell.isFirstOfBucket)).toHaveLength(9);
  });

  it("places the threshold line cleanly on a row boundary consistent with compaction state", () => {
    const below = resolveComposerContextCard({
      richContext: null,
      fallbackBreakdown: fallbackBreakdown({
        usedTokens: 156_000,
        usedPercentage: 78,
        autoCompactThreshold: 160_000,
        autoCompactTickPercent: 80,
      }),
    })!;
    expect(below.autoCompactThresholdTokens).toBe(160_000);
    const belowGrid = buildContextWaffleGrid(below);
    // 78% usage is still below 80% threshold, so the gutter line must stay at or below row 7 (87.5%)
    // rather than snapping down to row 6 (75%) and falsely showing usage past compaction.
    expect(belowGrid.thresholdRowPercent).toBe(87.5);
    expect(belowGrid.cells.filter((cell) => cell.pastThreshold)).toHaveLength(20);

    const safe = resolveComposerContextCard({
      richContext: null,
      fallbackBreakdown: fallbackBreakdown({
        usedTokens: 120_000,
        usedPercentage: 60,
        autoCompactThreshold: 160_000,
        autoCompactTickPercent: 80,
      }),
    })!;
    const safeGrid = buildContextWaffleGrid(safe);
    expect(safeGrid.thresholdRowPercent).toBe(75);
    expect(safeGrid.cells.filter((cell) => cell.pastThreshold)).toHaveLength(40);
  });

  it("handles missing maxTokens without fabricating free cells", () => {
    const base = fallbackBreakdown();
    const model = resolveComposerContextCard({
      richContext: null,
      fallbackBreakdown: {
        ...base,
        maxTokens: null,
        usedPercentage: null,
        buckets: base.buckets.map((bucket) =>
          bucket.key === "remaining" ? { ...bucket, tokens: null } : bucket,
        ),
      },
    })!;
    const grid = buildContextWaffleGrid(model);
    expect(grid.cells).toHaveLength(160);
    expect(grid.cells.some((cell) => cell.tone === "free")).toBe(false);
    expect(grid.thresholdRowPercent).toBeNull();
  });
});
