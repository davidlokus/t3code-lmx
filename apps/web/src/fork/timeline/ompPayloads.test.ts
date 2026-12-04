import { describe, expect, it } from "vite-plus/test";

import {
  aggregateSubagentUsage,
  computeCompactionReductionPct,
  extractOmpDiagnosticsMeta,
  extractOmpEvalMeta,
  extractOmpReadMeta,
  extractOmpSkillMeta,
  extractOmpSkillName,
  extractOmpWaitMeta,
  extractOmpWebReadUrl,
  extractReasoningHeadline,
  formatCompactTokenCount,
  formatSlowToolDuration,
  formatSubagentUsageMetrics,
  formatUsdCost,
  parsePlanStructure,
  parseTodoPhasePrefix,
  segmentOmpSkillEntries,
  splitSubagentTitleRole,
} from "./ompPayloads";

const structured = (structuredContent: unknown) => ({ structuredContent });

// None of these carry an OMP payload, so every extractor must degrade to null.
const NON_OMP_OUTPUTS: ReadonlyArray<unknown> = [
  null,
  undefined,
  42,
  "plain output text",
  [],
  {},
  { structuredContent: null },
  { structuredContent: "not a record" },
  { structuredContent: { ompRead: 7, ompEval: 7, ompWait: 7, ompDiagnostics: 7, ompSkillMeta: 7 } },
];

describe("OMP structured payload parsing", () => {
  it("returns null for every non-OMP or malformed output", () => {
    expect(NON_OMP_OUTPUTS.map(extractOmpReadMeta)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(NON_OMP_OUTPUTS.map(extractOmpEvalMeta)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(NON_OMP_OUTPUTS.map(extractOmpWaitMeta)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(NON_OMP_OUTPUTS.map(extractOmpDiagnosticsMeta)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(NON_OMP_OUTPUTS.map(extractOmpSkillMeta)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it("reads a directory listing from ompRead", () => {
    expect(
      extractOmpReadMeta(
        structured({
          ompRead: { isDirectory: true, path: "skill://", lines: 12, truncated: true },
        }),
      ),
    ).toEqual({ isDirectory: true, path: "skill://", lineCount: 12, truncated: true });
  });

  it("defaults missing ompRead fields instead of throwing", () => {
    expect(extractOmpReadMeta(structured({ ompRead: {} }))).toEqual({
      isDirectory: false,
      path: null,
      lineCount: null,
      truncated: false,
    });
  });

  it("parses eval cells and drops the ones without code", () => {
    expect(
      extractOmpEvalMeta(
        structured({
          ompEval: {
            language: "python",
            title: "probe the cache",
            cells: [
              { id: "a", code: "print(1)", output: "1", images: [{ id: "i" }] },
              { language: "bash", code: "ls" },
              { language: "bash" },
              "not a record",
              null,
            ],
          },
        }),
      ),
    ).toEqual({
      language: "python",
      title: "probe the cache",
      cells: [
        {
          id: "a",
          language: null,
          title: null,
          code: "print(1)",
          output: "1",
          imageCount: 1,
        },
        { id: "cell-1", language: "bash", title: null, code: "ls", output: null, imageCount: 0 },
      ],
    });
  });

  it("synthesizes one eval cell when the payload carries code at the top level", () => {
    expect(
      extractOmpEvalMeta(structured({ ompEval: { lang: "ts", source: "const a = 1;" } })),
    ).toEqual({
      language: "ts",
      title: null,
      cells: [
        {
          id: "cell-0",
          language: "ts",
          title: null,
          code: "const a = 1;",
          output: null,
          imageCount: 0,
        },
      ],
    });
  });

  it("returns null when an eval payload has no renderable code", () => {
    expect(extractOmpEvalMeta(structured({ ompEval: { cells: [{ title: "empty" }] } }))).toBeNull();
  });

  it("parses wait jobs, unknown statuses and the interrupted flag", () => {
    expect(
      extractOmpWaitMeta(
        structured({
          ompWait: {
            interrupted: true,
            jobs: [
              { id: "j1", label: "build", type: "shell", status: "completed", durationMs: 1200 },
              { name: "tests", status: "RUNNING" },
              { id: "j3", status: "weird", error: "boom" },
              { status: "failed" },
              7,
            ],
          },
        }),
      ),
    ).toEqual({
      interrupted: true,
      jobs: [
        {
          id: "j1",
          label: "build",
          kind: "shell",
          status: "completed",
          durationMs: 1200,
          error: null,
        },
        {
          id: "job-1",
          label: "tests",
          kind: null,
          status: "running",
          durationMs: null,
          error: null,
        },
        { id: "j3", label: "j3", kind: null, status: "unknown", durationMs: null, error: "boom" },
      ],
    });
  });

  it("returns null for an empty wait payload unless it was interrupted", () => {
    expect(extractOmpWaitMeta(structured({ ompWait: { jobs: [] } }))).toBeNull();
    expect(extractOmpWaitMeta(structured({ ompWait: { jobs: [], interrupted: true } }))).toEqual({
      jobs: [],
      interrupted: true,
    });
  });

  it("parses diagnostics with severities, counts and locations", () => {
    expect(
      extractOmpDiagnosticsMeta(
        structured({
          ompDiagnostics: {
            server: "typescript",
            summary: "2 problems",
            diagnostics: [
              { severity: "ERROR", message: "type mismatch", file: "a.ts", line: 3, column: 7 },
              { severity: "warning", message: "unused", path: "b.ts", line: 1 },
              { severity: "hint", message: "style", fileName: "c.ts" },
              { severity: "nope", message: "unknown severity" },
              { severity: "error" },
              null,
            ],
          },
        }),
      ),
    ).toEqual({
      server: "typescript",
      summary: "2 problems",
      diagnostics: [
        { id: "0", severity: "error", message: "type mismatch", location: "a.ts:3:7" },
        { id: "1", severity: "warning", message: "unused", location: "b.ts:1" },
        { id: "2", severity: "hint", message: "style", location: "c.ts" },
        { id: "3", severity: "unknown", message: "unknown severity", location: null },
      ],
      errorCount: 1,
      warningCount: 1,
    });
  });

  it("keeps an empty diagnostics payload so the card can say there is nothing to show", () => {
    expect(extractOmpDiagnosticsMeta(structured({ ompDiagnostics: {} }))).toEqual({
      server: null,
      summary: null,
      diagnostics: [],
      errorCount: 0,
      warningCount: 0,
    });
  });

  it("parses skill metadata and rejects an empty record", () => {
    expect(
      extractOmpSkillMeta(
        structured({ ompSkillMeta: { name: "firecrawl", description: "scrape" } }),
      ),
    ).toEqual({ name: "firecrawl", description: "scrape" });
    expect(extractOmpSkillMeta(structured({ ompSkillMeta: {} }))).toBeNull();
  });
});

describe("OMP read targets", () => {
  it("accepts only http and https targets", () => {
    expect(extractOmpWebReadUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(extractOmpWebReadUrl("  http://example.com  ")).toBe("http://example.com");
    expect(extractOmpWebReadUrl("skill://firecrawl")).toBeNull();
    expect(extractOmpWebReadUrl("file:///etc/passwd")).toBeNull();
    expect(extractOmpWebReadUrl("javascript:alert(1)")).toBeNull();
    expect(extractOmpWebReadUrl("src/index.ts")).toBeNull();
    expect(extractOmpWebReadUrl(42)).toBeNull();
    expect(extractOmpWebReadUrl(null)).toBeNull();
  });

  it("reads the skill name of a skill URI", () => {
    expect(extractOmpSkillName("skill://openviking-memory")).toBe("openviking-memory");
    expect(extractOmpSkillName("skill://nested/dir/firecrawl")).toBe("firecrawl");
    expect(extractOmpSkillName("https://example.com")).toBeNull();
    expect(extractOmpSkillName("src/index.ts")).toBeNull();
    expect(extractOmpSkillName(undefined)).toBeNull();
  });
});

describe("skill clustering", () => {
  it("clusters two or more consecutive non-failed skill reads", () => {
    expect(
      segmentOmpSkillEntries([
        { id: "1", skill: true, failed: false },
        { id: "2", skill: true, failed: false },
        { id: "3", skill: true, failed: false },
      ]),
    ).toEqual([{ kind: "cluster", entryIds: ["1", "2", "3"] }]);
  });

  it("leaves a lone skill read and every failed read individually visible", () => {
    expect(
      segmentOmpSkillEntries([
        { id: "1", skill: true, failed: false },
        { id: "2", skill: true, failed: true },
        { id: "3", skill: true, failed: false },
        { id: "4", skill: true, failed: false },
        { id: "5", skill: false, failed: false },
      ]),
    ).toEqual([
      { kind: "single", entryId: "1" },
      { kind: "single", entryId: "2" },
      { kind: "cluster", entryIds: ["3", "4"] },
      { kind: "single", entryId: "5" },
    ]);
  });

  it("returns no segments for an empty group", () => {
    expect(segmentOmpSkillEntries([])).toEqual([]);
  });
});

describe("reasoning headline", () => {
  it("extracts a leading bold headline in both standalone and labelled form", () => {
    expect(extractReasoningHeadline("**Checking the GitHub URL**\nthen the body")).toBe(
      "Checking the GitHub URL",
    );
    expect(extractReasoningHeadline("**Analyzing schema**: next step")).toBe("Analyzing schema");
    expect(extractReasoningHeadline("\n\n  **Trimmed** body")).toBe("Trimmed");
  });

  it("returns null without a usable headline", () => {
    expect(extractReasoningHeadline("plain reasoning")).toBeNull();
    expect(extractReasoningHeadline("**a** too short")).toBeNull();
    expect(extractReasoningHeadline(`**${"x".repeat(121)}**`)).toBeNull();
    expect(extractReasoningHeadline("")).toBeNull();
    expect(extractReasoningHeadline(null)).toBeNull();
    expect(extractReasoningHeadline(undefined)).toBeNull();
  });
});

describe("todo phase prefixes", () => {
  it("splits bracket and named phase prefixes", () => {
    expect(parseTodoPhasePrefix("[Phase 1] Wire the parser")).toEqual({
      phase: "Phase 1",
      label: "Wire the parser",
    });
    expect(parseTodoPhasePrefix("[Setup] - install deps")).toEqual({
      phase: "Setup",
      label: "install deps",
    });
    expect(parseTodoPhasePrefix("Phase 2: add tests")).toEqual({
      phase: "Phase 2",
      label: "add tests",
    });
    expect(parseTodoPhasePrefix("phase 3.1 - polish")).toEqual({
      phase: "phase 3.1",
      label: "polish",
    });
  });

  it("keeps plain steps and checkbox markers untouched", () => {
    expect(parseTodoPhasePrefix("Wire the parser")).toEqual({
      phase: null,
      label: "Wire the parser",
    });
    expect(parseTodoPhasePrefix("[x] done already")).toEqual({
      phase: null,
      label: "[x] done already",
    });
    expect(parseTodoPhasePrefix("  spaced step  ")).toEqual({ phase: null, label: "spaced step" });
  });
});

describe("plan structure", () => {
  it("collects H2 and H3 sections and counts list items", () => {
    expect(
      parsePlanStructure(
        [
          "# Migration plan",
          "## Goals",
          "- keep the API",
          "- ship the migration",
          "### Risks",
          "1. rollback window",
          "## Rollout",
          "text without a list",
        ].join("\n"),
      ),
    ).toEqual({
      sections: [
        { id: "section-0", level: 2, title: "Goals" },
        { id: "section-1", level: 3, title: "Risks" },
        { id: "section-2", level: 2, title: "Rollout" },
      ],
      itemCount: 3,
    });
  });

  it("ignores headings and list markers inside fenced code", () => {
    expect(
      parsePlanStructure(
        ["## Real", "```md", "## Fake", "- fake item", "```", "- real item"].join("\n"),
      ),
    ).toEqual({
      sections: [{ id: "section-0", level: 2, title: "Real" }],
      itemCount: 1,
    });
  });

  it("returns an empty structure for an empty plan", () => {
    expect(parsePlanStructure("")).toEqual({ sections: [], itemCount: 0 });
  });
});

describe("subagent title and role", () => {
  it("splits the OMP role prefixes from a title", () => {
    expect(splitSubagentTitleRole("Explore: Audit auth middleware")).toEqual({
      role: "Explore",
      title: "Audit auth middleware",
    });
    expect(splitSubagentTitleRole("[researcher] Inspect API")).toEqual({
      role: "researcher",
      title: "Inspect API",
    });
    expect(splitSubagentTitleRole("reviewer \u2014 Check diff")).toEqual({
      role: "reviewer",
      title: "Check diff",
    });
    expect(splitSubagentTitleRole("code reviewer - Check diff")).toEqual({
      role: "code reviewer",
      title: "Check diff",
    });
  });

  it("keeps titles that carry no role prefix", () => {
    expect(splitSubagentTitleRole("Native Audit (scout)")).toEqual({
      role: null,
      title: "Native Audit (scout)",
    });
    expect(splitSubagentTitleRole("Fix the parser - now")).toEqual({
      role: null,
      title: "Fix the parser - now",
    });
    expect(splitSubagentTitleRole("  ")).toEqual({ role: null, title: "" });
  });
});

describe("subagent usage metrics", () => {
  it("formats every metric and derives the context percentage", () => {
    expect(
      formatSubagentUsageMetrics({
        toolUses: 12,
        totalTokens: 48_200,
        costUsd: 0.04,
        contextTokens: 90_000,
        contextWindow: 200_000,
      }),
    ).toEqual({
      toolUses: 12,
      totalTokens: 48_200,
      costUsd: 0.04,
      contextPct: 45,
      contextLevel: "normal",
    });
  });

  it("falls back to input plus output tokens", () => {
    expect(formatSubagentUsageMetrics({ inputTokens: 1_000, outputTokens: 250 })).toMatchObject({
      totalTokens: 1_250,
    });
  });

  it("marks context utilization at the warning and destructive thresholds", () => {
    expect(formatSubagentUsageMetrics({ contextTokens: 75, contextWindow: 100 })).toMatchObject({
      contextPct: 75,
      contextLevel: "warning",
    });
    expect(formatSubagentUsageMetrics({ contextTokens: 90, contextWindow: 100 })).toMatchObject({
      contextPct: 90,
      contextLevel: "destructive",
    });
    expect(formatSubagentUsageMetrics({ contextTokens: 74, contextWindow: 100 })).toMatchObject({
      contextLevel: "normal",
    });
  });

  it("never divides by a zero or missing context window and clamps the percentage", () => {
    expect(formatSubagentUsageMetrics({ contextTokens: 10, contextWindow: 0 })).toBeNull();
    expect(formatSubagentUsageMetrics({ toolUses: 1, contextTokens: 10 })).toMatchObject({
      contextPct: null,
      contextLevel: "normal",
    });
    expect(formatSubagentUsageMetrics({ contextTokens: 500, contextWindow: 100 })).toMatchObject({
      contextPct: 100,
    });
  });

  it("returns null when a usage record carries no metric", () => {
    expect(formatSubagentUsageMetrics({})).toBeNull();
    expect(formatSubagentUsageMetrics({ durationMs: 10 })).toBeNull();
    expect(formatSubagentUsageMetrics(null)).toBeNull();
    expect(formatSubagentUsageMetrics("usage")).toBeNull();
    expect(formatSubagentUsageMetrics({ toolUses: -1, costUsd: Number.NaN })).toBeNull();
  });

  it("aggregates member usage and skips the meaningless context percentage", () => {
    expect(
      aggregateSubagentUsage([
        { toolUses: 2, totalTokens: 1_000, costUsd: 0.01, contextTokens: 10, contextWindow: 100 },
        { toolUses: 3, totalTokens: 2_000, costUsd: 0.02 },
        null,
        {},
      ]),
    ).toEqual({
      toolUses: 5,
      totalTokens: 3_000,
      costUsd: 0.03,
      contextPct: null,
      contextLevel: "normal",
    });
  });

  it("aggregates only the metrics its members actually reported", () => {
    expect(aggregateSubagentUsage([{ toolUses: 2 }, { toolUses: 3 }])).toEqual({
      toolUses: 5,
      totalTokens: null,
      costUsd: null,
      contextPct: null,
      contextLevel: "normal",
    });
    expect(aggregateSubagentUsage([])).toBeNull();
    expect(aggregateSubagentUsage([null, undefined])).toBeNull();
  });
});

describe("numeric presentation helpers", () => {
  it("formats compact token counts", () => {
    expect(formatCompactTokenCount(0)).toBe("0");
    expect(formatCompactTokenCount(999)).toBe("999");
    expect(formatCompactTokenCount(48_200)).toBe("48.2k");
    expect(formatCompactTokenCount(150_000)).toBe("150k");
    expect(formatCompactTokenCount(1_200_000)).toBe("1.2M");
    expect(formatCompactTokenCount(-5)).toBe("0");
    expect(formatCompactTokenCount(Number.NaN)).toBe("0");
  });

  it("formats USD cost", () => {
    expect(formatUsdCost(0.04)).toBe("$0.04");
    expect(formatUsdCost(0.004)).toBe("<$0.01");
    expect(formatUsdCost(0)).toBe("<$0.01");
    expect(formatUsdCost(12.345)).toBe("$12.35");
    expect(formatUsdCost(1_234.5)).toBe("$1235");
    expect(formatUsdCost(-1)).toBe("$0.00");
  });

  it("labels only settled tools that took at least five seconds", () => {
    expect(formatSlowToolDuration(4_999)).toBeNull();
    expect(formatSlowToolDuration(5_000)).toBe("5.0s");
    expect(formatSlowToolDuration(12_400)).toBe("12.4s");
    expect(formatSlowToolDuration(59_950)).toBe("1m 00s");
    expect(formatSlowToolDuration(90_000)).toBe("1m 30s");
    expect(formatSlowToolDuration(119_960)).toBe("2m 00s");
    expect(formatSlowToolDuration(null)).toBeNull();
    expect(formatSlowToolDuration(undefined)).toBeNull();
    expect(formatSlowToolDuration(Number.NaN)).toBeNull();
  });

  it("computes the compaction reduction only for a real decrease", () => {
    expect(computeCompactionReductionPct(100, 36)).toBe(64);
    expect(computeCompactionReductionPct(100, 100)).toBeNull();
    expect(computeCompactionReductionPct(100, 120)).toBeNull();
    expect(computeCompactionReductionPct(100, 0)).toBeNull();
    expect(computeCompactionReductionPct(0, 0)).toBeNull();
    expect(computeCompactionReductionPct(Number.NaN, 1)).toBeNull();
  });
});
