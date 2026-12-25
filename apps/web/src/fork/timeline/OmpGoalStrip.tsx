// fork: long-running goal progress for a live omp session (Wave 3).
// A non-omp thread passes no query at all and renders nothing.

import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OmpGoalStatus } from "@t3tools/contracts/ompLiveControls";
import { msg, useGT, useMessages } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { formatGoalElapsed, goalBudgetProgress, type OmpGoalBudgetTone } from "./ompLiveUi.logic";
import { formatCompactTokenCount } from "./ompPayloads";

const STATUS = {
  active: { label: msg({ context: "omp goal status" })`Active`, variant: "info" },
  paused: { label: msg({ context: "omp goal status" })`Paused`, variant: "secondary" },
  "budget-limited": {
    label: msg({ context: "omp goal status" })`Budget reached`,
    variant: "warning",
  },
  complete: { label: msg({ context: "omp goal status" })`Complete`, variant: "success" },
  dropped: { label: msg({ context: "omp goal status" })`Dropped`, variant: "secondary" },
} as const satisfies Record<OmpGoalStatus, object>;

const BUDGET_TONE_CLASS: Record<OmpGoalBudgetTone, string> = {
  normal: "bg-info",
  warning: "bg-warning",
  destructive: "bg-destructive",
};

type GoalOp = "pause" | "resume" | "drop";

export function OmpGoalStrip({
  environmentId,
  threadId,
  isOmpThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly isOmpThread: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const capabilities = useEnvironmentQuery(
    isOmpThread ? serverEnvironment.ompCapabilities({ environmentId, input: { threadId } }) : null,
    m,
  ).data;
  const live = capabilities?.available === true ? capabilities.capabilities : null;
  const goalQuery = useEnvironmentQuery(
    isOmpThread && live?.goal === true
      ? serverEnvironment.ompGoal({ environmentId, input: { threadId } })
      : null,
    m,
  );
  const setGoal = useAtomCommand(serverEnvironment.ompSetGoal, { reportFailure: false });
  const [pendingOp, setPendingOp] = useState<GoalOp | null>(null);
  const goal = goalQuery.data?.goal ?? null;

  if (!isOmpThread || goal === null) return null;

  const budget = goalBudgetProgress(goal);
  const status = STATUS[goal.status];

  const run = async (op: GoalOp) => {
    if (pendingOp !== null) return;
    setPendingOp(op);
    const result = await setGoal({ environmentId, input: { threadId, op } });
    setPendingOp(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not update the goal` });
      return;
    }
    if (!result.value.ok) {
      toastManager.add({
        type: "error",
        title: gt`Could not update the goal`,
        ...(result.value.error === undefined ? {} : { description: result.value.error }),
      });
      return;
    }
    goalQuery.refresh();
  };

  return (
    <section
      data-testid="omp-goal-strip"
      aria-label={gt`Long-running goal`}
      className="flex min-w-0 shrink-0 items-center gap-2 border-b border-border/70 bg-card/45 px-3 py-1.5"
    >
      <Badge size="sm" variant={status.variant}>
        {m(status.label)}
      </Badge>
      <span className="min-w-0 flex-1 truncate text-xs text-foreground">{goal.objective}</span>
      {budget ? (
        <>
          <div
            role="progressbar"
            aria-label={gt`Goal token budget`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={budget.percent}
            className="h-0.5 w-24 shrink-0 overflow-hidden rounded-full bg-border/60"
          >
            <div
              className={cn("h-full rounded-full", BUDGET_TONE_CLASS[budget.tone])}
              style={{ width: `${budget.percent}%` }}
            />
          </div>
          <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
            {formatCompactTokenCount(goal.tokensUsed)} /{" "}
            {formatCompactTokenCount(goal.tokenBudget ?? 0)}
          </span>
        </>
      ) : null}
      <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
        {formatGoalElapsed(goal.timeUsedSeconds)}
      </span>
      {canOperate ? (
        <>
          {goal.status === "paused" ? (
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              disabled={pendingOp !== null}
              onClick={() => void run("resume")}
            >
              {gt`Resume`}
            </Button>
          ) : goal.status === "active" || goal.status === "budget-limited" ? (
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              disabled={pendingOp !== null}
              onClick={() => void run("pause")}
            >
              {gt`Pause`}
            </Button>
          ) : null}
          {goal.status !== "dropped" && goal.status !== "complete" ? (
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              disabled={pendingOp !== null}
              onClick={() => void run("drop")}
            >
              {gt`Drop`}
            </Button>
          ) : null}
        </>
      ) : null}
      <Button
        type="button"
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Refresh goal`}
        disabled={goalQuery.isPending}
        onClick={goalQuery.refresh}
      >
        <RefreshCwIcon aria-hidden className="size-3" />
      </Button>
    </section>
  );
}
