import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { deriveSessionTelemetryMetrics } from "../hud/hudMetrics.logic";
import type {
  AntigravityContextCategory,
  AntigravityContextTelemetry,
  AntigravityRequestTelemetry,
  AntigravitySessionTelemetryResult,
} from "./antigravityTelemetryTypes";
import { ComposerContextCard } from "./ComposerContextCard";
import type { ComposerContextFallbackBreakdown } from "./composerContextCard.logic";
import { ComposerSessionStatsCard } from "./ComposerSessionStatsCard";
import type { ComposerFallbackSession } from "./composerSessionStats.logic";
import { ComposerSpeedControl } from "./ComposerSpeedControl";

const EMPTY_SESSION: ComposerFallbackSession = deriveSessionTelemetryMetrics({
  projection: null,
  contextWindow: null,
  nowMs: 0,
});

function category(
  key: string,
  label: string,
  tokens: number,
  percent: number | null,
  extra: Partial<AntigravityContextCategory> = {},
): AntigravityContextCategory {
  return {
    key,
    label,
    tokens,
    reportedTokens: tokens,
    percent,
    tone: "active",
    children: [],
    ...extra,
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
    hasOrchestrator: true,
    models: [
      {
        key: "planner",
        role: "planner",
        shortName: "Opus",
        fullName: "Claude Opus 4.6 (Thinking)",
        usedTokens: 218_000,
        maxTokens: 512_000,
        usedPercent: 42.6,
        compactions: 2,
        isCurrent: true,
      },
      {
        key: "executor",
        role: "execution",
        shortName: "Flash",
        fullName: "Gemini 3 Flash",
        usedTokens: 90_000,
        maxTokens: 100_000,
        usedPercent: 90,
        compactions: 0,
        isCurrent: false,
      },
    ],
    categories: [
      category("free", "Remaining space", 294_000, 57.4, { tone: "free" }),
      category("tools", "Tools", 20_000, 3.9, {
        children: [
          { label: "run_command", tokens: 12_000, percent: 2.3 },
          { label: "view_file", tokens: 8_000, percent: 1.6 },
        ],
      }),
      category("system_prompt", "System Prompt", 15_000, 2.9),
      category("chat_messages", "Chat Messages", 183_000, 35.7),
    ],
    ...overrides,
  };
}

function fallbackBreakdown(): NonNullable<ComposerContextFallbackBreakdown> {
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
    cacheSplit: null,
  };
}

function request(overrides: Partial<AntigravityRequestTelemetry>): AntigravityRequestTelemetry {
  return {
    id: "req",
    index: 0,
    timestampMs: null,
    model: "Claude Sonnet 4.6 (Thinking)",
    role: "main",
    kind: "generation",
    inputTokens: 1_000,
    cacheReadTokens: 9_000,
    outputTokens: 285,
    thinkingTokens: 0,
    ttftMs: 9_400,
    streamingMs: null,
    durationMs: 3_000,
    tpsDurationMs: null,
    tps: 80,
    wholeTps: null,
    tpsMode: "stream",
    retries: 0,
    retryErrors: [],
    error: "",
    ...overrides,
  };
}

function richSession(
  overrides: Partial<AntigravitySessionTelemetryResult> = {},
): AntigravitySessionTelemetryResult {
  return {
    available: true,
    conversationId: "conv-1",
    modelName: "Claude Sonnet 4.6 (Thinking)",
    updatedAt: "2026-12-03T00:00:00.000Z",
    context: null,
    stats: {
      turnCount: 3,
      stepCount: 8,
      totalTokens: 30_855,
      inputTokens: 3_000,
      cacheReadTokens: 27_000,
      outputTokens: 855,
      thinkingTokens: 200,
      cacheHitPercent: 90,
      tps: 92,
      peakTps: 140,
      latestTps: 188.2,
      avgTtftMs: 1_500,
      p50TtftMs: 1_200,
      p90TtftMs: 2_800,
      lastTtftMs: 9_400,
      modelTimeMs: 42_000,
      toolTimeMs: 7_000,
      requestCount: 3,
      errorCount: 1,
      retryCount: 0,
      toolCount: 11,
    },
    recentRequests: [
      request({ tps: 40 }),
      request({ tps: 120, model: "Gemini Mystery", tpsMode: "whole" }),
      request({ tps: 80, retries: 2, retryErrors: ["overloaded"] }),
    ],
    ...overrides,
  };
}

describe("ComposerContextCard", () => {
  it("links bar segments and rows on hover and expands category children", async () => {
    await using screen = await render(
      <ComposerContextCard richContext={richContext()} fallbackBreakdown={null} />,
    );

    await expect
      .element(screen.getByTestId("composer-context-used"))
      .toMatchTextContent("Used 42.6%");
    await expect
      .element(screen.getByTestId("composer-context-capacity"))
      .toMatchTextContent("218k / 512k");
    await expect
      .element(screen.getByTestId("composer-context-bar"))
      .toHaveAttribute("aria-valuenow", "42.6");
    await expect
      .element(screen.getByTestId("composer-context-bar"))
      .toHaveAttribute("data-waffle-grid", "true");
    expect(
      screen.getByTestId("composer-context-bar").element().querySelectorAll("[data-waffle-cell]"),
    ).toHaveLength(160);
    await expect
      .element(screen.getByTestId("composer-context-threshold-line"))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByTestId("composer-context-estimated-note"))
      .not.toBeInTheDocument();

    const rows = screen.getByTestId("composer-context-rows");
    await expect
      .element(rows)
      .toMatchTextContent(/Messages.*System prompt.*System tools.*Remaining space/u);

    await userEvent.hover(screen.getByTestId("composer-context-segment-chat_messages"));
    await expect
      .element(screen.getByTestId("composer-context-row-chat_messages"))
      .toHaveAttribute("data-state", "active");
    await expect
      .element(screen.getByTestId("composer-context-row-tools"))
      .toHaveAttribute("data-state", "dimmed");
    await expect
      .element(screen.getByTestId("composer-context-segment-tools"))
      .toHaveClass("opacity-35");

    await userEvent.hover(screen.getByTestId("composer-context-row-system_prompt"));
    await expect
      .element(screen.getByTestId("composer-context-segment-system_prompt"))
      .toHaveAttribute("data-state", "active");
    await userEvent.unhover(screen.getByTestId("composer-context-row-system_prompt"));
    await expect
      .element(screen.getByTestId("composer-context-segment-chat_messages"))
      .toHaveAttribute("data-state", "idle");

    const toolsRow = screen.getByTestId("composer-context-row-tools");
    await expect.element(toolsRow).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toolsRow);
    await expect.element(toolsRow).toHaveAttribute("aria-expanded", "true");
    await expect
      .element(screen.getByTestId("composer-context-children-tools"))
      .toMatchTextContent(/run_command.*12k.*2\.3%.*view_file/u);
    await userEvent.click(toolsRow);
    await expect
      .element(screen.getByTestId("composer-context-children-tools"))
      .not.toBeInTheDocument();
  });

  it("shows the step cache split and orchestrator models", async () => {
    await using screen = await render(
      <ComposerContextCard richContext={richContext()} fallbackBreakdown={null} />,
    );

    await expect
      .element(screen.getByTestId("composer-context-step-cache-row-cached"))
      .toMatchTextContent(/Cached context.*198k.*99\.0%/u);
    await expect
      .element(screen.getByTestId("composer-context-step-cache-row-new"))
      .toMatchTextContent(/New input this step.*2k.*1\.0%/u);
    await expect
      .element(screen.getByTestId("composer-context-model-planner"))
      .toMatchTextContent(/Plan.*Opus.*Active.*2.*42\.6%/u);
    await expect
      .element(screen.getByTestId("composer-context-model-executor"))
      .toMatchTextContent(/Exec.*Flash.*90\.0%.*90k \/ 100k/u);
  });

  it("marks pending and past compactions", async () => {
    await using screen = await render(
      <ComposerContextCard
        richContext={richContext({ compactedPending: true, preCompactPercent: 88 })}
        fallbackBreakdown={null}
      />,
    );

    await expect
      .element(screen.getByTestId("composer-context-badge"))
      .toMatchTextContent("Compacted (est.)");
    await expect
      .element(screen.getByTestId("composer-context-used"))
      .toMatchTextContent("Used ~42.6%");
    await expect.element(screen.getByTestId("composer-context-step-cache")).not.toBeInTheDocument();

    await screen.rerender(
      <ComposerContextCard
        richContext={richContext({ compactions: 3 })}
        fallbackBreakdown={null}
      />,
    );
    await expect
      .element(screen.getByTestId("composer-context-badge"))
      .toMatchTextContent("Compacted 3x");
  });

  it("falls back to the estimated breakdown and runs compaction from the footer", async () => {
    const onCompact = vi.fn();
    const onClose = vi.fn();
    await using screen = await render(
      <ComposerContextCard
        richContext={null}
        fallbackBreakdown={fallbackBreakdown()}
        compactContext={{ onCompact, disabled: false, disabledReason: null }}
        headerAction={<span data-testid="header-action">hide</span>}
        subagents={<span>Subagent slot</span>}
        onClose={onClose}
      />,
    );

    await expect
      .element(screen.getByTestId("composer-context-card"))
      .toHaveAttribute("data-source", "estimated");
    await expect.element(screen.getByTestId("composer-context-estimated-note")).toBeVisible();
    await expect
      .element(screen.getByTestId("composer-context-row-messages"))
      .toMatchTextContent(/≈ 80k/u);
    await expect
      .element(screen.getByTestId("composer-context-row-mcpTools"))
      .not.toBeInTheDocument();
    await expect.element(screen.getByTestId("header-action")).toBeVisible();
    await expect
      .element(screen.getByTestId("composer-context-subagents"))
      .toMatchTextContent("Subagent slot");

    await userEvent.click(screen.getByTestId("composer-context-compact"));
    expect(onCompact).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();

    await screen.rerender(
      <ComposerContextCard
        richContext={null}
        fallbackBreakdown={{
          ...fallbackBreakdown(),
          autoCompactThreshold: 160_000,
          autoCompactTickPercent: 80,
        }}
        compactContext={{ onCompact, disabled: false, disabledReason: null }}
      />,
    );
    await expect.element(screen.getByTestId("composer-context-threshold-line")).toBeInTheDocument();
    await expect
      .element(screen.getByTestId("composer-context-compaction-hint"))
      .toMatchTextContent(/Compaction starts at ~160k/u);
  });

  it("shows the empty state when no context is reported", async () => {
    await using screen = await render(
      <ComposerContextCard richContext={null} fallbackBreakdown={null} />,
    );

    await expect
      .element(screen.getByTestId("composer-context-card"))
      .toMatchTextContent("Context window telemetry is not reported by this provider yet.");
  });
});

describe("ComposerSessionStatsCard", () => {
  it("renders Antigravity stats with an interactive throughput sparkline", async () => {
    await using screen = await render(
      <ComposerSessionStatsCard
        richTelemetry={richSession()}
        fallbackSession={EMPTY_SESSION}
        requestedModel={null}
        locale="en-US"
      />,
    );

    await expect
      .element(screen.getByTestId("model-turn-telemetry-card"))
      .toHaveAttribute("data-mode", "performance");
    await expect
      .element(screen.getByTestId("model-turn-kpi-ttft"))
      .toMatchTextContent(/First token.*9\.4s/u);
    await expect
      .element(screen.getByTestId("model-turn-kpi-speed"))
      .toMatchTextContent(/Speed.*80 tok\/s/u);
    await userEvent.hover(screen.getByTestId("model-turn-segment-cached"));
    await expect
      .element(screen.getByTestId("model-turn-legend-cached"))
      .toHaveAttribute("data-state", "active");
    await expect
      .element(screen.getByTestId("model-turn-legend-input"))
      .toHaveAttribute("data-state", "dimmed");
    await userEvent.unhover(screen.getByTestId("model-turn-segment-cached"));

    await expect
      .element(screen.getByTestId("composer-session-stat-turns"))
      .toMatchTextContent("3 / 8");
    await expect
      .element(screen.getByTestId("composer-session-stat-latest-speed"))
      .toMatchTextContent("188.2 tok/s");
    await expect
      .element(screen.getByTestId("composer-session-stat-cost"))
      .toMatchTextContent(/API reference cost/u);
    await expect
      .element(screen.getByTestId("throughput-sparkline-meta"))
      .toMatchTextContent(/Last 3 avg/u);
    await expect.element(screen.getByTestId("throughput-sparkline-last")).toBeInTheDocument();
    await expect
      .element(screen.getByTestId("throughput-sparkline-detail"))
      .toMatchTextContent(/Output 285.*TTFT 9\.4s.*Retries 2.*Stream/u);

    const svg = screen.getByTestId("throughput-sparkline-svg");
    await userEvent.hover(svg);
    await expect
      .element(screen.getByTestId("throughput-sparkline-readout"))
      .toMatchTextContent("#2 120.0 tok/s");
    await expect
      .element(screen.getByTestId("throughput-sparkline-meta"))
      .toMatchTextContent("Gemini Mystery");
    await expect.element(screen.getByTestId("throughput-sparkline-crosshair")).toBeInTheDocument();
    await expect
      .element(screen.getByTestId("throughput-sparkline-mode"))
      .toMatchTextContent("End-to-end");
    await expect
      .element(screen.getByTestId("throughput-sparkline-retries"))
      .not.toBeInTheDocument();

    await userEvent.unhover(svg);
    await expect
      .element(screen.getByTestId("throughput-sparkline-readout"))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByTestId("throughput-sparkline-crosshair"))
      .not.toBeInTheDocument();
  });

  it("moves the sparkline readout with the keyboard", async () => {
    await using screen = await render(
      <ComposerSessionStatsCard
        richTelemetry={richSession()}
        fallbackSession={EMPTY_SESSION}
        requestedModel={null}
        locale="en-US"
      />,
    );

    (screen.getByTestId("throughput-sparkline-svg").element() as SVGElement).focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect
      .element(screen.getByTestId("throughput-sparkline-readout"))
      .toMatchTextContent("#1 40.0 tok/s");
    await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
    await expect
      .element(screen.getByTestId("throughput-sparkline-readout"))
      .toMatchTextContent("#3 80.0 tok/s");
    await userEvent.keyboard("{Escape}");
    await expect
      .element(screen.getByTestId("throughput-sparkline-readout"))
      .not.toBeInTheDocument();
  });

  it("expands more statistics and the per-model distribution", async () => {
    await using screen = await render(
      <ComposerSessionStatsCard
        richTelemetry={richSession()}
        fallbackSession={EMPTY_SESSION}
        requestedModel={null}
        locale="en-US"
        subagentSummarySlot={<span>Subagent summary slot</span>}
      />,
    );

    const toggle = screen.getByTestId("composer-session-more-toggle");
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    await expect.element(screen.getByTestId("composer-session-more")).not.toBeInTheDocument();
    await userEvent.click(toggle);
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    await expect
      .element(screen.getByTestId("composer-session-stat-thinking"))
      .toMatchTextContent(/Thinking tokens.*200 \(23%\)/u);
    await expect
      .element(screen.getByTestId("composer-session-stat-retries"))
      .toMatchTextContent("2");
    await expect
      .element(screen.getByTestId("composer-session-stat-tools"))
      .toMatchTextContent("11");

    await userEvent.click(screen.getByTestId("composer-session-models-toggle"));
    await expect
      .element(screen.getByTestId("composer-session-models"))
      .toMatchTextContent(/Claude Sonnet 4\.6 \(Thinking\).*Gemini Mystery/u);
    await expect
      .element(screen.getByTestId("composer-session-subagents"))
      .toMatchTextContent("Subagent summary slot");
  });

  it("falls back to generic metrics without a sparkline", async () => {
    await using screen = await render(
      <ComposerSessionStatsCard
        richTelemetry={null}
        fallbackSession={{ ...EMPTY_SESSION, turns: 2, steps: 2 }}
        requestedModel={null}
        locale="en-US"
      />,
    );

    await expect
      .element(screen.getByTestId("composer-session-stats-card"))
      .toHaveAttribute("data-source", "estimated");
    await expect
      .element(screen.getByTestId("composer-session-stat-turns"))
      .toMatchTextContent("2 / 2");
    await expect.element(screen.getByTestId("throughput-sparkline")).not.toBeInTheDocument();
  });
});

describe("ComposerSpeedControl", () => {
  it("shows a toned speed dial that opens session statistics", async () => {
    await using screen = await render(
      <ComposerSpeedControl
        richTelemetry={richSession()}
        fallbackSession={EMPTY_SESSION}
        requestedModel={null}
      />,
    );

    const trigger = screen.getByTestId("composer-speed-trigger");
    await expect.element(trigger).toMatchTextContent("188.2 tok/s");
    await expect.element(trigger).toHaveAttribute("data-tone", "fast");
    await expect
      .element(screen.getByTestId("composer-speed-dial"))
      .toHaveAttribute("data-angle", "88");

    await userEvent.click(trigger);
    await expect.element(page.getByTestId("composer-speed-popover")).toBeVisible();
    await expect
      .element(page.getByTestId("composer-session-stats-card"))
      .toMatchTextContent(/Session statistics/u);
  });

  it("renders nothing without speed or turns", async () => {
    await using screen = await render(
      <ComposerSpeedControl
        richTelemetry={null}
        fallbackSession={EMPTY_SESSION}
        requestedModel={null}
      />,
    );

    await expect.element(screen.getByTestId("composer-speed-trigger")).not.toBeInTheDocument();
  });
});
