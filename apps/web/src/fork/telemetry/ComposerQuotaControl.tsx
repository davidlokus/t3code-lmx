import { useAtomValue } from "@effect/atom-react";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { UsageLimitSourceSnapshots } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { Link } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { ComposerControl, type ComposerControlSize } from "~/components/chat/ComposerControl";
import { useComposerMenuProps } from "~/components/chat/composerEventScope";
import { useComposerMenuState } from "~/components/chat/useComposerMenuState";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useNowMinute } from "~/hooks/useNowMinute";
import { usePrimarySettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { useServerConfigs } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatUpcomingTimestamp } from "~/timestampFormat";

import {
  composerQuotaTone,
  formatComposerQuotaReset,
  resolveComposerQuota,
  type ComposerQuotaGroup,
  type ComposerQuotaRow,
  type ComposerQuotaState,
  type ComposerQuotaTone,
  type ComposerQuotaWindowKey,
} from "./composerQuota.logic";

export interface ComposerQuotaControlProps {
  readonly environmentId: EnvironmentId;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null | undefined;
  readonly size?: ComposerControlSize;
  readonly hidden?: boolean;
}

const EMPTY_PROVIDERS: readonly ServerProvider[] = [];
const EMPTY_SOURCES: UsageLimitSourceSnapshots = [];
const REFRESH_COOLDOWN_MS = 3_000;

const OUTER_RADIUS = 6.8;
const INNER_RADIUS = 3.8;
const SINGLE_RADIUS = 6.5;
const circumference = (radius: number) => 2 * Math.PI * radius;

const TONE_TEXT_CLASS: Record<ComposerQuotaTone, string> = {
  normal: "text-info",
  warning: "text-warning",
  error: "text-error",
};

const TONE_PERCENT_CLASS: Record<ComposerQuotaTone, string> = {
  normal: "text-foreground",
  warning: "text-warning-foreground",
  error: "text-error-foreground",
};

const TONE_FILL_CLASS: Record<ComposerQuotaTone, string> = {
  normal: "bg-info",
  warning: "bg-warning",
  error: "bg-error",
};

const WINDOW_LABEL: Record<Exclude<ComposerQuotaWindowKey, "other">, string> = {
  "5h": msg("5h"),
  session: msg("Session"),
  weekly: msg("Weekly"),
  monthly: msg("Monthly"),
};

function RingArc(props: {
  readonly radius: number;
  readonly percent: number;
  readonly strokeWidth: number;
  readonly className: string;
  readonly ring: string;
}) {
  const length = circumference(props.radius);
  const ratio = Math.max(0, Math.min(1, props.percent / 100));
  return (
    <g className={props.className}>
      <circle
        cx="8"
        cy="8"
        r={props.radius}
        fill="none"
        stroke="currentColor"
        strokeWidth={props.strokeWidth}
        className="opacity-20"
      />
      {ratio > 0 ? (
        <circle
          cx="8"
          cy="8"
          r={props.radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={props.strokeWidth}
          strokeLinecap="round"
          strokeDasharray={length}
          strokeDashoffset={length * (1 - ratio)}
          transform="rotate(-90 8 8)"
          data-ring={props.ring}
        />
      ) : null}
    </g>
  );
}

function DualQuotaRingSvg(props: {
  readonly fiveHPercent: number;
  readonly weeklyPercent: number;
}) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="size-4 shrink-0"
      data-composer-control-icon
      data-testid="composer-quota-dual-ring"
    >
      <RingArc
        radius={OUTER_RADIUS}
        percent={props.fiveHPercent}
        strokeWidth={1.8}
        className={TONE_TEXT_CLASS[composerQuotaTone(props.fiveHPercent)]}
        ring="5h"
      />
      <RingArc
        radius={INNER_RADIUS}
        percent={props.weeklyPercent}
        strokeWidth={1.8}
        className={TONE_TEXT_CLASS[composerQuotaTone(props.weeklyPercent)]}
        ring="weekly"
      />
    </svg>
  );
}

function SingleQuotaRingSvg(props: { readonly percent: number; readonly tone: ComposerQuotaTone }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={cn("size-4 shrink-0", TONE_TEXT_CLASS[props.tone])}
      data-composer-control-icon
      data-testid="composer-quota-single-ring"
    >
      <RingArc
        radius={SINGLE_RADIUS}
        percent={props.percent}
        strokeWidth={1.8}
        className=""
        ring="single"
      />
      <path d="M8.55 4.6 6.3 8.25h1.8L7.45 11.4l2.25-3.65H7.9Z" fill="currentColor" />
    </svg>
  );
}

function useWindowLabel() {
  const m = useMessages();
  return (row: Pick<ComposerQuotaRow, "windowKey" | "label">) =>
    row.windowKey === "other" ? row.label : m(WINDOW_LABEL[row.windowKey]);
}

function QuotaRow(props: {
  readonly row: ComposerQuotaRow;
  readonly activeGroup: boolean;
  readonly nowMs: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const windowLabel = useWindowLabel();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const { row, nowMs } = props;
  const countdown = formatComposerQuotaReset(row.resetsAtMs, nowMs, m);
  const label = windowLabel(row);
  const remaining = Math.max(0, Math.min(100, row.remainingPercent));
  return (
    <div className="flex flex-col gap-1" data-testid="composer-quota-row" data-window={row.id}>
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="min-w-0 truncate text-muted-foreground">{label}</span>
        <div className="flex shrink-0 items-baseline gap-2 tabular-nums">
          {countdown !== null && row.resetsAtMs !== null ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    data-testid="composer-quota-countdown"
                    className="text-2xs text-muted-foreground"
                  />
                }
              >
                {countdown}
              </TooltipTrigger>
              <TooltipPopup side="top">
                {gt`Resets ${{
                  time: formatUpcomingTimestamp(
                    new Date(row.resetsAtMs).toISOString(),
                    timestampFormat,
                    nowMs,
                    undefined,
                    m,
                  ),
                }}`}
              </TooltipPopup>
            </Tooltip>
          ) : null}
          <span
            data-testid="composer-quota-percent"
            className={cn("font-semibold", TONE_PERCENT_CLASS[row.tone])}
          >
            {remaining}%
          </span>
        </div>
      </div>
      <div
        className="h-1.5 w-full overflow-hidden rounded-full bg-foreground/10"
        role="progressbar"
        aria-label={gt`${{ window: label }} remaining`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={remaining}
      >
        {remaining > 0 ? (
          <div
            data-testid="composer-quota-fill"
            className={cn(
              "h-full min-w-1 rounded-full",
              props.activeGroup ? TONE_FILL_CLASS[row.tone] : "bg-info/55",
            )}
            style={{ width: `${remaining}%` }}
          />
        ) : null}
      </div>
    </div>
  );
}

function QuotaGroupSection(props: {
  readonly group: ComposerQuotaGroup;
  readonly first: boolean;
  readonly nowMs: number;
}) {
  const { group } = props;
  return (
    <section
      aria-label={group.label}
      data-testid="composer-quota-group"
      data-active={group.isActive ? "true" : "false"}
      className={cn("flex flex-col gap-2 px-3 py-2.5", !props.first && "border-t border-border/60")}
    >
      <div className="flex items-center gap-1.5">
        <span
          aria-hidden
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            group.isActive ? "bg-info" : "bg-muted-foreground/45",
          )}
        />
        <span className="truncate text-xs font-semibold text-foreground">{group.label}</span>
      </div>
      {group.rows.map((row) => (
        <QuotaRow key={row.id} row={row} activeGroup={group.isActive} nowMs={props.nowMs} />
      ))}
    </section>
  );
}

function ComposerQuotaPopoverContent(props: {
  readonly environmentId: EnvironmentId;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly state: ComposerQuotaState;
  readonly nowMs: number;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const canRefresh = useAtomValue(
    serverEnvironment.refreshProviders.permissionAtom(props.environmentId),
  );
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [refreshing, setRefreshing] = useState(false);
  const [coolingDown, setCoolingDown] = useState(false);

  const refresh = () => {
    if (refreshing || coolingDown) return;
    setRefreshing(true);
    // Pooled quota comes from limit sources, which only an environment-wide refresh rereads.
    const instanceId = props.state.fromPool ? null : props.providerInstanceId;
    void refreshUsageLimits(props.environmentId, () =>
      refreshProviders({
        environmentId: props.environmentId,
        input: { limitsOnly: true, ...(instanceId === null ? {} : { instanceId }) },
      }),
    ).finally(() => {
      setRefreshing(false);
      setCoolingDown(true);
      setTimeout(() => setCoolingDown(false), REFRESH_COOLDOWN_MS);
    });
  };

  return (
    <div className="flex flex-col" data-testid="composer-quota-popover">
      <div className="flex items-center justify-between gap-2 px-3 pt-2.5 pb-1.5">
        <span className="text-xs font-semibold text-foreground">
          <T context="composer quota card title">Account quota</T>
        </span>
        {canRefresh ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Refresh quota`}
                  data-testid="composer-quota-refresh"
                  data-refreshing={refreshing ? "true" : "false"}
                  disabled={refreshing || coolingDown}
                  onClick={refresh}
                />
              }
            >
              <RefreshIcon size="xs" refreshing={refreshing} />
            </TooltipTrigger>
            <TooltipPopup side="top">{gt`Refresh quota`}</TooltipPopup>
          </Tooltip>
        ) : null}
      </div>
      {props.state.groups.map((group, index) => (
        <QuotaGroupSection key={group.key} group={group} first={index === 0} nowMs={props.nowMs} />
      ))}
      <div className="border-t border-border/60 p-1">
        <Link
          to="/usage"
          data-testid="composer-quota-view-all"
          onClick={props.onClose}
          className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground outline-none transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <T context="composer quota card footer link">View accounts & quota</T>
          <ChevronRightIcon aria-hidden className="size-3.5" />
        </Link>
      </div>
    </div>
  );
}

function ComposerQuotaTriggerContent(props: { readonly state: ComposerQuotaState }) {
  const { trigger } = props.state;
  if (trigger.mode === "dual") {
    return (
      <>
        <DualQuotaRingSvg
          fiveHPercent={trigger.fiveHPercent}
          weeklyPercent={trigger.weeklyPercent}
        />
        <span data-composer-control-label data-testid="composer-quota-readout">
          {`${trigger.fiveHPercent}% / ${trigger.weeklyPercent}%`}
        </span>
      </>
    );
  }
  return (
    <>
      <SingleQuotaRingSvg percent={trigger.percent} tone={trigger.tone} />
      <span data-composer-control-label data-testid="composer-quota-readout">
        {`${trigger.percent}%`}
      </span>
    </>
  );
}

/** Account quota for the composer's provider: a compact ring that opens the pool breakdown. */
export function ComposerQuotaControl(props: ComposerQuotaControlProps) {
  const gt = useGT();
  const windowLabel = useWindowLabel();
  const composerFloatingLayerProps = useComposerMenuProps();
  const [open, setOpen] = useComposerMenuState(props.hidden);
  const providers = useEnvironmentProviders().get(props.environmentId) ?? EMPTY_PROVIDERS;
  const sources = useServerConfigs().get(props.environmentId)?.usageLimitSources ?? EMPTY_SOURCES;
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00Z`);

  const state = resolveComposerQuota({
    providerInstanceId: props.providerInstanceId,
    model: props.model,
    providers,
    sources,
    nowMs,
  });
  if (state === null) return null;

  const { trigger } = state;
  const ariaLabel =
    trigger.mode === "dual"
      ? gt`Account quota: ${{ fiveH: trigger.fiveHPercent }}% of 5h and ${{ weekly: trigger.weeklyPercent }}% of weekly left`
      : gt`Account quota: ${{ percent: trigger.percent }}% of ${{ window: windowLabel({ windowKey: trigger.windowKey, label: trigger.windowLabel }) }} left`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <ComposerControl
                  size={props.size ?? "sm"}
                  data-testid="composer-quota-trigger"
                  data-mode={trigger.mode}
                  data-tone={trigger.tone}
                  aria-label={ariaLabel}
                  className="gap-1 px-1.5 text-xs tabular-nums data-popup-open:bg-accent data-popup-open:text-foreground"
                />
              }
            />
          }
        >
          <ComposerQuotaTriggerContent state={state} />
        </TooltipTrigger>
        <TooltipPopup side="top">{gt`Account quota`}</TooltipPopup>
      </Tooltip>
      <PopoverPopup
        side="top"
        align="end"
        sideOffset={8}
        padding="none"
        className="w-[276px]"
        {...composerFloatingLayerProps}
      >
        {open ? (
          <ComposerQuotaPopoverContent
            environmentId={props.environmentId}
            providerInstanceId={props.providerInstanceId}
            state={state}
            nowMs={nowMs}
            onClose={() => setOpen(false)}
          />
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}
