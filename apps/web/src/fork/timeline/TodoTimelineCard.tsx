// fork: structured todo_list rendering for the timeline and the item inspector (Wave 2A).

import { useSyncLayout } from "@legendapp/list/react";
import type { OrchestrationV2PlanStep } from "@t3tools/contracts/orchestrationV2";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { T, useGT } from "gt-react";
import {
  ChevronDownIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleIcon,
  ListChecksIcon,
} from "lucide-react";
import { useState } from "react";

import { TimelineRowTimestamp } from "~/components/chat/TimelineRowParts";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { formatSlowToolDuration, parseTodoPhasePrefix } from "./ompPayloads";

interface TodoStepEntry {
  readonly step: OrchestrationV2PlanStep;
  readonly label: string;
}

interface TodoStepGroup {
  readonly key: string;
  readonly phase: string | null;
  readonly entries: ReadonlyArray<TodoStepEntry>;
}

/** Consecutive steps that name the same phase share one eyebrow; unprefixed steps stay flat. */
function groupTodoSteps(
  steps: ReadonlyArray<OrchestrationV2PlanStep>,
): ReadonlyArray<TodoStepGroup> {
  const groups: Array<TodoStepGroup & { readonly phaseKey: string | null }> = [];
  for (const step of steps) {
    const { phase, label } = parseTodoPhasePrefix(step.text);
    const phaseKey = phase?.toLowerCase() ?? null;
    const last = groups.at(-1);
    if (last && last.phaseKey === phaseKey) {
      groups[groups.length - 1] = { ...last, entries: [...last.entries, { step, label }] };
      continue;
    }
    groups.push({
      key: `${phaseKey ?? "plain"}:${groups.length}`,
      phaseKey,
      phase,
      entries: [{ step, label }],
    });
  }
  return groups;
}

function TodoStepRow({
  step,
  label,
  onToggleStep,
  saving,
}: TodoStepEntry & {
  readonly onToggleStep?: ((stepId: string) => Promise<boolean> | void) | undefined;
  readonly saving?: boolean | undefined;
}) {
  const gt = useGT();
  // Keyed to the status it was derived from, so a newer snapshot retires the preview on its own.
  const [preview, setPreview] = useState<{
    readonly stepId: string;
    readonly from: OrchestrationV2PlanStep["status"];
    readonly completed: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const completed =
    preview !== null && preview.stepId === step.id && preview.from === step.status
      ? preview.completed
      : step.status === "completed";
  const statusText = completed
    ? gt`Completed`
    : step.status === "running"
      ? gt`Running`
      : gt`Pending`;
  const duration = formatSlowToolDuration(step.durationMs);
  const icon = completed ? (
    <CircleCheckIcon aria-hidden className="size-3.5 text-success" />
  ) : step.status === "running" ? (
    <CircleDotIcon aria-hidden className="size-3.5 text-info" />
  ) : (
    <CircleIcon aria-hidden className="size-3.5 text-icon-muted" />
  );

  const toggle = async () => {
    if (onToggleStep === undefined || busy) return;
    setPreview({ stepId: step.id, from: step.status, completed: !completed });
    setBusy(true);
    try {
      if ((await onToggleStep(step.id)) === false) setPreview(null);
    } catch {
      setPreview(null);
    }
    setBusy(false);
  };

  return (
    <li className="flex items-start gap-2 text-xs leading-relaxed">
      {onToggleStep ? (
        <button
          type="button"
          aria-pressed={completed}
          aria-label={
            completed ? gt`Mark ${{ label }} as pending` : gt`Mark ${{ label }} as complete`
          }
          disabled={saving === true || busy}
          onClick={() => void toggle()}
          className="mt-px flex shrink-0 items-center rounded-sm p-0.5 transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60"
        >
          {icon}
        </button>
      ) : (
        <span className="mt-px flex shrink-0 items-center">{icon}</span>
      )}
      <span className="sr-only">{statusText}</span>
      <span
        className={cn(
          "min-w-0 flex-1 wrap-anywhere",
          completed
            ? "text-muted-foreground"
            : step.status === "running"
              ? "font-medium text-foreground"
              : "text-foreground/80",
        )}
      >
        {label}
      </span>
      {duration ? (
        <span className="shrink-0 text-3xs text-muted-foreground tabular-nums">{duration}</span>
      ) : null}
    </li>
  );
}

export function TodoStepList({
  steps,
  explanation,
  onToggleStep,
  savingStepId,
}: {
  readonly steps: ReadonlyArray<OrchestrationV2PlanStep>;
  readonly explanation?: string | undefined;
  /** Absent keeps the list read-only, as an older snapshot or a non-omp thread always is. */
  readonly onToggleStep?: ((stepId: string) => Promise<boolean> | void) | undefined;
  readonly savingStepId?: string | null | undefined;
}) {
  if (steps.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>No steps yet.</T>
      </p>
    );
  }
  return (
    <div className="space-y-2">
      {explanation ? (
        <p className="text-xs leading-relaxed wrap-anywhere text-muted-foreground">{explanation}</p>
      ) : null}
      {groupTodoSteps(steps).map((group) => (
        <div key={group.key} className="space-y-1">
          {group.phase ? (
            <p className="text-3xs font-medium uppercase tracking-wide text-muted-foreground">
              {group.phase}
            </p>
          ) : null}
          <ul className="space-y-1">
            {group.entries.map((entry) => (
              <TodoStepRow
                key={entry.step.id}
                step={entry.step}
                label={entry.label}
                onToggleStep={onToggleStep}
                saving={savingStepId === entry.step.id}
              />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function TodoTimelineCard({
  steps,
  explanation,
  createdAt,
  timestampFormat,
  defaultExpanded,
  workEntryId,
  visibility,
  onToggleStep,
  savingStepId,
}: {
  readonly steps: ReadonlyArray<OrchestrationV2PlanStep>;
  readonly explanation?: string | undefined;
  readonly createdAt: string;
  readonly timestampFormat: TimestampFormat;
  /** The newest snapshot in the thread opens inline; older ones stay compact bars. */
  readonly defaultExpanded: boolean;
  readonly workEntryId?: string | undefined;
  readonly visibility?: string | undefined;
  readonly onToggleStep?: ((stepId: string) => Promise<boolean> | void) | undefined;
  readonly savingStepId?: string | null | undefined;
}) {
  const gt = useGT();
  const [choice, setChoice] = useState<{ defaultExpanded: boolean; open: boolean } | null>(null);
  const expanded = choice?.defaultExpanded === defaultExpanded ? choice.open : defaultExpanded;
  const syncLayout = useSyncLayout();
  const total = steps.length;
  const done = steps.filter((step) => step.status === "completed").length;
  const allDone = total > 0 && done === total;
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);
  const currentStep =
    steps.find((step) => step.status === "running") ??
    steps.find((step) => step.status === "pending");
  const summary = currentStep
    ? parseTodoPhasePrefix(currentStep.text).label
    : allDone
      ? gt`All steps complete`
      : gt`No steps yet`;
  const toggle = () => {
    setChoice({ defaultExpanded, open: !expanded });
    syncLayout();
  };

  if (!expanded) {
    return (
      <button
        type="button"
        data-work-entry-id={workEntryId}
        data-v2-item-type="todo_list"
        data-v2-item-visibility={visibility}
        aria-expanded={false}
        onClick={toggle}
        className="group/timeline-row flex w-full min-w-0 items-center gap-2 rounded-lg border border-border/65 bg-card/45 px-2.5 py-1.5 text-left transition-colors hover:border-border hover:bg-card/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        <ListChecksIcon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />
        <span className="min-w-0 flex-1 truncate text-xs text-secondary-label">{summary}</span>
        <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
          {done}/{total}
        </span>
        <TimelineRowTimestamp
          createdAt={createdAt}
          timestampFormat={timestampFormat}
          alwaysVisible
        />
        <ChevronDownIcon aria-hidden className="size-3 shrink-0 text-icon-muted" />
      </button>
    );
  }

  return (
    <section
      data-work-entry-id={workEntryId}
      data-v2-item-type="todo_list"
      data-v2-item-visibility={visibility}
      className="group/timeline-row rounded-xl border border-border/65 bg-card/45 px-3 py-2.5"
    >
      <div className="flex min-w-0 items-center gap-2">
        <ListChecksIcon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          <T>Tasks</T>
        </span>
        <Badge size="sm" variant={allDone ? "success" : "secondary"}>
          {done}/{total}
        </Badge>
        <TimelineRowTimestamp
          createdAt={createdAt}
          timestampFormat={timestampFormat}
          alwaysVisible
        />
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Collapse tasks`}
          aria-expanded
          onClick={toggle}
        >
          <ChevronDownIcon aria-hidden className="size-3 rotate-180" />
        </Button>
      </div>
      <div
        role="progressbar"
        aria-label={gt`Task progress`}
        aria-valuemin={0}
        aria-valuemax={Math.max(1, total)}
        aria-valuenow={done}
        className="mt-2 h-0.5 w-full overflow-hidden rounded-full bg-border/60"
      >
        <div
          className={cn("h-full rounded-full", allDone ? "bg-success" : "bg-info")}
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="mt-2.5">
        <TodoStepList
          steps={steps}
          explanation={explanation}
          onToggleStep={onToggleStep}
          savingStepId={savingStepId}
        />
      </div>
    </section>
  );
}
