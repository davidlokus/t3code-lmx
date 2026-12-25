import { secondTick } from "@t3tools/client-runtime/clock";
import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { T, useGT, useMessages } from "gt-react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { derivePromptCacheCountdown, formatHudCompactDuration } from "~/fork/hud/hudMetrics.logic";
import { cn } from "~/lib/utils";

import type { AntigravitySessionTelemetryResult } from "./antigravityTelemetryTypes";
import { formatTelemetryPercent, formatTelemetryTokens } from "./composerContextCard.logic";
import {
  formatTelemetryCurrency,
  formatTokensPerSecond,
  resolveComposerSessionStats,
  type ComposerFallbackSession,
} from "./composerSessionStats.logic";
import {
  ModelTurnTelemetryCard,
  type TurnTelemetryKpi,
  type TurnTelemetrySegment,
} from "./ModelTurnTelemetryCard";
import { ThroughputSparkline } from "./ThroughputSparkline";
import {
  formatTurnLatency,
  formatTurnOutputTokens,
  formatTurnSpeedCompact,
  resolveTurnTelemetrySummary,
  type TurnTelemetryPhaseKind,
} from "./turnTelemetrySummary.logic";

export interface ComposerSessionStatsCardProps {
  readonly richTelemetry: AntigravitySessionTelemetryResult | null;
  readonly fallbackSession: ComposerFallbackSession;
  readonly requestedModel: string | null | undefined;
  readonly latestTurn?: OrchestrationV2ProviderTurn | null | undefined;
  readonly locale: string;
  readonly pricingSettings?: Parameters<typeof resolveComposerSessionStats>[0]["pricingSettings"];
  readonly subagentSummarySlot?: ReactNode;
}

function turnPhaseLabel(phase: TurnTelemetryPhaseKind, gt: ReturnType<typeof useGT>): string {
  switch (phase) {
    case "running":
      return gt({ context: "turn telemetry phase badge" })`Running`;
    case "final_answer":
      return gt({ context: "turn telemetry phase badge" })`Final answer`;
    case "failed":
      return gt({ context: "turn telemetry phase badge" })`Failed`;
    case "latest_turn":
      return gt({ context: "turn telemetry phase badge" })`Latest turn`;
    case "session":
      return gt({ context: "turn telemetry phase badge" })`Session`;
  }
}

const DISCLOSURE_CLASS =
  "flex w-full cursor-pointer items-center gap-1 rounded py-0.5 text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function useSecondTick(): number {
  return useSyncExternalStore(secondTick.subscribe, secondTick.getSnapshot, secondTick.getSnapshot);
}

function LiveSpeedValue(props: {
  readonly outputTokens: number;
  readonly startedAtMs: number;
  readonly fallback: number | null;
}) {
  const nowMs = useSecondTick();
  const elapsedMs = nowMs - props.startedAtMs;
  const rate =
    Number.isFinite(elapsedMs) && elapsedMs >= 500
      ? (props.outputTokens / elapsedMs) * 1_000
      : props.fallback;
  return <>{formatTokensPerSecond(rate)}</>;
}

function LiveModelDurationValue(props: {
  readonly completedDurationMs: number;
  readonly activeRunStartedAtMs: number;
  readonly toolDurationMs: number;
}) {
  const m = useMessages();
  const nowMs = useSecondTick();
  const activeMs = props.completedDurationMs + Math.max(0, nowMs - props.activeRunStartedAtMs);
  return <>{formatHudCompactDuration(Math.max(0, activeMs - props.toolDurationMs), m)}</>;
}

function LiveCacheCountdownValue(props: { readonly expiresAtMs: number }) {
  const m = useMessages();
  const { expiresAtMs } = props;
  const subscribe = (listener: () => void) => {
    if (secondTick.getSnapshot() >= expiresAtMs) return () => {};
    let unsubscribe: (() => void) | undefined;
    unsubscribe = secondTick.subscribe(() => {
      listener();
      if (secondTick.getSnapshot() >= expiresAtMs) {
        unsubscribe?.();
        unsubscribe = undefined;
      }
    });
    return () => {
      unsubscribe?.();
      unsubscribe = undefined;
    };
  };
  const nowMs = useSyncExternalStore(subscribe, secondTick.getSnapshot, secondTick.getSnapshot);
  const countdown = derivePromptCacheCountdown(expiresAtMs, nowMs);
  if (countdown.state === "warm" && countdown.remainingMs !== null) {
    return (
      <span className="inline-flex items-center gap-1 text-success-foreground">
        <span aria-hidden className="size-1.5 rounded-full bg-success" />
        <span>{formatHudCompactDuration(countdown.remainingMs, m)}</span>
      </span>
    );
  }
  return (
    <span className="text-muted-foreground">
      {countdown.state === "cold" ? (
        <T context="prompt cache status">Cold</T>
      ) : (
        <T context="prompt cache status">Pending</T>
      )}
    </span>
  );
}

function StatRow(props: {
  readonly label: string;
  readonly value: ReactNode;
  readonly testId: string;
  readonly tooltip?: ReactNode;
  readonly indented?: boolean;
}) {
  const className = cn(
    "flex items-center justify-between gap-3 py-0.5 text-xs tabular-nums",
    props.indented && "ps-3",
    props.tooltip !== undefined && "cursor-help",
  );
  const children = (
    <>
      <span
        className={cn(
          "min-w-0 truncate text-muted-foreground",
          props.tooltip !== undefined &&
            "underline decoration-muted-foreground/40 decoration-dotted underline-offset-2",
        )}
      >
        {props.label}
      </span>
      <span className="shrink-0 font-medium whitespace-nowrap text-foreground">{props.value}</span>
    </>
  );
  if (props.tooltip === undefined) {
    return (
      <div data-testid={props.testId} className={className}>
        {children}
      </div>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger render={<div data-testid={props.testId} className={className} />}>
        {children}
      </TooltipTrigger>
      <TooltipPopup side="left" className="max-w-64 whitespace-pre-line">
        {props.tooltip}
      </TooltipPopup>
    </Tooltip>
  );
}

function Disclosure(props: {
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly testId: string;
  readonly children: ReactNode;
  readonly trailing?: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={props.expanded}
      data-testid={props.testId}
      onClick={props.onToggle}
      className={DISCLOSURE_CLASS}
    >
      <span className="truncate">{props.children}</span>
      {props.expanded ? (
        <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
      ) : (
        <ChevronRightIcon aria-hidden className="size-3.5 shrink-0" />
      )}
      {props.trailing !== undefined ? (
        <span className="ms-auto text-3xs text-muted-foreground tabular-nums">
          {props.trailing}
        </span>
      ) : null}
    </button>
  );
}

export function ComposerSessionStatsCard(props: ComposerSessionStatsCardProps) {
  const gt = useGT();
  const m = useMessages();
  const [moreExpanded, setMoreExpanded] = useState(false);
  const [modelsExpanded, setModelsExpanded] = useState(false);
  const stats = resolveComposerSessionStats({
    richTelemetry: props.richTelemetry,
    fallbackSession: props.fallbackSession,
    requestedModel: props.requestedModel,
    pricingSettings: props.pricingSettings,
  });
  const { locale } = props;
  const duration = (ms: number | null) => (ms === null ? "–" : formatHudCompactDuration(ms, m));
  const usd = (amount: number) => formatTelemetryCurrency(amount, "USD", locale);

  const savingsTooltip =
    stats.cacheSavingsUsd !== null
      ? gt`Estimated cache savings: ${{ amount: usd(stats.cacheSavingsUsd) }}`
      : undefined;

  const thinkingShare =
    stats.tokens.output > 0 && stats.tokens.thinking > 0
      ? Math.min(100, Math.round((stats.tokens.thinking / stats.tokens.output) * 100))
      : null;

  const retryTooltipLines: string[] = [];
  if (stats.streamStallCount > 0) {
    retryTooltipLines.push(gt`Stream stall events: ${{ count: stats.streamStallCount }}`);
  }
  if (stats.retrySamples.length === 1) {
    retryTooltipLines.push(gt`Latest retry error: ${{ error: stats.retrySamples[0]! }}`);
  } else if (stats.retrySamples.length > 1) {
    retryTooltipLines.push(gt`Retry error summary`, ...stats.retrySamples);
  } else {
    retryTooltipLines.push(gt`Automatic retries performed before requests completed.`);
  }

  const ttftLines: string[] = [];
  if (stats.timing.ttftLastMs !== null) {
    ttftLines.push(gt`Latest ${{ duration: duration(stats.timing.ttftLastMs) }}`);
  }
  if (stats.timing.ttftP50Ms !== null) {
    ttftLines.push(gt`P50 ${{ duration: duration(stats.timing.ttftP50Ms) }}`);
  }
  if (stats.timing.ttftP90Ms !== null) {
    ttftLines.push(gt`P90 ${{ duration: duration(stats.timing.ttftP90Ms) }}`);
  }
  const showCacheStatus = stats.cache.expiresAtMs !== null || stats.cache.state === "cold";
  const turnSummary = resolveTurnTelemetrySummary({
    richTelemetry: props.richTelemetry,
    stats,
    requestedModel: props.requestedModel,
    latestTurn: props.latestTurn,
    pricingSettings: props.pricingSettings,
  });
  const turnKpis: ReadonlyArray<TurnTelemetryKpi> =
    turnSummary === null
      ? []
      : turnSummary.mode === "performance"
        ? [
            {
              id: "ttft",
              label: gt({ context: "turn telemetry KPI label" })`First token`,
              value: formatTurnLatency(turnSummary.ttftMs),
            },
            {
              id: "speed",
              label: gt({ context: "turn telemetry KPI label" })`Speed`,
              value: formatTurnSpeedCompact(turnSummary.speedTps),
            },
            {
              id: "output",
              label: gt({ context: "turn telemetry KPI label" })`Output`,
              value: turnSummary.hasReportedTokens
                ? formatTurnOutputTokens(turnSummary.outputTokens, locale)
                : "–",
            },
            {
              id: "cost",
              label: turnSummary.cost?.isReference
                ? gt({ context: "turn telemetry KPI label" })`Est. cost`
                : gt({ context: "turn telemetry KPI label" })`Cost`,
              value:
                turnSummary.cost === null
                  ? "–"
                  : formatTelemetryCurrency(
                      turnSummary.cost.amount,
                      turnSummary.cost.currency,
                      locale,
                    ),
            },
          ]
        : [
            {
              id: "duration",
              label: gt({ context: "turn telemetry KPI label" })`Duration`,
              value: formatTurnLatency(turnSummary.durationMs),
            },
            {
              id: "input",
              label: gt({ context: "turn telemetry total input KPI label" })`Total input`,
              value: turnSummary.hasReportedTokens
                ? formatTelemetryTokens(
                    turnSummary.uncachedInputTokens +
                      turnSummary.cacheWriteTokens +
                      turnSummary.cachedTokens,
                  )
                : "–",
            },
            {
              id: "output",
              label: gt({ context: "turn telemetry KPI label" })`Output`,
              value: turnSummary.hasReportedTokens
                ? formatTurnOutputTokens(turnSummary.outputTokens, locale)
                : "–",
            },
            {
              id: "cost",
              label: turnSummary.cost?.isReference
                ? gt({ context: "turn telemetry KPI label" })`Est. cost`
                : gt({ context: "turn telemetry KPI label" })`Cost`,
              value:
                turnSummary.cost === null
                  ? "–"
                  : formatTelemetryCurrency(
                      turnSummary.cost.amount,
                      turnSummary.cost.currency,
                      locale,
                    ),
            },
          ];
  const turnSegments: ReadonlyArray<TurnTelemetrySegment> =
    turnSummary === null
      ? []
      : [
          {
            kind: "input",
            label: gt({ context: "uncached input token count" })`Input`,
            formattedTokens: formatTelemetryTokens(
              turnSummary.uncachedInputTokens + turnSummary.cacheWriteTokens,
            ),
            percent: turnSummary.inputPercent,
            ...(turnSummary.cacheWriteTokens > 0
              ? {
                  tooltip: gt`Includes ${{ tokens: formatTelemetryTokens(turnSummary.cacheWriteTokens) }} cache write tokens`,
                }
              : {}),
          },
          {
            kind: "cached",
            label: gt({ context: "cached input token count" })`Cached`,
            formattedTokens: formatTelemetryTokens(turnSummary.cachedTokens),
            percent: turnSummary.cachedPercent,
          },
          {
            kind: "output",
            label: gt({ context: "output token count" })`Output`,
            formattedTokens: formatTelemetryTokens(turnSummary.outputTokens),
            percent: turnSummary.outputPercent,
          },
        ];

  return (
    <div
      data-testid="composer-session-stats-card"
      data-source={stats.source}
      className="flex flex-col gap-2.5 px-3 py-2.5"
    >
      {turnSummary !== null ? (
        <ModelTurnTelemetryCard
          modelName={
            turnSummary.modelName || gt({ context: "active model fallback label" })`Active model`
          }
          phaseLabel={turnPhaseLabel(turnSummary.phase, gt)}
          mode={turnSummary.mode}
          kpis={turnKpis}
          segments={turnSegments}
          cacheHitLabel={
            turnSummary.cacheHitPercent !== null
              ? gt({ context: "turn cache hit badge" })`${{
                  percent: formatTelemetryPercent(turnSummary.cacheHitPercent),
                }} cached`
              : null
          }
        />
      ) : null}

      <span className="text-xs font-medium text-muted-foreground">
        <T context="composer telemetry card title">Session statistics</T>
      </span>

      <div className="flex flex-col gap-0.5">
        <StatRow
          testId="composer-session-stat-turns"
          label={gt`Turns / steps`}
          value={`${stats.turns} / ${stats.steps}`}
        />
        <StatRow
          testId="composer-session-stat-total-tokens"
          label={gt`Total tokens`}
          value={formatTelemetryTokens(stats.totalTokens)}
        />
        <StatRow
          testId="composer-session-stat-cost"
          label={
            stats.cost === null || stats.cost.isReference
              ? gt`API reference cost`
              : gt`Session cost`
          }
          value={
            stats.cost === null
              ? "–"
              : formatTelemetryCurrency(stats.cost.amount, stats.cost.currency, locale)
          }
          tooltip={savingsTooltip}
        />
        <StatRow
          testId="composer-session-stat-avg-speed"
          label={gt`Average speed`}
          value={formatTokensPerSecond(stats.speed.average)}
        />
        <StatRow
          testId="composer-session-stat-peak-speed"
          label={gt`Peak speed`}
          value={formatTokensPerSecond(stats.speed.peak)}
          tooltip={gt`Fastest sustained average of a single request.`}
        />
        <StatRow
          testId="composer-session-stat-latest-speed"
          label={gt`Latest speed`}
          value={
            stats.speed.liveOutputTokens !== null && stats.speed.liveStartedAtMs !== null ? (
              <LiveSpeedValue
                outputTokens={stats.speed.liveOutputTokens}
                startedAtMs={stats.speed.liveStartedAtMs}
                fallback={stats.speed.latest}
              />
            ) : (
              formatTokensPerSecond(stats.speed.latest)
            )
          }
        />
      </div>

      {stats.sparkline.length >= 2 ? (
        <ThroughputSparkline
          points={stats.sparkline}
          average={stats.sparklineAverage}
          locale={locale}
        />
      ) : null}

      <div className="flex flex-col gap-0.5">
        <StatRow
          testId="composer-session-stat-cache-hit"
          label={gt`Cache hit`}
          value={formatTelemetryPercent(stats.cacheHitPercent)}
          tooltip={savingsTooltip}
        />
        {showCacheStatus ? (
          <StatRow
            testId="composer-session-stat-cache-status"
            label={gt`Cache status`}
            value={
              stats.cache.expiresAtMs !== null ? (
                <LiveCacheCountdownValue expiresAtMs={stats.cache.expiresAtMs} />
              ) : (
                <span className="text-muted-foreground">
                  <T context="prompt cache status">Cold</T>
                </span>
              )
            }
          />
        ) : null}
      </div>

      <div className="flex flex-col gap-0.5 border-t border-border/60 pt-2">
        <Disclosure
          expanded={moreExpanded}
          onToggle={() => setMoreExpanded((current) => !current)}
          testId="composer-session-more-toggle"
        >
          <T context="expandable session stats section">More statistics</T>
        </Disclosure>
        {moreExpanded ? (
          <div data-testid="composer-session-more" className="flex flex-col gap-0.5 pt-0.5">
            <StatRow
              indented
              testId="composer-session-stat-input"
              label={gt({ context: "uncached input token count" })`Input`}
              value={formatTelemetryTokens(stats.tokens.uncachedInput)}
            />
            <StatRow
              indented
              testId="composer-session-stat-cache-read"
              label={gt`Cache read`}
              value={formatTelemetryTokens(stats.tokens.cacheRead)}
            />
            {stats.tokens.cacheWrite > 0 ? (
              <StatRow
                indented
                testId="composer-session-stat-cache-write"
                label={gt`Cache write`}
                value={formatTelemetryTokens(stats.tokens.cacheWrite)}
              />
            ) : null}
            <StatRow
              indented
              testId="composer-session-stat-output"
              label={gt({ context: "output token count" })`Output`}
              value={formatTelemetryTokens(stats.tokens.output)}
            />
            {stats.tokens.thinking > 0 ? (
              <StatRow
                indented
                testId="composer-session-stat-thinking"
                label={gt`Thinking tokens`}
                value={
                  thinkingShare === null
                    ? formatTelemetryTokens(stats.tokens.thinking)
                    : `${formatTelemetryTokens(stats.tokens.thinking)} (${thinkingShare}%)`
                }
                tooltip={gt`Thinking tokens are already included in Output and are not counted twice in Total tokens.`}
              />
            ) : null}
            {stats.counts.requests !== null ? (
              <StatRow
                indented
                testId="composer-session-stat-requests"
                label={gt`Requests`}
                value={stats.counts.requests}
              />
            ) : null}
            <StatRow
              indented
              testId="composer-session-stat-errors"
              label={gt`Errors`}
              value={stats.counts.errors}
            />
            {stats.counts.retries > 0 ? (
              <StatRow
                indented
                testId="composer-session-stat-retries"
                label={gt`Auto retries`}
                value={stats.counts.retries}
                tooltip={retryTooltipLines.join("\n")}
              />
            ) : null}
            <StatRow
              indented
              testId="composer-session-stat-tools"
              label={gt`Tool calls`}
              value={stats.counts.toolCalls}
            />
            {stats.models.length > 1 ? (
              <div data-testid="composer-session-models" className="flex flex-col ps-3">
                <Disclosure
                  expanded={modelsExpanded}
                  onToggle={() => setModelsExpanded((current) => !current)}
                  testId="composer-session-models-toggle"
                  trailing={stats.models.length}
                >
                  <T context="session stats per-model distribution">By model</T>
                </Disclosure>
                {modelsExpanded ? (
                  <div className="flex flex-col gap-0.5 ps-3">
                    {stats.models.map((entry) => (
                      <StatRow
                        key={entry.id}
                        testId={`composer-session-model-${entry.id}`}
                        label={entry.modelName}
                        value={
                          entry.costUsd !== null
                            ? usd(entry.costUsd)
                            : formatTelemetryTokens(entry.totalTokens)
                        }
                        tooltip={[
                          entry.modelName,
                          gt`Requests: ${{ count: entry.requestCount }}`,
                          gt`Tokens: ${{ tokens: formatTelemetryTokens(entry.totalTokens) }}`,
                          entry.avgTps !== null
                            ? gt`Average speed: ${{ speed: formatTokensPerSecond(entry.avgTps) }}`
                            : null,
                          entry.costUsd !== null
                            ? gt`Reference cost: ${{ amount: usd(entry.costUsd) }}`
                            : null,
                        ]
                          .filter((line) => line !== null)
                          .join("\n")}
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-0.5 border-t border-border/60 pt-2">
        <StatRow
          testId="composer-session-stat-model-time"
          label={gt`Model time`}
          value={
            stats.timing.live !== null ? (
              <LiveModelDurationValue
                completedDurationMs={stats.timing.live.completedDurationMs}
                activeRunStartedAtMs={stats.timing.live.activeRunStartedAtMs}
                toolDurationMs={stats.timing.live.toolDurationMs}
              />
            ) : (
              duration(stats.timing.modelTimeMs)
            )
          }
        />
        <StatRow
          testId="composer-session-stat-tool-time"
          label={gt`Tool time`}
          value={duration(stats.timing.toolTimeMs)}
        />
        <StatRow
          testId="composer-session-stat-ttft"
          label={gt`First token latency`}
          value={duration(stats.timing.ttftAvgMs)}
          tooltip={ttftLines.length > 0 ? ttftLines.join("\n") : undefined}
        />
      </div>

      {props.subagentSummarySlot ? (
        <div data-testid="composer-session-subagents" className="border-t border-border/60 pt-2">
          {props.subagentSummarySlot}
        </div>
      ) : null}
    </div>
  );
}
