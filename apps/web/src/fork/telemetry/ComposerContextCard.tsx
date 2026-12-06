import { ChevronDownIcon, ChevronRightIcon, Minimize2Icon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { T, useGT } from "gt-react";

import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import type {
  AntigravityContextTelemetry,
  AntigravityModelContextEntry,
} from "./antigravityTelemetryTypes";
import {
  formatTelemetryPercent,
  formatTelemetryTokens,
  modelContextTone,
  resolveComposerContextCard,
  type ComposerContextCategoryKind,
  type ComposerContextFallbackBreakdown,
  type ComposerContextRow,
  type ComposerStepCacheSplit,
} from "./composerContextCard.logic";

export interface ThreadHudCompactContext {
  readonly onCompact: () => void;
  readonly disabled: boolean;
  readonly disabledReason: string | null;
}

export interface ComposerContextCardProps {
  readonly richContext: AntigravityContextTelemetry | null;
  readonly fallbackBreakdown: ComposerContextFallbackBreakdown;
  readonly subagents?: ReactNode;
  readonly compactContext?: ThreadHudCompactContext | undefined;
  readonly headerAction?: ReactNode;
  readonly onClose?: () => void;
}

const SEGMENT_CLASS: Record<ComposerContextCategoryKind, string> = {
  messages: "bg-info",
  systemPrompt: "bg-warning",
  systemBase: "bg-warning",
  compactionBase: "bg-warning",
  tools: "bg-success",
  skills: "bg-muted-foreground/55",
  subagents: "bg-primary",
  rules: "bg-muted-foreground/40",
  mcpTools: "bg-update",
  plugins: "bg-muted-foreground/50",
  memories: "bg-muted-foreground/45",
  custom: "bg-muted-foreground/35",
  unspecified: "bg-muted-foreground/30",
  free: "bg-muted inset-ring inset-ring-border",
};

const MODEL_BAR_CLASS = {
  normal: "bg-primary",
  warning: "bg-warning",
  error: "bg-error",
} as const;

function ContextBadge(props: { readonly children: ReactNode; readonly tone: "primary" | "muted" }) {
  return (
    <span
      data-testid="composer-context-badge"
      className={cn(
        "shrink-0 rounded-full px-1.5 py-px text-3xs font-medium",
        props.tone === "primary" ? "bg-primary/14 text-primary" : "bg-muted text-muted-foreground",
      )}
    >
      {props.children}
    </span>
  );
}

function StepCacheSection(props: { readonly split: ComposerStepCacheSplit }) {
  const gt = useGT();
  const { split } = props;
  const rows = [
    {
      key: "cached",
      dot: "bg-info",
      label: gt({ context: "context cache reuse label" })`Cached context`,
      tokens: split.cachedTokens,
      percent: split.cachedPercent,
    },
    {
      key: "new",
      dot: "bg-warning",
      label: gt({ context: "context new input label" })`New input this step`,
      tokens: split.newTokens,
      percent: split.newPercent,
    },
  ];
  return (
    <div
      data-testid="composer-context-step-cache"
      className="flex flex-col gap-1 border-t border-border/60 pt-2.5"
    >
      <div
        role="img"
        aria-label={gt`Step input ${{ cached: formatTelemetryPercent(split.cachedPercent) }} cached, ${{ fresh: formatTelemetryPercent(split.newPercent) }} new`}
        className="mb-0.5 flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-muted"
      >
        {split.cachedPercent > 0 ? (
          <span
            data-testid="composer-context-step-cache-cached"
            className={cn(
              "h-full shrink-0 bg-info",
              split.newPercent > 0 ? "rounded-l-full" : "rounded-full",
            )}
            style={{ width: `${split.cachedPercent}%` }}
          />
        ) : null}
        {split.newPercent > 0 ? (
          <span
            data-testid="composer-context-step-cache-new"
            className={cn(
              "h-full min-w-px flex-1 bg-warning",
              split.cachedPercent > 0 ? "rounded-r-full" : "rounded-full",
            )}
          />
        ) : null}
      </div>
      {rows.map((row) => (
        <div
          key={row.key}
          data-testid={`composer-context-step-cache-row-${row.key}`}
          className="flex items-center gap-2.5 px-1.5 text-xs tabular-nums"
        >
          <span aria-hidden className={cn("size-2 shrink-0 rounded-full", row.dot)} />
          <span className="min-w-0 flex-1 truncate text-foreground/80">{row.label}</span>
          <span className="shrink-0 text-muted-foreground">
            {formatTelemetryTokens(row.tokens)}
          </span>
          <span className="w-11 shrink-0 text-right font-medium text-foreground">
            {formatTelemetryPercent(row.percent)}
          </span>
        </div>
      ))}
    </div>
  );
}

function modelRoleLabel(role: string, gt: ReturnType<typeof useGT>): string | null {
  const normalized = role.trim().toLowerCase();
  if (normalized.startsWith("exec")) return gt({ context: "orchestrator model role" })`Exec`;
  if (normalized.startsWith("plan")) return gt({ context: "orchestrator model role" })`Plan`;
  return null;
}

function OrchestratorModels(props: {
  readonly models: ReadonlyArray<AntigravityModelContextEntry>;
}) {
  const gt = useGT();
  return (
    <div
      data-testid="composer-context-models"
      className="flex flex-col gap-2 border-t border-border/60 pt-2.5"
    >
      <span className="text-xs text-muted-foreground">
        <T context="orchestrator section title">Orchestrator context</T>
      </span>
      {props.models.map((entry) => {
        const role = modelRoleLabel(entry.role, gt);
        const percent = entry.usedPercent;
        const tone = modelContextTone(percent);
        return (
          <div
            key={entry.key}
            data-testid={`composer-context-model-${entry.key}`}
            className="flex flex-col gap-1"
          >
            <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
              <div className="flex min-w-0 items-center gap-1.5">
                <span
                  aria-hidden
                  className={cn(
                    "size-1.75 shrink-0 rounded-full",
                    entry.isCurrent ? "bg-primary" : "border border-muted-foreground",
                  )}
                />
                {role !== null ? (
                  <span className="shrink-0 rounded bg-muted px-1 text-3xs text-muted-foreground">
                    {role}
                  </span>
                ) : null}
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span
                        className={cn(
                          "truncate",
                          entry.isCurrent ? "font-medium text-foreground" : "text-foreground/80",
                        )}
                      />
                    }
                  >
                    {entry.shortName}
                  </TooltipTrigger>
                  <TooltipPopup side="top">{entry.fullName || entry.shortName}</TooltipPopup>
                </Tooltip>
                {entry.isCurrent ? (
                  <span className="shrink-0 rounded bg-primary/14 px-1 text-3xs text-primary">
                    <T context="orchestrator model is in use">Active</T>
                  </span>
                ) : null}
                {entry.compactions > 0 ? (
                  <span
                    aria-label={gt`Compacted ${{ count: entry.compactions }} times`}
                    className="shrink-0 rounded-full bg-muted px-1 text-3xs text-muted-foreground"
                  >
                    {entry.compactions}
                  </span>
                ) : null}
              </div>
              {percent !== null ? (
                <span className="shrink-0 font-medium text-foreground">
                  {formatTelemetryPercent(percent)}
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-2 tabular-nums">
              <div className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
                <div
                  className={cn(
                    "h-full rounded-full",
                    MODEL_BAR_CLASS[tone],
                    tone === "normal" && !entry.isCurrent && "opacity-60",
                  )}
                  style={{ width: `${Math.min(100, Math.max(0, percent ?? 0))}%` }}
                />
              </div>
              <span className="shrink-0 text-3xs text-muted-foreground">
                {entry.maxTokens !== null
                  ? `${formatTelemetryTokens(entry.usedTokens)} / ${formatTelemetryTokens(entry.maxTokens)}`
                  : formatTelemetryTokens(entry.usedTokens)}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function CompactButton(props: {
  readonly compactContext: ThreadHudCompactContext;
  readonly onClose?: (() => void) | undefined;
}) {
  const { compactContext } = props;
  const button = (
    <Button
      size="xs"
      variant="outline"
      disabled={compactContext.disabled}
      data-testid="composer-context-compact"
      onClick={() => {
        compactContext.onCompact();
        props.onClose?.();
      }}
    >
      <Minimize2Icon aria-hidden />
      <span>
        <T context="context compaction action">Compact</T>
      </span>
    </Button>
  );
  if (!compactContext.disabled || !compactContext.disabledReason) return button;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>{button}</TooltipTrigger>
      <TooltipPopup side="top">{compactContext.disabledReason}</TooltipPopup>
    </Tooltip>
  );
}

export function ComposerContextCard(props: ComposerContextCardProps) {
  const gt = useGT();
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [expandedKeys, setExpandedKeys] = useState<Readonly<Record<string, boolean>>>({});
  const model = resolveComposerContextCard({
    richContext: props.richContext,
    fallbackBreakdown: props.fallbackBreakdown,
  });

  const categoryLabel = (row: ComposerContextRow): string => {
    switch (row.kind) {
      case "messages":
        return gt({ context: "context breakdown bucket" })`Messages`;
      case "systemPrompt":
        return gt({ context: "context breakdown bucket" })`System prompt`;
      case "systemBase":
        return gt({ context: "context breakdown bucket" })`System base`;
      case "compactionBase":
        return gt({ context: "context breakdown bucket" })`Compaction base`;
      case "tools":
        return gt({ context: "context breakdown bucket" })`System tools`;
      case "skills":
        return gt({ context: "context breakdown bucket" })`Skills`;
      case "subagents":
        return gt({ context: "context breakdown bucket" })`Subagents`;
      case "rules":
        return gt({ context: "context breakdown bucket" })`Rules`;
      case "mcpTools":
        return gt({ context: "context breakdown bucket" })`MCP tools`;
      case "plugins":
        return gt({ context: "context breakdown bucket" })`Plugins`;
      case "memories":
        return gt({ context: "context breakdown bucket" })`Memory files`;
      case "unspecified":
        return gt({ context: "context breakdown bucket" })`Other overhead`;
      case "free":
        return gt({ context: "context breakdown bucket" })`Remaining space`;
      case "custom":
        return row.rawLabel;
    }
  };

  const linkHover = (key: string) => ({
    onPointerEnter: () => setHoveredKey(key),
    onPointerLeave: () => setHoveredKey(null),
  });
  const linkedState = (key: string) =>
    hoveredKey === null ? "idle" : hoveredKey === key ? "active" : "dimmed";

  const pendingTooltip =
    model?.compactedPending && model.preCompactPercent !== null && model.usedPercent !== null
      ? gt`Context just compacted (${{ before: formatTelemetryPercent(model.preCompactPercent) }} to ~${{ after: formatTelemetryPercent(model.usedPercent) }}). Exact provider tokens update after your next message.`
      : gt`Context just compacted. Exact provider tokens update after your next message.`;

  return (
    <div
      data-testid="composer-context-card"
      data-source={model?.source ?? "empty"}
      className="flex flex-col gap-3 px-3 py-2.5"
    >
      <div className="flex min-h-6 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-xs text-muted-foreground">
            <T context="composer telemetry card title">Context window</T>
          </span>
          {model?.compactedPending ? (
            <Tooltip>
              <TooltipTrigger render={<span className="inline-flex" />}>
                <ContextBadge tone="primary">
                  <T context="context compaction badge">Compacted (est.)</T>
                </ContextBadge>
              </TooltipTrigger>
              <TooltipPopup side="top" className="max-w-64">
                {pendingTooltip}
              </TooltipPopup>
            </Tooltip>
          ) : model !== null && model.compactions > 0 ? (
            <ContextBadge tone="muted">
              {gt({ context: "context compaction count badge" })`Compacted ${{
                count: model.compactions,
              }}x`}
            </ContextBadge>
          ) : null}
        </div>
        {props.headerAction}
      </div>

      {model === null ? (
        <p className="text-xs text-muted-foreground">
          <T context="context window empty state">
            Context window telemetry is not reported by this provider yet.
          </T>
        </p>
      ) : (
        <>
          <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-3 tabular-nums">
              <div className="flex items-center gap-1.5">
                <span
                  data-testid="composer-context-used"
                  className="text-sm font-semibold text-foreground"
                >
                  {model.usedPercent === null
                    ? gt`Used ${{ tokens: formatTelemetryTokens(model.usedTokens) }}`
                    : model.compactedPending
                      ? gt`Used ~${{ percent: formatTelemetryPercent(model.usedPercent) }}`
                      : gt`Used ${{ percent: formatTelemetryPercent(model.usedPercent) }}`}
                </span>
                {model.over200k && model.source === "estimated" ? (
                  <span className="rounded bg-warning/15 px-1 py-0.5 text-3xs font-semibold text-warning-foreground">
                    !200k+
                  </span>
                ) : null}
              </div>
              <span
                data-testid="composer-context-capacity"
                className="shrink-0 text-xs whitespace-nowrap text-muted-foreground"
              >
                {`${model.compactedPending ? "~" : ""}${formatTelemetryTokens(model.usedTokens)}${
                  model.maxTokens !== null ? ` / ${formatTelemetryTokens(model.maxTokens)}` : ""
                }`}
              </span>
            </div>

            <div
              data-testid="composer-context-bar"
              role={model.usedPercent === null ? "img" : "meter"}
              aria-label={gt`Context usage`}
              aria-valuenow={model.usedPercent ?? undefined}
              aria-valuemin={model.usedPercent === null ? undefined : 0}
              aria-valuemax={model.usedPercent === null ? undefined : 100}
              className="relative flex h-[7px] w-full gap-px overflow-hidden rounded-full bg-muted"
            >
              {model.rows.map((row) =>
                row.segmentPercent > 0 ? (
                  <span
                    key={row.key}
                    data-testid={`composer-context-segment-${row.key}`}
                    data-state={linkedState(row.key)}
                    {...linkHover(row.key)}
                    className={cn(
                      "h-full shrink-0 transition-opacity duration-150",
                      SEGMENT_CLASS[row.kind],
                      linkedState(row.key) === "dimmed" ? "opacity-35" : "opacity-100",
                    )}
                    style={{ width: `${row.segmentPercent}%` }}
                  />
                ) : null,
              )}
              {model.autoCompactTickPercent !== null ? (
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-foreground/80"
                  style={{
                    left: `clamp(1px, ${model.autoCompactTickPercent}%, calc(100% - 1px))`,
                  }}
                />
              ) : null}
            </div>
          </div>

          <div className="-mx-1.5 flex flex-col gap-px" data-testid="composer-context-rows">
            {model.rows.map((row) => {
              const expandable = row.children.length > 0;
              const expanded = expandable && expandedKeys[row.key] === true;
              const state = linkedState(row.key);
              const rowClassName = cn(
                "flex w-full items-center gap-2.5 rounded-md px-1.5 py-0.5 text-left text-xs tabular-nums transition-[background-color,opacity] duration-150",
                state === "active" && "bg-accent/55",
                state === "dimmed" && "opacity-35",
              );
              const content = (
                <>
                  <span
                    aria-hidden
                    className={cn("size-2.5 shrink-0 rounded-xs", SEGMENT_CLASS[row.kind])}
                  />
                  <span className="flex min-w-0 flex-1 items-center gap-1">
                    <span className="truncate text-foreground/80">{categoryLabel(row)}</span>
                    {expandable ? (
                      expanded ? (
                        <ChevronDownIcon
                          aria-hidden
                          className="size-3 shrink-0 text-muted-foreground"
                        />
                      ) : (
                        <ChevronRightIcon
                          aria-hidden
                          className="size-3 shrink-0 text-muted-foreground"
                        />
                      )
                    ) : null}
                  </span>
                  <span className="shrink-0 text-right whitespace-nowrap text-muted-foreground">
                    {row.approximate
                      ? `≈ ${formatTelemetryTokens(row.tokens)}`
                      : formatTelemetryTokens(row.tokens)}
                  </span>
                  <span className="w-11 shrink-0 text-right font-medium text-foreground">
                    {formatTelemetryPercent(row.percent)}
                  </span>
                </>
              );
              if (!expandable) {
                return (
                  <div
                    key={row.key}
                    data-testid={`composer-context-row-${row.key}`}
                    data-state={state}
                    {...linkHover(row.key)}
                    className={rowClassName}
                  >
                    {content}
                  </div>
                );
              }
              return (
                <div key={row.key} className="flex flex-col gap-px">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    data-testid={`composer-context-row-${row.key}`}
                    data-state={state}
                    {...linkHover(row.key)}
                    onFocus={() => setHoveredKey(row.key)}
                    onBlur={() => setHoveredKey(null)}
                    onClick={() =>
                      setExpandedKeys((current) => ({ ...current, [row.key]: !current[row.key] }))
                    }
                    className={cn(
                      rowClassName,
                      "cursor-pointer outline-none hover:bg-accent/55 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    )}
                  >
                    {content}
                  </button>
                  {expanded ? (
                    <div
                      data-testid={`composer-context-children-${row.key}`}
                      className="flex flex-col gap-px ps-6 pe-1.5"
                    >
                      {row.children.map((child) => (
                        <div
                          key={child.key}
                          data-testid={`composer-context-child-${child.key}`}
                          className="flex items-center gap-2.5 py-px text-xs text-muted-foreground tabular-nums"
                        >
                          <span className="min-w-0 flex-1 truncate">{child.label}</span>
                          <span className="shrink-0 text-right whitespace-nowrap">
                            {formatTelemetryTokens(child.tokens)}
                          </span>
                          <span className="w-11 shrink-0 text-right">
                            {formatTelemetryPercent(child.percent)}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
            {model.source === "estimated" ? (
              <p
                data-testid="composer-context-estimated-note"
                className="px-1.5 pt-1 text-3xs text-muted-foreground/80"
              >
                <T context="context breakdown approximation note">
                  Breakdown estimated from visible thread items.
                </T>
              </p>
            ) : null}
          </div>

          {model.stepCache !== null ? <StepCacheSection split={model.stepCache} /> : null}
          {model.models.length > 0 ? <OrchestratorModels models={model.models} /> : null}
        </>
      )}

      {props.subagents ? (
        <div data-testid="composer-context-subagents" className="border-t border-border/60 pt-2.5">
          {props.subagents}
        </div>
      ) : null}

      {props.compactContext ? (
        <div className="flex justify-end border-t border-border/60 pt-2">
          <CompactButton compactContext={props.compactContext} onClose={props.onClose} />
        </div>
      ) : null}
    </div>
  );
}
