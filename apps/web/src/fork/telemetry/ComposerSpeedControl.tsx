import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import type { ReactNode } from "react";
import { useGT, useLocale } from "gt-react";

import { ComposerControl, type ComposerControlSize } from "~/components/chat/ComposerControl";
import { useComposerMenuProps } from "~/components/chat/composerEventScope";
import { useComposerMenuState } from "~/components/chat/useComposerMenuState";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import type { AntigravitySessionTelemetryResult } from "./antigravityTelemetryTypes";
import {
  ComposerSessionStatsCard,
  type ComposerSessionStatsCardProps,
} from "./ComposerSessionStatsCard";
import {
  formatTokensPerSecond,
  resolveComposerSpeedReading,
  speedDialAngle,
  speedTone,
  type ComposerFallbackSession,
  type SpeedTone,
} from "./composerSessionStats.logic";

export interface ComposerSpeedControlProps {
  readonly richTelemetry: AntigravitySessionTelemetryResult | null;
  readonly fallbackSession: ComposerFallbackSession;
  readonly requestedModel: string | null | undefined;
  readonly latestTurn?: OrchestrationV2ProviderTurn | null | undefined;
  readonly pricingSettings?: ComposerSessionStatsCardProps["pricingSettings"];
  readonly subagentSummarySlot?: ReactNode;
  readonly size?: ComposerControlSize;
  readonly hidden?: boolean;
  readonly onOpen?: () => void;
}

const SPEED_TONE_CLASS: Record<SpeedTone, string> = {
  fast: "text-success-foreground",
  slow: "text-warning-foreground",
  normal: "text-muted-foreground",
};

function SpeedDialSvg(props: {
  readonly tokensPerSecond: number | null;
  readonly tone: SpeedTone;
}) {
  const angle = speedDialAngle(props.tokensPerSecond);
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-composer-control-icon
      data-testid="composer-speed-dial"
      data-angle={angle}
      className={cn("size-3.5 shrink-0", SPEED_TONE_CLASS[props.tone])}
    >
      <circle cx="12" cy="12" r="9.1" strokeWidth="2.15" />
      <path d="M7.7 16.3a6.1 6.1 0 1 1 8.6 0" strokeWidth="1.55" strokeOpacity="0.35" />
      <line
        x1="12"
        y1="12.2"
        x2="12"
        y2="6.4"
        strokeWidth="2"
        transform={`rotate(${angle} 12 12.2)`}
      />
      <circle cx="12" cy="12.2" r="1.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function ComposerSpeedControl(props: ComposerSpeedControlProps) {
  const gt = useGT();
  const locale = useLocale();
  const composerFloatingLayerProps = useComposerMenuProps();
  const [open, setOpen] = useComposerMenuState(props.hidden);
  const reading = resolveComposerSpeedReading({
    richTelemetry: props.richTelemetry,
    fallbackSession: props.fallbackSession,
  });
  if (reading === null) return null;

  const tone = speedTone(reading.tokensPerSecond);
  const ariaLabel =
    reading.tokensPerSecond !== null
      ? gt`Generation speed ${{ speed: formatTokensPerSecond(reading.tokensPerSecond) }}, open session statistics`
      : gt`Open session statistics`;

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen) props.onOpen?.();
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <ComposerControl
                  size={props.size ?? "sm"}
                  data-testid="composer-speed-trigger"
                  data-tone={tone}
                  aria-label={ariaLabel}
                  className="gap-1 px-1.5 text-xs tabular-nums data-popup-open:bg-accent data-popup-open:text-foreground"
                />
              }
            />
          }
        >
          <SpeedDialSvg tokensPerSecond={reading.tokensPerSecond} tone={tone} />
          {reading.tokensPerSecond !== null ? (
            <span data-composer-control-label className={SPEED_TONE_CLASS[tone]}>
              {formatTokensPerSecond(reading.tokensPerSecond)}
            </span>
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side="top">{gt`Session statistics`}</TooltipPopup>
      </Tooltip>
      <PopoverPopup
        side="top"
        align="end"
        sideOffset={8}
        padding="none"
        className="w-[356px] max-w-[calc(100vw-2rem)]"
        {...composerFloatingLayerProps}
      >
        {open ? (
          <div
            data-testid="composer-speed-popover"
            className="max-h-[min(74vh,580px)] overflow-y-auto"
          >
            <ComposerSessionStatsCard
              richTelemetry={props.richTelemetry}
              fallbackSession={props.fallbackSession}
              requestedModel={props.requestedModel}
              latestTurn={props.latestTurn}
              locale={locale}
              pricingSettings={props.pricingSettings}
              subagentSummarySlot={props.subagentSummarySlot}
            />
          </div>
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}
