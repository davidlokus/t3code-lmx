import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  latestProviderTurnTokenUsage,
  type ContextWindowSnapshot,
} from "@t3tools/client-runtime/state/context-window";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import type { AntigravitySessionTelemetryResult } from "@t3tools/contracts/antigravityTelemetry";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2RemoteTaskChild,
  OrchestrationV2SubagentUsage,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import { useNavigate } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import { BotIcon, ChevronRightIcon, EyeOffIcon } from "lucide-react";
import { useRef, useState, useSyncExternalStore } from "react";
import { T, useGT, useLocale, useMessages, plural, part } from "gt-react";

import { ComposerControl, type ComposerControlSize } from "~/components/chat/ComposerControl";
import { useComposerMenuProps } from "~/components/chat/composerEventScope";
import { useComposerMenuState } from "~/components/chat/useComposerMenuState";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import {
  deriveComposerContextBreakdown,
  deriveSessionTelemetryMetrics,
  formatHudCompactDuration,
  type HudContextUsageTone,
  type HudSubagentEntry,
  type HudSubagentStatus,
} from "~/fork/hud/hudMetrics.logic";
import { useHudOptionsStore } from "~/fork/hud/hudOptionsStore";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useSideThreadTrigger } from "~/hooks/useSideThreadTrigger";
import { formatContextWindowTokens } from "~/lib/contextWindow";
import { openSideThread } from "~/lib/sideChatPane";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useQuietThreadProjection } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import { useLinkedThreadOpener } from "~/state/linkedThreadView";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { environmentThreadDetails } from "~/state/threads";
import { buildThreadRouteParams } from "~/threadRoutes";

import { ComposerContextCard, type ThreadHudCompactContext } from "./ComposerContextCard";
import { ComposerQuotaControl } from "./ComposerQuotaControl";
import { ComposerSessionStatsCard } from "./ComposerSessionStatsCard";
import { ComposerSpeedControl } from "./ComposerSpeedControl";

export interface ComposerTelemetryControlProps {
  readonly threadRef: ScopedThreadRef | null;
  readonly environmentId?: EnvironmentId;
  readonly providerInstanceId?: ProviderInstanceId | null;
  readonly requestedModel: string | null | undefined;
  readonly contextWindow: ContextWindowSnapshot | null;
  /** After a provider switch, the window and the last turn still describe the previous provider. */
  readonly contextWindowStale?: boolean | undefined;
  readonly compactContext?: ThreadHudCompactContext | undefined;
  readonly size?: ComposerControlSize;
  readonly hidden?: boolean;
}

type TelemetryTab = "context" | "session";

const RING_RADIUS = 5.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const RING_TONE_CLASS: Record<HudContextUsageTone, string> = {
  normal: "text-info",
  warning: "text-warning",
  error: "text-error",
};

const SUBAGENT_DOT_CLASS: Record<HudSubagentStatus, string> = {
  running: "bg-info",
  waiting: "bg-warning",
  completed: "bg-success",
  failed: "bg-error",
  cancelled: "bg-muted-foreground/60",
};

const EMPTY_CHILD_PROJECTIONS: ReadonlyMap<ThreadId, ThreadStructure> = new Map();
const EMPTY_SETTINGS_ATOM = Atom.make<ServerSettings | null>(null).pipe(
  Atom.withLabel("composer-telemetry:empty-settings"),
);

function formatPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "–";
  if (value > 0 && value < 0.1) return "<0.1%";
  return `${value.toFixed(1)}%`;
}

function formatWholePercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "–";
  return `${Math.round(value)}%`;
}

function formatSpeed(tokensPerSecond: number | null): string {
  if (tokensPerSecond === null || !Number.isFinite(tokensPerSecond)) return "–";
  if (tokensPerSecond > 0 && tokensPerSecond < 0.1) return "<0.1 tok/s";
  return `${tokensPerSecond.toFixed(1)} tok/s`;
}

function formatCurrency(amount: number, currency: string, locale: string): string {
  if (!Number.isFinite(amount) || amount < 0) return "–";
  if (amount > 0 && amount < 0.0001) {
    return `<${formatCurrency(0.0001, currency, locale)}`;
  }
  const fractionDigits = amount > 0 && amount < 0.01 ? 4 : 2;
  const code = currency.trim().toUpperCase();
  if (/^[A-Z]{3}$/.test(code)) {
    try {
      return new Intl.NumberFormat(locale, {
        style: "currency",
        currency: code,
        minimumFractionDigits: fractionDigits,
        maximumFractionDigits: fractionDigits,
      }).format(amount);
    } catch {
      return `${code} ${amount.toFixed(fractionDigits)}`;
    }
  }
  return `${amount.toFixed(fractionDigits)} ${currency.trim()}`;
}

function formatTokenCount(tokens: number | null | undefined): string {
  if (tokens == null || !Number.isFinite(tokens) || tokens < 0) return "–";
  return formatContextWindowTokens(tokens, undefined);
}

function useLoadedChildThreadProjections(
  environmentId: EnvironmentId | null,
  childThreadIds: ReadonlyArray<ThreadId>,
): ReadonlyMap<ThreadId, ThreadStructure> {
  const key = environmentId === null ? "" : `${environmentId}\0${childThreadIds.join("\0")}`;
  const cacheRef = useRef<{
    key: string;
    snapshot: ReadonlyMap<ThreadId, ThreadStructure>;
  }>({ key: "", snapshot: EMPTY_CHILD_PROJECTIONS });

  const ids = environmentId === null ? [] : childThreadIds;
  const subscribe = (listener: () => void) => {
    if (environmentId === null || ids.length === 0) return () => {};
    const unsubscribes = ids.map((threadId) =>
      appAtomRegistry.subscribe(
        environmentThreadDetails.quietThreadAtom(scopeThreadRef(environmentId, threadId)),
        listener,
      ),
    );
    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  };

  const getSnapshot = () => {
    if (environmentId === null || ids.length === 0) return EMPTY_CHILD_PROJECTIONS;
    const prev = cacheRef.current.key === key ? cacheRef.current.snapshot : null;
    let changed = prev === null;
    const next = new Map<ThreadId, ThreadStructure>();
    for (const threadId of ids) {
      const loaded = appAtomRegistry.get(
        environmentThreadDetails.quietThreadAtom(scopeThreadRef(environmentId, threadId)),
      );
      if (loaded !== null) {
        next.set(threadId, loaded.projection);
        if (prev?.get(threadId) !== loaded.projection) changed = true;
      } else if (prev?.has(threadId)) {
        changed = true;
      }
    }
    if (!changed && prev !== null && prev.size === next.size) return prev;
    cacheRef.current = { key, snapshot: next };
    return next;
  };

  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_CHILD_PROJECTIONS);
}

function TelemetryRingSvg(props: {
  readonly percent: number | null;
  readonly tone: HudContextUsageTone;
}) {
  const ratio = props.percent === null ? 0 : Math.max(0, Math.min(1, props.percent / 100));
  const offset = RING_CIRCUMFERENCE * (1 - ratio);
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={cn("size-3.5 shrink-0", RING_TONE_CLASS[props.tone])}
      data-composer-control-icon
    >
      <circle
        cx="8"
        cy="8"
        r={RING_RADIUS}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        className="opacity-20"
      />
      {ratio > 0 ? (
        <circle
          cx="8"
          cy="8"
          r={RING_RADIUS}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={offset}
          transform="rotate(-90 8 8)"
        />
      ) : null}
    </svg>
  );
}

type TelemetrySubagentEntry = HudSubagentEntry & {
  readonly usage: OrchestrationV2SubagentUsage | null;
};

function SubagentContextCardBody(props: {
  readonly agent: TelemetrySubagentEntry;
  readonly interactive: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const { agent, interactive } = props;
  const usage = agent.usage;
  const contextTokens = usage?.contextTokens;
  const contextWindow = usage?.contextWindow;
  const contextPercent =
    contextTokens !== undefined && contextWindow !== undefined && contextWindow > 0
      ? Math.min(100, (contextTokens / contextWindow) * 100)
      : null;
  const totalTokens =
    usage?.totalTokens ??
    (usage?.inputTokens !== undefined && usage?.outputTokens !== undefined
      ? usage.inputTokens + usage.outputTokens
      : undefined);
  const cacheRate =
    usage?.inputTokens !== undefined &&
    usage.inputTokens > 0 &&
    usage.cachedInputTokens !== undefined
      ? (Math.min(usage.cachedInputTokens, usage.inputTokens) / usage.inputTokens) * 100
      : null;
  const speed =
    usage?.outputTokens !== undefined &&
    usage.outputTokens > 0 &&
    usage.durationMs !== undefined &&
    usage.durationMs >= 100
      ? (usage.outputTokens / usage.durationMs) * 1_000
      : null;

  const statBits: Array<{ readonly key: string; readonly label: string }> = [];
  if (totalTokens !== undefined) {
    statBits.push({
      key: "tokens",
      label: gt`Total ${{ tokens: formatTokenCount(totalTokens) }}`,
    });
  }
  if (cacheRate !== null) {
    statBits.push({
      key: "cache",
      label: gt`Cache ${{ percent: formatPercent(cacheRate) }}`,
    });
  }
  if (speed !== null) {
    statBits.push({ key: "speed", label: formatSpeed(speed) });
  }
  if (usage?.costUsd !== undefined && usage.costUsd > 0) {
    statBits.push({ key: "cost", label: formatCurrency(usage.costUsd, "USD", locale) });
  }
  if (statBits.length < 3 && usage?.toolUses !== undefined && usage.toolUses > 0) {
    statBits.push({
      key: "tools",
      label: gt`${plural({ count: usage.toolUses }, { one: part`${{ count: usage.toolUses }} tool`, other: part`${{ count: usage.toolUses }} tools` })}`,
    });
  }
  if (statBits.length === 0 && agent.durationMs !== null) {
    statBits.push({ key: "duration", label: formatHudCompactDuration(agent.durationMs, m) });
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          aria-hidden
          className={cn("size-1.5 shrink-0 rounded-full", SUBAGENT_DOT_CLASS[agent.status])}
        />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {agent.title}
        </span>
        {agent.model ? (
          <span className="max-w-24 shrink-0 truncate rounded bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground">
            {agent.model}
          </span>
        ) : null}
        {contextPercent !== null ? (
          <span className="shrink-0 text-xs font-semibold text-foreground tabular-nums">
            {formatPercent(contextPercent)}
          </span>
        ) : null}
        {interactive ? (
          <ChevronRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground/70" />
        ) : null}
      </div>

      {contextPercent !== null && contextTokens !== undefined && contextWindow !== undefined ? (
        <div className="flex items-center gap-2">
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-info"
              style={{ width: `${Math.min(100, contextPercent)}%` }}
            />
          </div>
          <span className="shrink-0 text-3xs text-muted-foreground tabular-nums">
            {formatTokenCount(contextTokens)} / {formatTokenCount(contextWindow)}
          </span>
        </div>
      ) : null}

      {statBits.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-3xs text-muted-foreground tabular-nums">
          {statBits.map((bit) => (
            <span key={bit.key}>{bit.label}</span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const SUBAGENT_CARD_BUTTON_CLASS =
  "flex w-full cursor-pointer rounded-lg px-2 py-1.5 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function LocalSubagentRow(props: {
  readonly agent: TelemetrySubagentEntry;
  readonly childThreadId: ThreadId;
  readonly threadRef: ScopedThreadRef;
  readonly onOpened: () => void;
}) {
  const navigate = useNavigate();
  const trigger = useSideThreadTrigger();
  const targetRef = scopeThreadRef(props.threadRef.environmentId, props.childThreadId);
  return (
    <button
      type="button"
      data-testid="composer-telemetry-subagent-row"
      {...trigger((intent) => {
        openSideThread({
          threadRef: targetRef,
          panelRef: props.threadRef,
          intent,
          navigate: (routeRef) =>
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(routeRef),
            }),
        });
        props.onOpened();
      })}
      className={SUBAGENT_CARD_BUTTON_CLASS}
    >
      <SubagentContextCardBody agent={props.agent} interactive />
    </button>
  );
}

function RemoteSubagentRow(props: {
  readonly agent: TelemetrySubagentEntry;
  readonly remoteChild: OrchestrationV2RemoteTaskChild;
  readonly threadRef: ScopedThreadRef;
  readonly onOpened: () => void;
}) {
  const trigger = useSideThreadTrigger();
  const opener = useLinkedThreadOpener(props.threadRef, props.remoteChild, props.agent.title);
  if (!opener) {
    return (
      <div data-testid="composer-telemetry-subagent-row" className="rounded-lg px-2 py-1.5">
        <SubagentContextCardBody agent={props.agent} interactive={false} />
      </div>
    );
  }
  return (
    <button
      type="button"
      data-testid="composer-telemetry-subagent-row"
      {...trigger((intent) => {
        opener.open(intent);
        props.onOpened();
      })}
      className={SUBAGENT_CARD_BUTTON_CLASS}
    >
      <SubagentContextCardBody agent={props.agent} interactive />
    </button>
  );
}

function SubagentContextsSection(props: {
  readonly threadRef: ScopedThreadRef;
  readonly subagents: ReadonlyArray<TelemetrySubagentEntry>;
  readonly total: number;
  readonly onClose: () => void;
}) {
  if (props.subagents.length === 0) return null;
  return (
    <div data-testid="composer-telemetry-subagents" className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <BotIcon aria-hidden className="size-3.5 shrink-0" />
        <span>
          <T context="subagent contexts section title">Subagent contexts</T>
        </span>
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-3xs font-semibold text-foreground tabular-nums">
          {props.total}
        </span>
      </div>
      <div className="flex flex-col gap-1">
        {props.subagents.map((agent) =>
          agent.childThreadId !== null ? (
            <LocalSubagentRow
              key={agent.id}
              agent={agent}
              childThreadId={agent.childThreadId}
              threadRef={props.threadRef}
              onOpened={props.onClose}
            />
          ) : agent.remoteChild !== null ? (
            <RemoteSubagentRow
              key={agent.id}
              agent={agent}
              remoteChild={agent.remoteChild}
              threadRef={props.threadRef}
              onOpened={props.onClose}
            />
          ) : agent.origin !== "app_owned" ? (
            <button
              key={agent.id}
              type="button"
              data-testid="composer-telemetry-subagent-row"
              className={SUBAGENT_CARD_BUTTON_CLASS}
              onClick={() => {
                useRightPanelStore.getState().openSubagent(props.threadRef, agent.id, agent.title);
                props.onClose();
              }}
            >
              <SubagentContextCardBody agent={agent} interactive />
            </button>
          ) : (
            <div
              key={agent.id}
              data-testid="composer-telemetry-subagent-row"
              className="rounded-lg px-2 py-1.5"
            >
              <SubagentContextCardBody agent={agent} interactive={false} />
            </div>
          ),
        )}
      </div>
    </div>
  );
}

function SubagentSummaryRow(props: {
  readonly label: string;
  readonly value: React.ReactNode;
  readonly testId: string;
}) {
  return (
    <div
      data-testid={props.testId}
      className="flex items-center justify-between gap-3 py-0.5 text-xs tabular-nums"
    >
      <span className="min-w-0 truncate text-muted-foreground">{props.label}</span>
      <span className="shrink-0 font-medium text-foreground">{props.value}</span>
    </div>
  );
}

function SubagentSummarySection(props: {
  readonly session: ReturnType<typeof deriveSessionTelemetryMetrics>;
  readonly richTotalTokens: number | null;
  readonly locale: string;
}) {
  const gt = useGT();
  const { session, locale } = props;
  if (session.subagentSummary.total === 0) return null;

  let subagentCacheInput = 0;
  let subagentCacheRead = 0;
  for (const agent of session.subagents) {
    const input = agent.usage?.inputTokens;
    const cached = agent.usage?.cachedInputTokens;
    if (input !== undefined && input > 0 && cached !== undefined) {
      subagentCacheInput += input;
      subagentCacheRead += Math.min(cached, input);
    }
  }
  const subagentCacheHitRate =
    subagentCacheInput > 0 ? (subagentCacheRead / subagentCacheInput) * 100 : null;

  const mainTotalTokens =
    props.richTotalTokens ??
    (session.cumulativeTokens.total > 0 ? session.cumulativeTokens.total : null);
  const combinedTotalTokens =
    session.subagentSummary.totalTokens !== null && mainTotalTokens !== null
      ? mainTotalTokens + session.subagentSummary.totalTokens
      : null;

  const mainCostUsd =
    typeof session.cost.amount === "number" && session.cost.currency === "USD"
      ? session.cost.amount
      : null;
  const combinedCostUsd =
    mainCostUsd !== null && session.subagentSummary.costUsd !== null
      ? mainCostUsd + session.subagentSummary.costUsd
      : null;

  return (
    <div data-testid="composer-telemetry-subagent-summary" className="flex flex-col gap-0.5">
      <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <BotIcon aria-hidden className="size-3.5 shrink-0" />
        <span>
          <T context="subagent summary section title">Subagent summary</T>
        </span>
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-3xs font-semibold text-foreground tabular-nums">
          {session.subagentSummary.total}
        </span>
      </div>
      {session.subagentSummary.totalTokens !== null ? (
        <SubagentSummaryRow
          testId="composer-telemetry-subagent-tokens"
          label={gt`Subagent tokens`}
          value={formatTokenCount(session.subagentSummary.totalTokens)}
        />
      ) : null}
      {combinedTotalTokens !== null ? (
        <SubagentSummaryRow
          testId="composer-telemetry-combined-tokens"
          label={gt`Total with subagents`}
          value={formatTokenCount(combinedTotalTokens)}
        />
      ) : null}
      {session.subagentSummary.requests !== null || session.subagentSummary.toolUses !== null ? (
        <SubagentSummaryRow
          testId="composer-telemetry-subagent-ops"
          label={gt`Requests / tool calls`}
          value={`${session.subagentSummary.requests ?? "–"} / ${session.subagentSummary.toolUses ?? "–"}`}
        />
      ) : null}
      {subagentCacheHitRate !== null ? (
        <SubagentSummaryRow
          testId="composer-telemetry-subagent-cache"
          label={gt`Subagent cache hit`}
          value={formatWholePercent(subagentCacheHitRate)}
        />
      ) : null}
      {session.subagentSummary.costUsd !== null ? (
        <SubagentSummaryRow
          testId="composer-telemetry-subagent-cost"
          label={gt`Subagent cost`}
          value={formatCurrency(session.subagentSummary.costUsd, "USD", locale)}
        />
      ) : null}
      {combinedCostUsd !== null ? (
        <SubagentSummaryRow
          testId="composer-telemetry-combined-cost"
          label={gt`Total cost with subagents`}
          value={formatCurrency(combinedCostUsd, "USD", locale)}
        />
      ) : null}
    </div>
  );
}

function latestDeliveredTurn(
  projection: ThreadStructure | null | undefined,
): OrchestrationV2ProviderTurn | null {
  const activeThreadId = projection?.thread.activeProviderThreadId ?? null;
  let latest: OrchestrationV2ProviderTurn | null = null;
  for (const turn of projection?.providerTurns ?? []) {
    if (turn.promptDropped) continue;
    if (activeThreadId !== null && turn.providerThreadId !== activeThreadId) continue;
    if (latest === null) {
      latest = turn;
      continue;
    }
    if (turn.providerThreadId === latest.providerThreadId) {
      if (turn.ordinal >= latest.ordinal) latest = turn;
      continue;
    }
    const turnAt = turn.startedAt ?? turn.completedAt;
    const latestAt = latest.startedAt ?? latest.completedAt;
    const turnMs = turnAt === null ? -Infinity : DateTime.toEpochMillis(turnAt);
    const latestMs = latestAt === null ? -Infinity : DateTime.toEpochMillis(latestAt);
    if (turnMs >= latestMs) latest = turn;
  }
  return latest;
}

function ComposerTelemetryPopoverContent(props: {
  readonly threadRef: ScopedThreadRef;
  readonly projection: ThreadStructure | null;
  readonly latestTurn: OrchestrationV2ProviderTurn | null;
  readonly requestedModel: string | null | undefined;
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly contextWindowStale?: boolean | undefined;
  readonly richTelemetry: AntigravitySessionTelemetryResult | null;
  readonly session: ReturnType<typeof deriveSessionTelemetryMetrics>;
  readonly pricingSettings: Parameters<typeof deriveSessionTelemetryMetrics>[0]["settings"];
  readonly compactContext?: ThreadHudCompactContext | undefined;
  readonly onClose: () => void;
  readonly onHideRing: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [activeTab, setActiveTab] = useState<TelemetryTab>("context");

  const liveTokenUsage = latestProviderTurnTokenUsage(
    props.projection?.providerTurns ?? [],
    props.projection,
  );
  const contextBreakdown = props.contextWindowStale
    ? null
    : deriveComposerContextBreakdown({
        projection: props.projection,
        contextWindow: props.contextWindow,
        liveTokenUsage,
      });

  const richContext = props.richTelemetry?.available ? props.richTelemetry.context : null;
  const richTotalTokens =
    props.richTelemetry?.available && (props.richTelemetry.stats?.totalTokens ?? 0) > 0
      ? (props.richTelemetry.stats?.totalTokens ?? null)
      : null;

  const hideButton = (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Hide composer telemetry ring`}
            data-testid="composer-telemetry-hide"
            onClick={() => {
              props.onHideRing();
              props.onClose();
            }}
          />
        }
      >
        <EyeOffIcon aria-hidden />
      </TooltipTrigger>
      <TooltipPopup side="top">{gt`Hide composer telemetry ring`}</TooltipPopup>
    </Tooltip>
  );

  return (
    <div
      data-testid="composer-telemetry-popover"
      className="flex max-h-[min(76vh,620px)] flex-col overflow-hidden"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <div
          role="tablist"
          aria-label={gt`Telemetry view`}
          className="inline-flex rounded-lg bg-muted/65 p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "context"}
            data-testid="composer-telemetry-tab-context"
            onClick={() => setActiveTab("context")}
            className={cn(
              "cursor-pointer rounded-md px-2 py-1 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              activeTab === "context"
                ? "bg-background text-foreground shadow-2xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <T context="composer telemetry tab">Context window</T>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "session"}
            data-testid="composer-telemetry-tab-session"
            onClick={() => setActiveTab("session")}
            className={cn(
              "cursor-pointer rounded-md px-2 py-1 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              activeTab === "session"
                ? "bg-background text-foreground shadow-2xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <T context="composer telemetry tab">Session stats</T>
          </button>
        </div>
        {hideButton}
      </div>

      <div className="flex-1 overflow-y-auto">
        {activeTab === "context" ? (
          <div data-testid="composer-telemetry-context-panel">
            <ComposerContextCard
              richContext={richContext}
              fallbackBreakdown={contextBreakdown}
              compactContext={props.compactContext}
              onClose={props.onClose}
              subagents={
                <SubagentContextsSection
                  threadRef={props.threadRef}
                  subagents={props.session.subagents}
                  total={props.session.subagentSummary.total}
                  onClose={props.onClose}
                />
              }
            />
          </div>
        ) : (
          <div data-testid="composer-telemetry-session-panel">
            <ComposerSessionStatsCard
              richTelemetry={props.richTelemetry}
              fallbackSession={props.session}
              requestedModel={props.requestedModel}
              latestTurn={props.latestTurn}
              locale={locale}
              pricingSettings={props.pricingSettings}
              subagentSummarySlot={
                <SubagentSummarySection
                  session={props.session}
                  richTotalTokens={richTotalTokens}
                  locale={locale}
                />
              }
            />
          </div>
        )}
      </div>
    </div>
  );
}

function ComposerTelemetryControlInner(props: ComposerTelemetryControlProps) {
  const gt = useGT();
  const locale = useLocale();
  const composerFloatingLayerProps = useComposerMenuProps();
  const [open, setOpen] = useComposerMenuState(props.hidden);
  const projection = useQuietThreadProjection(props.threadRef)?.projection ?? null;
  const setCardVisible = useHudOptionsStore((state) => state.setCardVisible);
  const nowMinute = useNowMinute();
  const [mountNowMs] = useState(() => Date.now());
  const parsedMinute = Date.parse(`${nowMinute}:00Z`);
  const nowMinuteMs = Number.isFinite(parsedMinute) ? parsedMinute : mountNowMs;

  const environmentId = props.environmentId ?? props.threadRef?.environmentId ?? null;
  const effectiveProviderInstanceId =
    props.providerInstanceId ?? projection?.thread.modelSelection.instanceId ?? null;

  const providersByEnvironment = useEnvironmentProviders();
  const providers = environmentId === null ? undefined : providersByEnvironment.get(environmentId);
  const activeProvider =
    effectiveProviderInstanceId === null
      ? undefined
      : providers?.find((entry) => entry.instanceId === effectiveProviderInstanceId);
  const isAntigravityThread = activeProvider?.driver === "antigravity";

  const serverSettings = useAtomValue(
    environmentId === null
      ? EMPTY_SETTINGS_ATOM
      : serverEnvironment.settingsValueAtom(environmentId),
  );

  const liveTokenUsage = latestProviderTurnTokenUsage(projection?.providerTurns ?? [], projection);
  const antigravityTelemetryAtom =
    props.threadRef !== null && isAntigravityThread
      ? serverEnvironment.antigravitySessionTelemetry({
          environmentId: props.threadRef.environmentId,
          input: { threadId: props.threadRef.threadId },
        })
      : null;
  const { data: richTelemetryData, refresh: refreshRichTelemetry } =
    useEnvironmentQuery(antigravityTelemetryAtom);
  const richTelemetry = richTelemetryData?.available ? richTelemetryData : null;

  const localChildThreadIds: ThreadId[] = [];
  const seenChildIds = new Set<ThreadId>();
  for (const agent of projection?.subagents ?? []) {
    if (
      agent.childThreadId !== null &&
      agent.remoteChild === undefined &&
      !seenChildIds.has(agent.childThreadId)
    ) {
      seenChildIds.add(agent.childThreadId);
      localChildThreadIds.push(agent.childThreadId);
    }
  }
  const childThreadProjections = useLoadedChildThreadProjections(
    props.threadRef?.environmentId ?? null,
    localChildThreadIds,
  );

  const session = deriveSessionTelemetryMetrics({
    projection,
    contextWindow: props.contextWindow,
    liveTokenUsage,
    requestedModel: props.requestedModel,
    nowMs: nowMinuteMs,
    settings: environmentId === null ? undefined : (serverSettings ?? undefined),
    childThreadProjections,
  });

  const richContext = richTelemetry?.context ?? null;
  const contextWindow = props.contextWindowStale ? null : props.contextWindow;
  const contextTurnUsage = props.contextWindowStale ? null : liveTokenUsage;
  const usedTokens =
    richContext?.usedTokens ?? contextWindow?.usedTokens ?? contextTurnUsage?.usedTokens ?? null;
  const maxTokens =
    richContext?.maxTokens ?? contextWindow?.maxTokens ?? contextTurnUsage?.maxTokens ?? null;
  const usedPercentage =
    richContext?.usedPercent !== undefined && richContext?.usedPercent !== null
      ? richContext.usedPercent
      : usedTokens !== null && maxTokens !== null && maxTokens > 0
        ? Math.min(100, (usedTokens / maxTokens) * 100)
        : null;
  const isOverCapacity =
    richContext !== null &&
    richContext.usedPercent === null &&
    richContext.reportedMaxTokens !== null &&
    richContext.reportedMaxTokens > 0 &&
    richContext.usedTokens > richContext.reportedMaxTokens;
  const usageTone: HudContextUsageTone = isOverCapacity
    ? "error"
    : usedPercentage === null || usedPercentage < 65
      ? "normal"
      : usedPercentage < 85
        ? "warning"
        : "error";

  const deliveredTurnCount = (projection?.providerTurns ?? []).reduce(
    (count, turn) => (turn.promptDropped ? count : count + 1),
    0,
  );
  const showContextTrigger =
    props.threadRef !== null && (usedTokens !== null || deliveredTurnCount > 0);

  const compactPrefix = richContext?.compactedPending ? "≈" : "";
  const compactLabel =
    usedPercentage !== null
      ? `${compactPrefix}${formatPercent(usedPercentage)}`
      : usedTokens !== null
        ? `${compactPrefix}${formatTokenCount(usedTokens)}`
        : gt`${plural({ count: deliveredTurnCount }, { one: part`${{ count: deliveredTurnCount }} turn`, other: part`${{ count: deliveredTurnCount }} turns` })}`;
  const ariaLabel =
    usedPercentage !== null
      ? gt`Context window ${{ percent: formatPercent(usedPercentage) }} used, open telemetry`
      : gt`Open context and session telemetry`;

  const richTotalTokens =
    richTelemetry !== null && (richTelemetry.stats?.totalTokens ?? 0) > 0
      ? (richTelemetry.stats?.totalTokens ?? null)
      : null;
  const latestTurn = latestDeliveredTurn(projection);

  const contextControl =
    showContextTrigger && props.threadRef !== null ? (
      <Popover
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (nextOpen && antigravityTelemetryAtom !== null) {
            refreshRichTelemetry();
          }
        }}
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <PopoverTrigger
                render={
                  <ComposerControl
                    size={props.size ?? "sm"}
                    data-testid="composer-telemetry-trigger"
                    data-tone={usageTone}
                    aria-label={ariaLabel}
                    className="gap-1 px-1.5 text-xs tabular-nums data-popup-open:bg-accent data-popup-open:text-foreground"
                  />
                }
              />
            }
          >
            <TelemetryRingSvg percent={isOverCapacity ? 100 : usedPercentage} tone={usageTone} />
            <span data-composer-control-label>{compactLabel}</span>
          </TooltipTrigger>
          <TooltipPopup side="top">{gt`Context window & session stats`}</TooltipPopup>
        </Tooltip>
        <PopoverPopup
          side="top"
          align="end"
          sideOffset={8}
          width="lg"
          padding="none"
          {...composerFloatingLayerProps}
        >
          {open ? (
            <ComposerTelemetryPopoverContent
              threadRef={props.threadRef}
              projection={projection}
              latestTurn={latestTurn}
              requestedModel={props.requestedModel}
              contextWindow={props.contextWindow}
              contextWindowStale={props.contextWindowStale}
              richTelemetry={richTelemetry}
              session={session}
              pricingSettings={environmentId === null ? undefined : (serverSettings ?? undefined)}
              compactContext={props.compactContext}
              onClose={() => setOpen(false)}
              onHideRing={() => setCardVisible("showComposerRing", false)}
            />
          ) : null}
        </PopoverPopup>
      </Popover>
    ) : null;

  const speedControl =
    showContextTrigger && props.threadRef !== null ? (
      <ComposerSpeedControl
        richTelemetry={richTelemetry}
        fallbackSession={session}
        requestedModel={props.requestedModel}
        latestTurn={latestTurn}
        pricingSettings={environmentId === null ? undefined : (serverSettings ?? undefined)}
        subagentSummarySlot={
          <SubagentSummarySection
            session={session}
            richTotalTokens={richTotalTokens}
            locale={locale}
          />
        }
        size={props.size ?? "sm"}
        {...(props.hidden === undefined ? {} : { hidden: props.hidden })}
        {...(antigravityTelemetryAtom === null ? {} : { onOpen: refreshRichTelemetry })}
      />
    ) : null;

  const quotaControl =
    environmentId !== null ? (
      <ComposerQuotaControl
        environmentId={environmentId}
        providerInstanceId={effectiveProviderInstanceId}
        model={props.requestedModel}
        size={props.size ?? "sm"}
        {...(props.hidden === undefined ? {} : { hidden: props.hidden })}
      />
    ) : null;

  if (contextControl === null && speedControl === null && quotaControl === null) {
    return null;
  }

  return (
    <span
      data-testid="composer-telemetry-cluster"
      className="inline-flex shrink-0 items-center gap-0.5"
    >
      {contextControl}
      {speedControl}
      {quotaControl}
    </span>
  );
}

export function ComposerTelemetryControl(props: ComposerTelemetryControlProps) {
  const showComposerRing = useHudOptionsStore((state) => state.showComposerRing);
  if (!showComposerRing) return null;
  return <ComposerTelemetryControlInner {...props} />;
}
