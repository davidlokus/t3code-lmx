import { describe, expect, it, vi } from "@effect/vitest";

import {
  makeUsageDayFormatter,
  preAggregateFileRecords,
  resolveModelAliases,
  UsageAggregator,
} from "./usageAggregation.ts";
import type { RateTable } from "./usagePricing.ts";
import type { UsageRecord } from "@t3tools/provider-core/server/usage";

const rates: RateTable = new Map([
  [
    "claude-fable-5",
    {
      inputCostPerToken: 1e-5,
      outputCostPerToken: 5e-5,
      cacheReadCostPerToken: 1e-6,
      cacheCreationCostPerToken: 1.25e-5,
      cacheCreation1hCostPerToken: 2e-5,
      fast: {
        inputCostPerToken: 2e-5,
        outputCostPerToken: 1e-4,
        cacheReadCostPerToken: 2e-6,
        cacheCreationCostPerToken: 2.5e-5,
        cacheCreation1hCostPerToken: 4e-5,
      },
      ultrafast: null,
      contextTiers: [],
    },
  ],
]);

function record(overrides: Partial<UsageRecord> = {}): UsageRecord {
  return {
    provider: "claude",
    timestampMs: Date.parse("2026-08-07T04:05:13.944Z"),
    model: "claude-fable-5",
    sessionId: "session-a",
    totals: {
      uncachedInputTokens: 100,
      cachedInputTokens: 1000,
      cacheCreationTokens: 10,
      outputTokens: 50,
      reasoningTokens: 0,
    },
    reportedCostUsd: null,
    speed: "standard",
    dedupeKey: null,
    ...overrides,
  };
}

function aggregate(
  records: readonly UsageRecord[],
  timeZone = "UTC",
  resolution: "day" | "hour" = "day",
) {
  const hourlyBounds =
    resolution === "hour"
      ? {
          sinceTimeMs: Date.parse("2026-08-06T04:37:00.000Z"),
          untilTimeMs: Date.parse("2026-08-07T04:37:00.000Z"),
        }
      : {};
  const aggregator = new UsageAggregator({
    timeZone,
    sinceDay: "2026-08-01",
    untilDay: "2026-08-31",
    resolution,
    ...hourlyBounds,
    rates,
  });
  for (const item of records) aggregator.add(item);
  return aggregator.finish();
}

describe("UsageAggregator", () => {
  it("filters all totals by canonical project without counting a fork's copied usage", () => {
    const worktree = "/work/fork";
    const aggregator = new UsageAggregator({
      timeZone: "UTC",
      sinceDay: "2026-08-01",
      untilDay: "2026-08-31",
      rates,
      projectFilter: { projectKey: "t3:repo" },
      resolveProject: ({ cwd }) =>
        cwd === worktree
          ? {
              project: { projectKey: "t3:repo", label: "Repo", t3ProjectId: "repo" },
              cwd,
              worktreePath: cwd,
              t3ThreadId: "thread-a",
              t3Title: "T3 title",
            }
          : { project: { projectKey: "path:/work/other", label: "Other" } },
    });
    const copy = record({ dedupeKey: "copied" });
    expect(aggregator.add(copy, "/claude")).toBe(false);
    expect(aggregator.add({ ...copy, cwd: worktree }, "/claude")).toBe(false);
    aggregator.add(
      record({ cwd: worktree, reportedCostUsd: 2 }),
      "/claude",
      undefined,
      "Native title",
    );
    aggregator.add(record({ cwd: worktree }), "/claude");

    const { buckets, projects, topSessions } = aggregator.finish();
    expect(buckets).toHaveLength(1);
    expect(buckets[0]).toMatchObject({
      records: 2,
      costSource: "modelPriced",
      costUsd: expect.closeTo(2.005625),
      providerReportedCostUsd: 2,
    });
    expect(projects).toMatchObject([
      {
        projectKey: "t3:repo",
        worktreeCount: 1,
        sessions: 1,
        records: 2,
        providerReportedCostUsd: 2,
        topModels: [{ model: "claude-fable-5", totalTokens: 2320 }],
      },
    ]);
    expect(topSessions).toMatchObject([
      {
        t3ThreadId: "thread-a",
        t3ProjectId: "repo",
        sessionId: "session-a",
        title: "T3 title",
        records: 2,
      },
    ]);
  });

  it("bounds the top sessions and ranks otherwise unpriced sessions by tokens", () => {
    const aggregator = new UsageAggregator({
      timeZone: "UTC",
      sinceDay: "2026-08-01",
      untilDay: "2026-08-31",
      rates,
      resolveProject: () => ({
        project: { projectKey: "path:/work/repo", label: "Repo", workspaceRoot: "/work/repo" },
      }),
    });
    for (let index = 0; index < 52; index++) {
      aggregator.add(
        record({
          sessionId: `session-${index}`,
          totals: { ...record().totals, outputTokens: index },
          model: "unknown-model",
          reportedCostUsd: index === 0 ? 10 : null,
        }),
      );
    }
    const { projects, topSessions } = aggregator.finish();
    expect(topSessions).toHaveLength(50);
    expect(topSessions.slice(0, 3).map(({ sessionId }) => sessionId)).toEqual([
      "session-0",
      "session-51",
      "session-50",
    ]);
    expect(topSessions.at(-1)?.sessionId).toBe("session-3");
    expect(projects[0]?.sessions).toBe(52);
  });

  it("enforces <=50 wire cap unfiltered, ranks provider-filtered sessions before cap, emits worktreeRoots, and keeps all project models", () => {
    const build = (providers?: ReadonlySet<UsageRecord["provider"]>) => {
      const aggregator = new UsageAggregator({
        timeZone: "UTC",
        sinceDay: "2026-08-01",
        untilDay: "2026-08-31",
        rates,
        ...(providers === undefined ? {} : { providers }),
        resolveProject: ({ cwd }) => ({
          project: { projectKey: "t3:repo", label: "Repo", t3ProjectId: "repo" },
          ...(cwd !== undefined ? { cwd, worktreePath: cwd } : {}),
        }),
      });
      for (let index = 0; index < 50; index++) {
        aggregator.add(
          record({
            provider: "claude",
            sessionId: `claude-${index}`,
            cwd: index % 2 === 0 ? "/work/repo-a" : "/work/repo-b",
            reportedCostUsd: 100 - index,
            model: `model-${index % 7}`,
          }),
          "/claude",
        );
      }
      for (let index = 0; index < 30; index++) {
        aggregator.add(
          record({
            provider: "omp",
            sessionId: `omp-${index}`,
            cwd: "/work/repo-c",
            reportedCostUsd: 0.5 - index * 0.01,
            model: "model-6",
          }),
          "/omp",
        );
      }
      return aggregator.finish();
    };

    const unfiltered = build();
    expect(unfiltered.topSessions).toHaveLength(50);
    expect(unfiltered.topSessions.every((session) => session.provider === "claude")).toBe(true);
    const claudeProject = unfiltered.projects.find((entry) => entry.provider === "claude");
    const ompProject = unfiltered.projects.find((entry) => entry.provider === "omp");
    expect(claudeProject?.worktreeCount).toBe(2);
    expect(claudeProject?.worktreeRoots).toEqual(["/work/repo-a", "/work/repo-b"]);
    expect(ompProject?.worktreeCount).toBe(1);
    expect(ompProject?.worktreeRoots).toEqual(["/work/repo-c"]);
    expect(claudeProject?.topModels).toHaveLength(7);

    const ompOnly = build(new Set(["omp"]));
    expect(ompOnly.topSessions).toHaveLength(30);
    expect(ompOnly.topSessions.every((session) => session.provider === "omp")).toBe(true);
    expect(ompOnly.buckets.every((bucket) => bucket.provider === "omp")).toBe(true);
  });

  it("uses exact MTD bounds without turning daily results into hourly buckets", () => {
    const sinceTimeMs = Date.parse("2026-08-01T00:00:00Z");
    const untilTimeMs = Date.parse("2026-08-07T12:00:00Z");
    const aggregator = new UsageAggregator({
      timeZone: "UTC",
      sinceDay: "2026-08-01",
      untilDay: "2026-08-07",
      resolution: "day",
      sinceTimeMs,
      untilTimeMs,
      rates,
    });
    expect(aggregator.add(record({ timestampMs: sinceTimeMs }))).toBe(true);
    expect(aggregator.add(record({ timestampMs: untilTimeMs }))).toBe(false);
    expect(aggregator.finish().buckets).toMatchObject([{ day: "2026-08-01", records: 1 }]);
  });

  it("splits a bucket's cost by category and speed", () => {
    const [bucket] = aggregate([record(), record({ speed: "fast" })]).buckets;

    expect(bucket).toMatchObject({
      costUsd: expect.closeTo(0.016875),
      categoryCostUsd: {
        input: expect.closeTo(0.003),
        cacheRead: expect.closeTo(0.003),
        cacheWrite: expect.closeTo(0.000375),
        output: expect.closeTo(0.0075),
      },
      fastCostUsd: expect.closeTo(0.01125),
      speedPremiumUsd: expect.closeTo(0.005625),
    });
    expect(bucket).not.toHaveProperty("ultrafastCostUsd");
  });

  it("merges partial copies of a key by channel maximum in the first copy's bucket", () => {
    const zeroTotals = {
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
    };
    const partial = record({
      dedupeKey: "msg_1:",
      speed: "fast",
      reportedCostUsd: 1,
      totals: { ...record().totals, cachedInputTokens: 1200, outputTokens: 3, reasoningTokens: 5 },
    });
    const complete = record({
      dedupeKey: "msg_1:",
      model: "claude-fable-5[1m]",
      timestampMs: Date.parse("2026-08-08T12:00:00Z"),
      sessionId: "session-fork",
      reportedCostUsd: 2,
      totals: {
        uncachedInputTokens: 2,
        cachedInputTokens: 1000,
        cacheCreationTokens: 40,
        outputTokens: 264,
        reasoningTokens: 135,
      },
    });
    const zero = { ...partial, totals: zeroTotals, reportedCostUsd: null };
    const merged = {
      reportedCostUsd: 2,
      totals: { ...complete.totals, uncachedInputTokens: 100, cachedInputTokens: 1200 },
    };

    for (const copies of [
      [zero, partial, complete, complete],
      [complete, partial, zero, zero],
    ]) {
      const aggregator = new UsageAggregator({
        timeZone: "UTC",
        sinceDay: "2026-08-01",
        untilDay: "2026-08-31",
        rates,
      });
      copies.forEach((copy, index) => aggregator.add(copy, `${index}.jsonl`));
      const result = aggregator.finish();
      const expected = aggregate([{ ...copies[0]!, ...merged }]).buckets[0];

      expect(result.buckets).toEqual([{ ...expected, sourcePath: "0.jsonl" }]);
    }
  });

  it("buckets by the day in the requested time zone", () => {
    const utc = aggregate([record()], "UTC");
    const losAngeles = aggregate([record()], "America/Los_Angeles");

    expect(utc.buckets[0]?.day).toBe("2026-08-07");
    expect(losAngeles.buckets[0]?.day).toBe("2026-08-06");
  });

  it("splits an hourly request into fixed buckets anchored to its exact start", () => {
    const result = aggregate(
      [
        record({ timestampMs: Date.parse("2026-08-07T02:40:13.944Z") }),
        record({ timestampMs: Date.parse("2026-08-07T03:40:13.944Z") }),
      ],
      "America/Los_Angeles",
      "hour",
    );

    expect(result.buckets.map((bucket) => [bucket.day, bucket.hourStart])).toEqual([
      ["2026-08-06", "2026-08-07T02:37:00.000Z"],
      ["2026-08-06", "2026-08-07T03:37:00.000Z"],
    ]);
  });

  it("keeps reported costs separate from cache savings coverage without a model rate", () => {
    const result = aggregate([record({ model: "kimi-k3" })]);

    expect(result.buckets[0]?.costUsd).toBe(0);
    expect(result.buckets[0]?.costSource).toBe("unpriced");
    expect(result.buckets[0]?.unpricedRecords).toBe(1);
    expect(result.buckets[0]?.totals.outputTokens).toBe(50);

    const reported = record({ model: "kimi-k3", reportedCostUsd: 2 });
    const rows = [reported, { ...reported, rateModel: "claude-fable-5" }];
    const options = { timeZone: "UTC", rates, sinceDay: "2026-08-01", untilDay: "2026-08-31" };
    const cached = new UsageAggregator(options);
    for (const entry of preAggregateFileRecords(rows, options).buckets) {
      cached.addPreAggregated(entry);
    }
    const direct = aggregate(rows).buckets;
    expect(cached.finish().buckets).toEqual(direct);
    expect(direct[0]).toMatchObject({
      costUsd: 4,
      unpricedRecords: 0,
      pricedCachedInputTokens: 1000,
      cacheSavingsUsd: expect.closeTo(0.009),
    });
  });

  it("folds a mapped model into its target and prices it there", () => {
    const aggregator = new UsageAggregator({
      timeZone: "UTC",
      sinceDay: "2026-08-01",
      untilDay: "2026-08-31",
      rates,
      modelAliases: resolveModelAliases({ "example-preview": "claude-fable-5" }),
      rateModel: () => "claude-fable",
    });
    aggregator.add(record());
    aggregator.add(record({ model: "example-preview", rateModel: "example-preview-high" }));
    const result = aggregator.finish();

    expect(result.buckets).toHaveLength(1);
    expect(result.buckets[0]?.model).toBe("claude-fable-5");
    expect(result.buckets[0]?.records).toBe(2);
    expect(result.buckets[0]?.costUsd).toBeCloseTo(0.00925, 9);
    expect(result.buckets[0]?.unpricedRecords).toBe(0);
  });

  it("keeps sessions when a file switches model and then returns", () => {
    const rows = [
      record(),
      record({ sessionId: "s2" }),
      record({ model: "other" }),
      record({ sessionId: "s3" }),
    ];
    const { buckets } = preAggregateFileRecords(rows, { rates, timeZone: "UTC" });
    expect(buckets.map((b) => [b.model, b.records, b.sessionIds])).toEqual([
      ["claude-fable-5", 3, ["session-a", "s2", "s3"]],
      ["other", 1, ["session-a"]],
    ]);
  });

  it("matches per-record buckets, projects, and topSessions when replaying pre-aggregated rollups", () => {
    const t0 = Date.parse("2026-08-07T04:05:13.944Z");
    const t1 = Date.parse("2026-08-07T04:06:00.000Z");
    const outOfWindow = Date.parse("2026-07-31T23:59:59.000Z");
    const rows = [
      record({ timestampMs: outOfWindow, cwd: "/work/old", sessionId: "s-old" }),
      record({ timestampMs: t0, cwd: "/work/a", sessionId: "s1", model: "example-preview" }),
      record({ timestampMs: t1, cwd: "/work/b", sessionId: "s1", model: "unknown-model" }),
      // Equal timestamp tie-breaker back to /work/a should win over /work/b.
      record({ timestampMs: t1, cwd: "/work/a", sessionId: "s1", reportedCostUsd: 1.5 }),
      record({ timestampMs: t0, cwd: "/work/b", sessionId: "", model: "claude-fable-5" }),
      record({ timestampMs: t0, sessionId: "s2", model: "excluded-model" }),
    ];
    const modelAliases = resolveModelAliases({ "example-preview": "claude-fable-5" });
    const modelFilter = { exclude: [{ model: "excluded-model" }] };
    const resolveProject = ({ cwd }: { cwd?: string }) =>
      cwd === "/work/a"
        ? {
            project: { projectKey: "t3:a", label: "A", t3ProjectId: "a", workspaceRoot: "/work/a" },
            cwd,
            worktreePath: "/work/a-wt",
            t3ThreadId: "thread-a",
            t3Title: "Thread A",
          }
        : cwd === "/work/b"
          ? {
              project: { projectKey: "path:/work/b", label: "B", workspaceRoot: "/work/b" },
              cwd,
            }
          : {
              project: {
                projectKey: "unattributed",
                label: "Unattributed",
                unattributed: true as const,
              },
            };
    const titles = new Map([["s1", "Native S1"]]);

    const direct = new UsageAggregator({
      timeZone: "UTC",
      sinceDay: "2026-08-01",
      untilDay: "2026-08-31",
      rates,
      modelAliases,
      modelFilter,
      resolveProject,
    });
    for (const row of rows) direct.add(row, "/claude", undefined, titles.get(row.sessionId));

    const rollup = preAggregateFileRecords(rows, {
      timeZone: "UTC",
      rates,
      modelAliases,
      modelFilter,
    });
    const replayed = new UsageAggregator({
      timeZone: "UTC",
      sinceDay: "2026-08-01",
      untilDay: "2026-08-31",
      rates,
      modelAliases,
      modelFilter,
      resolveProject,
    });
    expect(replayed.acceptsPreAggregated).toBe(true);
    for (const bucket of rollup.buckets) replayed.addPreAggregated(bucket, "/claude");
    replayed.addPreAggregatedAttributions(rollup.attributions, "/claude", titles);

    const expected = direct.finish();
    const actual = replayed.finish();
    expect(actual.buckets).toEqual(expected.buckets);
    expect(actual.projects).toEqual(expected.projects);
    expect(actual.topSessions).toEqual(expected.topSessions);
  });
});

describe("makeUsageDayFormatter", () => {
  it("reuses Intl results across a non-UTC day", () => {
    const dayStart = Date.UTC(2026, 9, 14);
    const timestamps = Array.from({ length: 96 }, (_, i) => dayStart + i * 15 * 60 * 1000 + 1000);
    const toDay = makeUsageDayFormatter("America/New_York");
    using format = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    const labels = timestamps.map(toDay);
    expect(new Set(labels)).toEqual(new Set(["2026-10-13", "2026-10-14"]));
    expect(format.mock.calls.length).toBeGreaterThan(0);
    expect(format.mock.calls.length).toBeLessThanOrEqual(8);
  });

  it("keeps exact labels when a clock rollback crosses back over midnight", () => {
    // St. John's fell back from 00:01 to 23:01 on 2010-11-07, re-entering November 6.
    const toDay = makeUsageDayFormatter("America/St_Johns");
    expect(toDay(Date.parse("2010-11-07T02:35:00Z"))).toBe("2010-11-06");
    expect(toDay(Date.parse("2010-11-07T02:00:00Z"))).toBe("2010-11-06");
    expect(toDay(Date.parse("2010-11-07T02:30:30Z"))).toBe("2010-11-07");
  });
});

it("counts a forked session's shared usage once, as T3 Code's when it ran either fork", () => {
  const aggregator = new UsageAggregator({
    timeZone: "UTC",
    sinceDay: "2026-08-01",
    untilDay: "2026-08-31",
    rates,
    t3Sessions: new Set(["t3-fork"]),
  });
  aggregator.add(record({ sessionId: "original", dedupeKey: "shared" }));
  aggregator.add(record({ sessionId: "t3-fork", dedupeKey: "shared" }));
  aggregator.add(record({ sessionId: "elsewhere", dedupeKey: "own" }));
  const [bucket] = aggregator.finish().buckets;
  expect(bucket?.records).toBe(2);
  expect(bucket?.t3CostUsd).toBeCloseTo(bucket!.costUsd / 2);
});
