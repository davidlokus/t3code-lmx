import type { OrchestrationV2PlanStep } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { TodoStepList, TodoTimelineCard } from "./TodoTimelineCard";

const CREATED_AT = "2026-03-17T19:12:28.000Z";

function step(
  id: string,
  text: string,
  status: OrchestrationV2PlanStep["status"],
  durationMs?: number,
): OrchestrationV2PlanStep {
  return { id, text, status, ...(durationMs === undefined ? {} : { durationMs }) };
}

it("renders the newest snapshot expanded with a progress bar and grouped phase eyebrows", async () => {
  const steps = [
    step("1", "[Setup] Install dependencies", "completed"),
    step("2", "[Setup] Wire the parser", "running"),
    step("3", "Phase 2: Add tests", "pending"),
  ];
  await using screen = await render(
    <TodoTimelineCard
      steps={steps}
      explanation="Working through the migration."
      createdAt={CREATED_AT}
      timestampFormat="24-hour"
      defaultExpanded
    />,
  );

  await expect.element(screen.getByText("Tasks")).toBeVisible();
  await expect.element(screen.getByText("Working through the migration.")).toBeVisible();
  // One eyebrow per phase run, and the prefix never repeats inside a step label.
  await expect.element(screen.getByText("Setup")).toBeVisible();
  await expect.element(screen.getByText("Phase 2")).toBeVisible();
  await expect.element(screen.getByText("Install dependencies")).toBeVisible();
  await expect.element(screen.getByText("Wire the parser")).toBeVisible();
  await expect.element(screen.getByText("Add tests")).toBeVisible();
  await expect.element(screen.getByText("[Setup] Install dependencies")).not.toBeInTheDocument();

  const progress = screen.getByRole("progressbar", { name: "Task progress" });
  await expect.element(progress).toHaveAttribute("aria-valuenow", "1");
  await expect.element(progress).toHaveAttribute("aria-valuemax", "3");
});

it("collapses an older snapshot into a compact bar that expands and collapses on demand", async () => {
  await using screen = await render(
    <TodoTimelineCard
      steps={[
        step("1", "Install dependencies", "completed"),
        step("2", "Wire the parser", "running"),
      ]}
      createdAt={CREATED_AT}
      timestampFormat="24-hour"
      defaultExpanded={false}
    />,
  );

  const bar = screen.getByRole("button");
  await expect.element(bar).toHaveAttribute("aria-expanded", "false");
  await expect.element(bar.getByText("Wire the parser")).toBeVisible();
  await expect.element(screen.getByText("Tasks")).not.toBeInTheDocument();

  await bar.click();
  await expect.element(screen.getByText("Tasks")).toBeVisible();
  await expect.element(screen.getByText("Install dependencies")).toBeVisible();
  await expect.element(screen.getByRole("progressbar", { name: "Task progress" })).toBeVisible();

  await screen.getByRole("button", { name: "Collapse tasks" }).click();
  await expect.element(screen.getByText("Tasks")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button")).toHaveAttribute("aria-expanded", "false");
});

it("counts a fully complete list and never divides by an empty step list", async () => {
  await using screen = await render(
    <TodoTimelineCard
      steps={[
        step("1", "Install dependencies", "completed"),
        step("2", "Wire the parser", "completed"),
      ]}
      createdAt={CREATED_AT}
      timestampFormat="24-hour"
      defaultExpanded
    />,
  );

  await expect.element(screen.getByText("2/2")).toBeVisible();
  await expect
    .element(screen.getByRole("progressbar", { name: "Task progress" }))
    .toHaveAttribute("aria-valuenow", "2");
});

it("says so when a snapshot carries no steps", async () => {
  await using screen = await render(<TodoStepList steps={[]} />);
  await expect.element(screen.getByText("No steps yet.")).toBeVisible();
});

it("announces every step status and shows a slow step duration", async () => {
  await using screen = await render(
    <TodoStepList
      steps={[
        step("1", "Install dependencies", "completed", 12_400),
        step("2", "Wire the parser", "running"),
        step("3", "Add tests", "pending"),
      ]}
    />,
  );

  await expect.element(screen.getByText("Completed")).toBeInTheDocument();
  await expect.element(screen.getByText("Running")).toBeInTheDocument();
  await expect.element(screen.getByText("Pending")).toBeInTheDocument();
  await expect.element(screen.getByText("12.4s")).toBeVisible();
});

it("auto-collapses a previously latest snapshot when a newer todo snapshot arrives", async () => {
  const steps = [step("1", "Audit routes", "completed"), step("2", "Patch UI", "running")];
  await using screen = await render(
    <TodoTimelineCard
      steps={steps}
      createdAt={CREATED_AT}
      timestampFormat="24-hour"
      defaultExpanded
    />,
  );

  await expect.element(screen.getByText("Tasks")).toBeVisible();

  await screen.rerender(
    <TodoTimelineCard
      steps={steps}
      createdAt={CREATED_AT}
      timestampFormat="24-hour"
      defaultExpanded={false}
    />,
  );

  await expect.element(screen.getByText("Tasks")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button")).toHaveAttribute("aria-expanded", "false");
});
