import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ProposedPlanCard } from "./ProposedPlanCard";

const writeFile = vi.hoisted(() =>
  vi.fn<(request: unknown) => Promise<{ _tag: "Success"; value: { relativePath: string } }>>(),
);

vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: (() => true) as never,
  useEnvironmentScope: (() => true) as never,
}));
vi.mock(import("~/state/use-atom-command"), () => ({
  useAtomCommand: (() => writeFile) as never,
}));

it("saves the plan once when Enter is pressed in the workspace path field", async () => {
  const pending = Promise.withResolvers<{
    _tag: "Success";
    value: { relativePath: string };
  }>();
  writeFile.mockReturnValue(pending.promise);
  const environmentId = EnvironmentId.make("environment-local");

  await using screen = await render(
    <ProposedPlanCard
      planMarkdown={"# Migration Plan\n\n- Step 1\n"}
      environmentId={environmentId}
      cwd="/workspace"
      workspaceRoot="/workspace"
    />,
  );

  await screen.getByRole("button", { name: "Plan actions" }).click();
  await page.getByRole("menuitem", { name: "Save to workspace" }).click();
  await page.getByRole("textbox", { name: "Workspace path" }).fill("plans/migration.md");
  await userEvent.keyboard("{Enter}");
  await userEvent.keyboard("{Enter}");

  expect(writeFile).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: {
      cwd: "/workspace",
      relativePath: "plans/migration.md",
      contents: "# Migration Plan\n\n- Step 1\n",
    },
  });
  pending.resolve({ _tag: "Success", value: { relativePath: "plans/migration.md" } });
  await expect
    .element(page.getByRole("dialog", { name: "Save plan to workspace" }))
    .not.toBeInTheDocument();
});

it("shows the plan status, derived section and item stats, and the linked todo progress", async () => {
  const environmentId = EnvironmentId.make("environment-local");
  const planMarkdown = [
    "# Migration plan",
    "",
    "## Goals",
    "- keep the API",
    "- ship the migration",
    "### Risks",
    "- rollback window",
    "## Rollout",
    "1. stage the cutover",
  ].join("\n");

  await using screen = await render(
    <ProposedPlanCard
      planMarkdown={planMarkdown}
      environmentId={environmentId}
      cwd="/workspace"
      workspaceRoot="/workspace"
      status="active"
      linkedTodoProgress={{ done: 2, total: 5 }}
    />,
  );

  await expect.element(screen.getByText("Active")).toBeVisible();
  await expect.element(screen.getByText("3 sections")).toBeVisible();
  await expect.element(screen.getByText("4 items")).toBeVisible();
  await expect.element(screen.getByText("2/5 tasks")).toBeVisible();
});

it("offers an outline for a long plan and expands a collapsed body from an outline entry", async () => {
  const environmentId = EnvironmentId.make("environment-local");
  const body = Array.from({ length: 30 }, (_, index) => `Step ${index + 1}: do the thing.`).join(
    "\n",
  );
  const planMarkdown = [
    "# Migration plan",
    "",
    "## Goals",
    body,
    "### Risks",
    body,
    "## Rollout",
    body,
  ].join("\n");

  await using screen = await render(
    <ProposedPlanCard
      planMarkdown={planMarkdown}
      environmentId={environmentId}
      cwd="/workspace"
      workspaceRoot="/workspace"
      status="draft"
    />,
  );

  await expect.element(screen.getByText("Draft")).toBeVisible();
  expect(screen.container.querySelector("[data-thread-find-fold]")).not.toBeNull();

  const outline = screen.getByRole("button", { name: "Outline" });
  await expect.element(outline).toHaveAttribute("aria-expanded", "false");
  await outline.click();
  await expect.element(outline).toHaveAttribute("aria-expanded", "true");

  await screen.getByRole("button", { name: "Rollout" }).click();
  await expect.element(screen.getByRole("button", { name: "Collapse plan" })).toBeVisible();
  expect(screen.container.querySelector("[data-thread-find-fold]")).toBeNull();
});
