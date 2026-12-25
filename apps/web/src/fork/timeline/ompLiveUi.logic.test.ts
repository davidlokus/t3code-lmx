import type {
  OmpBtwRecord,
  OmpGoal,
  OmpSubagentMessageEntry,
} from "@t3tools/contracts/ompLiveControls";
import type { OrchestrationV2PlanStep } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import {
  btwRecordTurns,
  btwRunningRecordId,
  btwTurnHasAnswer,
  DEFAULT_OMP_TODO_PHASE_NAME,
  formatGoalElapsed,
  goalBudgetProgress,
  stepsToOmpTodoPhases,
  subagentProcessEntries,
  subagentRoleTone,
} from "./ompLiveUi.logic";

function step(
  id: string,
  text: string,
  status: OrchestrationV2PlanStep["status"],
): OrchestrationV2PlanStep {
  return { id, text, status };
}

function goal(overrides: Partial<OmpGoal> = {}): OmpGoal {
  return {
    id: "goal-1",
    objective: "Ship the live controls",
    status: "active",
    tokensUsed: 0,
    timeUsedSeconds: 0,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function message(overrides: Partial<OmpSubagentMessageEntry> = {}): OmpSubagentMessageEntry {
  return { role: "assistant", text: "Working on it.", ...overrides };
}

function record(overrides: Partial<OmpBtwRecord> = {}): OmpBtwRecord {
  return {
    id: "btw-1",
    question: "Why is the build slow?",
    answer: "Cold cache.",
    status: "complete",
    createdAt: 0,
    updatedAt: 0,
    leafId: null,
    ...overrides,
  };
}

describe("stepsToOmpTodoPhases", () => {
  it("keeps phase runs grouped, files unprefixed steps under the default phase, and strips prefixes", () => {
    const phases = stepsToOmpTodoPhases(
      [
        step("1", "[Setup] Install dependencies", "completed"),
        step("2", "[Setup] Wire the parser", "running"),
        step("3", "Add tests", "pending"),
      ],
      null,
      "Tasks",
    );

    expect(phases).toEqual([
      {
        name: "Setup",
        tasks: [
          { content: "Install dependencies", status: "completed" },
          { content: "Wire the parser", status: "in_progress" },
        ],
      },
      { name: "Tasks", tasks: [{ content: "Add tests", status: "pending" }] },
    ]);
  });

  it("toggles a completed step back to pending and a pending or running step to completed", () => {
    const steps = [
      step("1", "[Setup] Install dependencies", "completed"),
      step("2", "[Setup] Wire the parser", "running"),
      step("3", "Add tests", "pending"),
    ];

    expect(stepsToOmpTodoPhases(steps, "1", "Tasks")[0]?.tasks[0]).toEqual({
      content: "Install dependencies",
      status: "pending",
    });
    expect(stepsToOmpTodoPhases(steps, "2", "Tasks")[0]?.tasks[1]).toEqual({
      content: "Wire the parser",
      status: "completed",
    });
    expect(stepsToOmpTodoPhases(steps, "3", "Tasks")[1]?.tasks[0]).toEqual({
      content: "Add tests",
      status: "completed",
    });
  });

  it("leaves every other step untouched when one step is toggled", () => {
    const phases = stepsToOmpTodoPhases(
      [step("1", "Audit routes", "completed"), step("2", "Patch UI", "running")],
      "2",
      "Tasks",
    );

    expect(phases).toEqual([
      {
        name: "Tasks",
        tasks: [
          { content: "Audit routes", status: "completed" },
          { content: "Patch UI", status: "completed" },
        ],
      },
    ]);
  });

  it("starts a new phase when the same phase name reappears after a different one", () => {
    const phases = stepsToOmpTodoPhases(
      [
        step("1", "[Setup] Install dependencies", "completed"),
        step("2", "Add tests", "pending"),
        step("3", "[setup] Wire the parser", "pending"),
      ],
      null,
      "Tasks",
    );

    expect(phases.map((phase) => phase.name)).toEqual(["Setup", "Tasks", "setup"]);
    expect(phases.map((phase) => phase.tasks.length)).toEqual([1, 1, 1]);
  });

  it("falls back to the built-in phase name when the caller's name is blank", () => {
    const phases = stepsToOmpTodoPhases([step("1", "Add tests", "pending")], null, "   ");

    expect(phases).toEqual([
      { name: DEFAULT_OMP_TODO_PHASE_NAME, tasks: [{ content: "Add tests", status: "pending" }] },
    ]);
  });

  it("returns no phases for an empty snapshot and ignores an unknown toggle id", () => {
    expect(stepsToOmpTodoPhases([], "1", "Tasks")).toEqual([]);
    expect(stepsToOmpTodoPhases([step("1", "Add tests", "pending")], "missing", "Tasks")).toEqual([
      { name: "Tasks", tasks: [{ content: "Add tests", status: "pending" }] },
    ]);
  });

  it("recognizes the named phase prefix as well as the bracketed one", () => {
    const phases = stepsToOmpTodoPhases(
      [step("1", "Phase 2: Add tests", "running")],
      null,
      "Tasks",
    );

    expect(phases).toEqual([
      { name: "Phase 2", tasks: [{ content: "Add tests", status: "in_progress" }] },
    ]);
  });
});

describe("goalBudgetProgress", () => {
  it("returns null without a budget or with a non-positive one", () => {
    expect(goalBudgetProgress(goal())).toBeNull();
    expect(goalBudgetProgress(goal({ tokenBudget: 0, tokensUsed: 10 }))).toBeNull();
    expect(goalBudgetProgress(goal({ tokenBudget: -5, tokensUsed: 10 }))).toBeNull();
  });

  it("reports the normal tone below the warning threshold", () => {
    expect(goalBudgetProgress(goal({ tokenBudget: 1_000, tokensUsed: 740 }))).toEqual({
      percent: 74,
      tone: "normal",
    });
    expect(goalBudgetProgress(goal({ tokenBudget: 1_000, tokensUsed: 0 }))).toEqual({
      percent: 0,
      tone: "normal",
    });
  });

  it("warns from 75% and turns destructive from 95%", () => {
    expect(goalBudgetProgress(goal({ tokenBudget: 1_000, tokensUsed: 750 }))).toEqual({
      percent: 75,
      tone: "warning",
    });
    expect(goalBudgetProgress(goal({ tokenBudget: 1_000, tokensUsed: 940 }))).toEqual({
      percent: 94,
      tone: "warning",
    });
    // The tone follows the rounded percentage the strip shows, so 94.9% reads as destructive.
    expect(goalBudgetProgress(goal({ tokenBudget: 1_000, tokensUsed: 949 }))).toEqual({
      percent: 95,
      tone: "destructive",
    });
    expect(goalBudgetProgress(goal({ tokenBudget: 1_000, tokensUsed: 950 }))).toEqual({
      percent: 95,
      tone: "destructive",
    });
  });

  it("clamps an over-budget goal to 100% and a negative reading to 0%", () => {
    expect(goalBudgetProgress(goal({ tokenBudget: 100, tokensUsed: 250 }))).toEqual({
      percent: 100,
      tone: "destructive",
    });
    expect(goalBudgetProgress(goal({ tokenBudget: 100, tokensUsed: -20 }))).toEqual({
      percent: 0,
      tone: "normal",
    });
  });

  it("treats a non-finite usage reading as no usage instead of NaN", () => {
    expect(goalBudgetProgress(goal({ tokenBudget: 100, tokensUsed: Number.NaN }))).toEqual({
      percent: 0,
      tone: "normal",
    });
  });
});

describe("formatGoalElapsed", () => {
  it("formats seconds, minutes, and hours compactly with tabular padding", () => {
    expect(formatGoalElapsed(0)).toBe("0s");
    expect(formatGoalElapsed(42)).toBe("42s");
    expect(formatGoalElapsed(59.9)).toBe("59s");
    expect(formatGoalElapsed(60)).toBe("1m 00s");
    expect(formatGoalElapsed(192)).toBe("3m 12s");
    expect(formatGoalElapsed(3_599)).toBe("59m 59s");
    expect(formatGoalElapsed(3_600)).toBe("1h 00m");
    expect(formatGoalElapsed(3_900)).toBe("1h 05m");
    expect(formatGoalElapsed(90_061)).toBe("25h 01m");
  });

  it("never renders a negative or non-finite duration", () => {
    expect(formatGoalElapsed(-30)).toBe("0s");
    expect(formatGoalElapsed(Number.NaN)).toBe("0s");
    expect(formatGoalElapsed(Number.POSITIVE_INFINITY)).toBe("0s");
  });
});

describe("subagentProcessEntries", () => {
  it("keeps prose, thinking-only, and tool turns while dropping empty ones", () => {
    const entries = subagentProcessEntries([
      message({ role: "user", text: "  Trace the runtime.  " }),
      message({ role: "assistant", text: "   ", thinking: "  Considering the adapters  " }),
      message({ role: "toolResult", text: "", toolName: "read" }),
      message({ role: "system", text: "   ", thinking: "   " }),
    ]);

    expect(entries).toEqual([
      {
        key: "0",
        role: "user",
        tone: "info",
        text: "Trace the runtime.",
        thinking: null,
        toolName: null,
        isError: false,
        timestamp: null,
      },
      {
        key: "1",
        role: "assistant",
        tone: "secondary",
        text: "",
        thinking: "Considering the adapters",
        toolName: null,
        isError: false,
        timestamp: null,
      },
    ]);
  });

  it("carries the tool name, error flag, and finite timestamp through", () => {
    const entries = subagentProcessEntries([
      message({
        role: "toolResult",
        text: "ENOENT",
        toolName: "  read  ",
        isError: true,
        timestamp: 1_700_000_000_000,
      }),
      message({ text: "Later", timestamp: Number.NaN }),
    ]);

    expect(entries[0]).toMatchObject({
      role: "toolResult",
      tone: "success",
      toolName: "read",
      isError: true,
      timestamp: 1_700_000_000_000,
    });
    expect(entries[1]?.timestamp).toBeNull();
  });

  it("keys entries by their position in the source so a refresh keeps identity stable", () => {
    const entries = subagentProcessEntries([
      message({ text: "   " }),
      message({ text: "First" }),
      message({ text: "Second" }),
    ]);

    expect(entries.map((entry) => entry.key)).toEqual(["1", "2"]);
  });

  it("gives every role a distinct tone", () => {
    expect(subagentRoleTone("user")).toBe("info");
    expect(subagentRoleTone("assistant")).toBe("secondary");
    expect(subagentRoleTone("toolResult")).toBe("success");
    expect(subagentRoleTone("system")).toBe("warning");
  });

  it("returns nothing for an empty transcript", () => {
    expect(subagentProcessEntries([])).toEqual([]);
  });
});

describe("btw helpers", () => {
  it("reads a record's own fields as its first turn and appends follow-ups in order", () => {
    const turns = btwRecordTurns(
      record({
        followUps: [
          {
            question: "And the tests?",
            answer: "Also cold.",
            status: "complete",
            createdAt: 1,
            updatedAt: 2,
          },
          {
            question: "Why?",
            answer: "",
            status: "running",
            createdAt: 3,
            updatedAt: 4,
            error: "boom",
          },
        ],
      }),
    );

    expect(turns).toEqual([
      {
        key: "btw-1:0",
        question: "Why is the build slow?",
        answer: "Cold cache.",
        status: "complete",
        error: null,
        isFollowUp: false,
      },
      {
        key: "btw-1:1",
        question: "And the tests?",
        answer: "Also cold.",
        status: "complete",
        error: null,
        isFollowUp: true,
      },
      {
        key: "btw-1:2",
        question: "Why?",
        answer: "",
        status: "running",
        error: "boom",
        isFollowUp: true,
      },
    ]);
  });

  it("treats a record without follow-ups as a single turn", () => {
    expect(btwRecordTurns(record()).map((turn) => turn.key)).toEqual(["btw-1:0"]);
  });

  it("only counts a turn as answerable once it has prose", () => {
    const [answered, blank] = btwRecordTurns(
      record({
        followUps: [
          { question: "Why?", answer: "  ", status: "running", createdAt: 0, updatedAt: 0 },
        ],
      }),
    );
    expect(btwTurnHasAnswer(answered!)).toBe(true);
    expect(btwTurnHasAnswer(blank!)).toBe(false);
  });

  it("finds the record that still has a running turn, including a follow-up", () => {
    expect(btwRunningRecordId([record(), record({ id: "btw-2", status: "running" })])).toBe(
      "btw-2",
    );
    expect(
      btwRunningRecordId([
        record({ id: "btw-1" }),
        record({
          id: "btw-2",
          followUps: [
            { question: "Why?", answer: "", status: "running", createdAt: 0, updatedAt: 0 },
          ],
        }),
      ]),
    ).toBe("btw-2");
    expect(btwRunningRecordId([record(), record({ id: "btw-2", status: "cancelled" })])).toBeNull();
    expect(btwRunningRecordId([])).toBeNull();
  });
});
