// fork: write-back and presentation helpers for omp's live control surface (Wave 3).
// Pure: every helper narrows from the wire types, so an unavailable omp session degrades to nothing.

import type {
  OmpBtwRecord,
  OmpGoal,
  OmpSubagentMessageEntry,
  OmpTodoItem,
  OmpTodoPhase,
  OmpTodoStatus,
} from "@t3tools/contracts/ompLiveControls";
import type { OrchestrationV2PlanStep } from "@t3tools/contracts/orchestrationV2";

import { parseTodoPhasePrefix } from "./ompPayloads";

/** The projection flattens unprefixed steps, so the phase omp should file them under is ours to name. */
export const DEFAULT_OMP_TODO_PHASE_NAME = "Tasks";

type PlanStepStatus = OrchestrationV2PlanStep["status"];

function toggledPlanStepStatus(status: PlanStepStatus): PlanStepStatus {
  return status === "completed" ? "pending" : "completed";
}

function ompTodoStatus(status: PlanStepStatus): OmpTodoStatus {
  return status === "running" ? "in_progress" : status;
}

/**
 * Rebuilds omp's phase list from a projected snapshot, flipping one step. Runs of the same phase
 * stay in one phase, matching how the card groups them, and a phase name is never re-prefixed
 * onto its task content.
 */
export function stepsToOmpTodoPhases(
  steps: ReadonlyArray<OrchestrationV2PlanStep>,
  toggleStepId: string | null | undefined,
  defaultPhaseName: string,
): ReadonlyArray<OmpTodoPhase> {
  const fallback = defaultPhaseName.trim() || DEFAULT_OMP_TODO_PHASE_NAME;
  const phases: Array<{ readonly key: string; readonly name: string; tasks: Array<OmpTodoItem> }> =
    [];
  for (const step of steps) {
    const { phase, label } = parseTodoPhasePrefix(step.text);
    const name = phase ?? fallback;
    const key = name.toLowerCase();
    const status = step.id === toggleStepId ? toggledPlanStepStatus(step.status) : step.status;
    const task: OmpTodoItem = { content: label, status: ompTodoStatus(status) };
    const last = phases.at(-1);
    if (last && last.key === key) {
      last.tasks.push(task);
      continue;
    }
    phases.push({ key, name, tasks: [task] });
  }
  return phases.map(({ name, tasks }) => ({ name, tasks }));
}

export type OmpGoalBudgetTone = "normal" | "warning" | "destructive";

export interface OmpGoalBudgetProgress {
  readonly percent: number;
  readonly tone: OmpGoalBudgetTone;
}

/** Null when the goal runs without a budget, so the strip never shows a fabricated bar. */
export function goalBudgetProgress(goal: OmpGoal): OmpGoalBudgetProgress | null {
  const budget = goal.tokenBudget;
  if (budget === undefined || !Number.isFinite(budget) || budget <= 0) return null;
  const used = Number.isFinite(goal.tokensUsed) ? Math.max(0, goal.tokensUsed) : 0;
  const percent = Math.min(100, Math.max(0, Math.round((used / budget) * 100)));
  return {
    percent,
    tone: percent >= 95 ? "destructive" : percent >= 75 ? "warning" : "normal",
  };
}

/** Tabular and compact, so a long-running goal does not reflow the strip as its seconds tick. */
export function formatGoalElapsed(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const rest = total - minutes * 60;
  if (minutes < 60) return `${minutes}m ${String(rest).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes - hours * 60).padStart(2, "0")}m`;
}

export type OmpSubagentRole = OmpSubagentMessageEntry["role"];
export type OmpSubagentRoleTone = "info" | "secondary" | "success" | "warning";

export interface OmpSubagentProcessEntry {
  readonly key: string;
  readonly role: OmpSubagentRole;
  readonly tone: OmpSubagentRoleTone;
  readonly text: string;
  readonly thinking: string | null;
  readonly toolName: string | null;
  readonly isError: boolean;
  readonly timestamp: number | null;
}

export function subagentRoleTone(role: OmpSubagentRole): OmpSubagentRoleTone {
  switch (role) {
    case "user":
      return "info";
    case "assistant":
      return "secondary";
    case "toolResult":
      return "success";
    case "system":
      return "warning";
  }
}

/** Drops turns with neither prose nor thinking, which would otherwise render as empty bubbles. */
export function subagentProcessEntries(
  messages: ReadonlyArray<OmpSubagentMessageEntry>,
): ReadonlyArray<OmpSubagentProcessEntry> {
  const entries: Array<OmpSubagentProcessEntry> = [];
  messages.forEach((message, index) => {
    const text = message.text.trim();
    const thinking = message.thinking?.trim() ?? "";
    if (text.length === 0 && thinking.length === 0) return;
    entries.push({
      key: `${index}`,
      role: message.role,
      tone: subagentRoleTone(message.role),
      text,
      thinking: thinking.length > 0 ? thinking : null,
      toolName: message.toolName?.trim() || null,
      isError: message.isError === true,
      timestamp:
        typeof message.timestamp === "number" && Number.isFinite(message.timestamp)
          ? message.timestamp
          : null,
    });
  });
  return entries;
}

export type OmpBtwTurnStatus = OmpBtwRecord["status"];

export interface OmpBtwTurnEntry {
  readonly key: string;
  readonly question: string;
  readonly answer: string;
  readonly status: OmpBtwTurnStatus;
  readonly error: string | null;
  readonly isFollowUp: boolean;
}

/** A record's own fields are its first turn; its follow-ups continue the same thread. */
export function btwRecordTurns(record: OmpBtwRecord): ReadonlyArray<OmpBtwTurnEntry> {
  const turns: Array<OmpBtwTurnEntry> = [
    {
      key: `${record.id}:0`,
      question: record.question,
      answer: record.answer,
      status: record.status,
      error: record.error ?? null,
      isFollowUp: false,
    },
  ];
  (record.followUps ?? []).forEach((turn, index) => {
    turns.push({
      key: `${record.id}:${index + 1}`,
      question: turn.question,
      answer: turn.answer,
      status: turn.status,
      error: turn.error ?? null,
      isFollowUp: true,
    });
  });
  return turns;
}

export function btwTurnHasAnswer(turn: OmpBtwTurnEntry): boolean {
  return turn.answer.trim().length > 0;
}

/** The record a Cancel should stop: the first one with a turn still running. */
export function btwRunningRecordId(records: ReadonlyArray<OmpBtwRecord>): string | null {
  for (const record of records) {
    if (btwRecordTurns(record).some((turn) => turn.status === "running")) return record.id;
  }
  return null;
}
