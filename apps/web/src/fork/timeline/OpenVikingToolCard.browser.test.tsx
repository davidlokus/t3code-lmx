import { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { detectOpenVikingCall, type OpenVikingCall } from "./openvikingPayloads";
import { OpenVikingRowDetail, OpenVikingToolCard } from "./OpenVikingToolCard";

const base = {
  id: TurnItemId.make("item"),
  threadId: ThreadId.make("thread"),
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed" as const,
  title: null,
  startedAt: null,
  completedAt: null,
  updatedAt: DateTime.makeUnsafe("2026-12-06T00:00:00Z"),
};

function ompCall(
  toolName: string,
  ops: ReadonlyArray<Record<string, unknown>>,
  extra: Partial<Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>> = {},
): OpenVikingCall {
  const call = detectOpenVikingCall({
    ...base,
    type: "dynamic_tool",
    toolName,
    input: { command: `${toolName} …`, ops, i: "Recall HUD preferences" },
    ...extra,
  });
  if (call === null) throw new Error("not an OpenViking call");
  return call;
}

const RAW_VIEW = <div data-testid="raw-view">raw tool card</div>;
const URI_A = "viking://user/u/memories/preferences/u/omp-hud layout grouping.md";
const URI_B = "viking://user/u/memories/experiences/release checklist.md";
const URI_GUARD =
  "[OpenViking memory plugin] URI guard: this shell command contains the viking:// URI viking://~/memories/experiences.\nIf the URI is intentional data, ignore this notice.";

it("renders read documents as collapsible Markdown with short URI pills", async () => {
  const call = ompCall("openviking_read", [
    { tool: "openviking_read", mode: "execute", exitCode: 0, args: { uris: [URI_A, URI_B] } },
  ]);
  const output = `=== ${URI_A} ===\n## Grouping\n- Keep **semantic** rows.\n\n=== ${URI_B} ===\n- Run the gates.`;
  await using screen = await render(
    <OpenVikingToolCard
      call={call}
      output={output}
      outputPending={false}
      cwd={undefined}
      rawView={RAW_VIEW}
    />,
  );

  await expect.element(screen.getByText("Memories")).toBeVisible();
  await expect.element(screen.getByText("Recall HUD preferences")).toBeVisible();
  // The first document opens with rendered Markdown; the second waits behind its toggle.
  await expect.element(screen.getByRole("heading", { name: "Grouping" })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Run the gates.");
  await userEvent.click(page.getByRole("button", { name: "Expand release checklist" }));
  await expect.element(screen.getByText("Run the gates.")).toBeVisible();
  expect(screen.container.textContent).not.toContain("=== viking://");
});

it("lists find hits with scores, tags, a hit count and a clamped snippet", async () => {
  const call = ompCall("openviking_find", [
    {
      tool: "openviking_find",
      mode: "execute",
      exitCode: 0,
      args: { query: "hud grouping", target_uri: "viking://~/memories/experiences", limit: 3 },
    },
  ]);
  const longSnippet = "Long snippet line. ".repeat(20).trim();
  const output = [
    "Found 2 item(s):",
    "",
    `- [memory 93%] ${URI_A} tags=["memory_type=preferences"]`,
    `    ${longSnippet}`,
    `- [memory 71%] ${URI_B} tags=[]`,
    "    as of {{ov_privacy:u:viking://~/privacy/session/p#/values/x}}",
  ].join("\n");
  await using screen = await render(
    <OpenVikingToolCard
      call={call}
      output={output}
      outputPending={false}
      cwd={undefined}
      rawView={RAW_VIEW}
    />,
  );

  await expect.element(screen.getByText("Query")).toBeVisible();
  await expect.element(screen.getByText("hud grouping")).toBeVisible();
  await expect.element(screen.getByText("2 hits")).toBeVisible();
  await expect.element(screen.getByText("93%")).toBeVisible();
  await expect.element(screen.getByText("memory_type=preferences")).toBeVisible();
  await expect.element(screen.getByText("omp-hud layout grouping")).toBeVisible();
  await expect.element(screen.getByText("Redacted")).toBeVisible();
  expect(screen.container.textContent).not.toContain("{{ov_privacy");
  await userEvent.click(page.getByRole("button", { name: "Show more" }));
  await expect.element(page.getByRole("button", { name: "Show less" })).toBeVisible();
});

it("folds the rule-search protocol and shows a quiet empty state", async () => {
  const call = ompCall("openviking_rule_search", [
    {
      tool: "openviking_rule_search",
      mode: "execute",
      exitCode: 0,
      args: { task_context: "Read-only analysis of the HUD repo." },
    },
  ]);
  const output = [
    "# Applicable OpenViking Rules",
    "",
    "These Rules are behavioral constraints.",
    "",
    "Application protocol:",
    "1. Evaluate every Rule independently against concrete facts from the current task.",
    "",
    "Matched 0 active Rule(s).",
    "",
    "No active compiled Rule met the current retrieval thresholds.",
  ].join("\n");
  await using screen = await render(
    <OpenVikingToolCard
      call={call}
      output={output}
      outputPending={false}
      cwd={undefined}
      rawView={RAW_VIEW}
    />,
  );

  await expect.element(screen.getByText("Read-only analysis of the HUD repo.")).toBeVisible();
  await expect.element(screen.getByText("No matching rules.")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Evaluate every Rule independently");
  await userEvent.click(page.getByRole("button", { name: "Application protocol" }));
  await expect.element(screen.getByText(/Evaluate every Rule independently/)).toBeVisible();
});

it("shows remembered text as prose with a quiet receipt and collapses the URI guard", async () => {
  const call = ompCall("openviking_remember", [
    {
      tool: "openviking_remember",
      mode: "execute",
      exitCode: 0,
      args: { messages: [{ role: "assistant", content: "pi-hud installs through pi install." }] },
    },
  ]);
  const output = `Submitted 1 message(s) for memory extraction (session mcp-store-1, task_id=5fbc18a7). Extraction runs in the background.\n${URI_GUARD}`;
  await using screen = await render(
    <OpenVikingToolCard
      call={call}
      output={output}
      outputPending={false}
      cwd={undefined}
      rawView={RAW_VIEW}
    />,
  );

  await expect.element(screen.getByText("pi-hud installs through pi install.")).toBeVisible();
  await expect
    .element(screen.getByText("Submitted for background extraction · 5fbc18a7"))
    .toBeVisible();
  expect(screen.container.textContent).not.toContain('"messages"');
  expect(screen.container.textContent).not.toContain("URI guard: this shell command");
  await userEvent.click(page.getByRole("button", { name: "Plugin notice (URI guard)" }));
  await expect.element(screen.getByText(/URI guard: this shell command/)).toBeVisible();
});

it("switches to the raw tool card and back", async () => {
  const call = ompCall("openviking_find", [
    { tool: "openviking_find", mode: "execute", exitCode: 0, args: { query: "q" } },
  ]);
  await using screen = await render(
    <OpenVikingToolCard
      call={call}
      output="No matching context found."
      outputPending={false}
      cwd={undefined}
      rawView={RAW_VIEW}
    />,
  );

  await expect.element(screen.getByText("No matching memories.")).toBeVisible();
  const raw = page.getByRole("button", { name: "Raw" });
  await userEvent.click(raw);
  await expect.element(screen.getByTestId("raw-view")).toBeVisible();
  expect(raw.element().getAttribute("aria-pressed")).toBe("true");
  await userEvent.click(raw);
  await expect.element(screen.getByText("No matching memories.")).toBeVisible();
});

it("renders a historical bridge command from its output", async () => {
  const call = detectOpenVikingCall({
    ...base,
    type: "command_execution",
    input: `openviking_read --uris '${URI_A}'`,
    exitCode: 0,
  });
  expect(call?.source).toBe("shell");
  await using screen = await render(
    <OpenVikingToolCard
      call={call!}
      output={`=== ${URI_A} ===\n- Keep semantic grouping.`}
      outputPending={false}
      cwd={undefined}
      rawView={RAW_VIEW}
    />,
  );

  await expect.element(screen.getByText("Keep semantic grouping.")).toBeVisible();
  expect(screen.container.querySelector("[data-openviking-card='read']")).not.toBeNull();
});

it("fails open to the raw card on a failed call and on unrecognised output", async () => {
  const failed = detectOpenVikingCall({
    ...base,
    status: "failed",
    type: "command_execution",
    input: "openviking_find q",
    exitCode: 1,
  });
  await using screen = await render(
    <OpenVikingToolCard
      call={failed!}
      output="ImportError: socksio missing"
      outputPending={false}
      cwd={undefined}
      rawView={<pre data-testid="raw-view">ImportError: socksio missing</pre>}
    />,
  );
  await expect.element(screen.getByTestId("raw-view")).toBeVisible();
  await expect.element(screen.getByText("exit 1")).toBeVisible();

  const odd = ompCall("openviking_grep", [
    { tool: "openviking_grep", mode: "execute", exitCode: 0, args: { uri: "viking://x" } },
  ]);
  await using second = await render(
    <OpenVikingToolCard
      call={odd}
      output="unexpected format"
      outputPending={false}
      cwd={undefined}
      rawView={RAW_VIEW}
    />,
  );
  await expect.element(second.getByTestId("raw-view")).toBeVisible();
});

it("shows short memory pills in the collapsed row when the agent gave no intent", async () => {
  const call = detectOpenVikingCall({
    ...base,
    type: "dynamic_tool",
    toolName: "mcp__openviking__read",
    input: { uris: [URI_A, URI_B, "viking://user/u/memories/c.md"] },
  });
  await using screen = await render(<OpenVikingRowDetail call={call!} />);

  await expect.element(screen.getByText("omp-hud layout grouping")).toBeVisible();
  await expect.element(screen.getByText("+1")).toBeVisible();
  expect(screen.container.querySelector("[title]")).toBeNull();
});

it("counts read URIs per operation inside a multi-op batch", async () => {
  const call = ompCall("openviking_batch", [
    { tool: "openviking_find", mode: "execute", exitCode: 0, args: { query: "HUD" } },
    { tool: "openviking_read", mode: "execute", exitCode: 0, args: { uris: [URI_A] } },
    {
      tool: "openviking_read",
      mode: "execute",
      exitCode: 0,
      args: { uris: [URI_A, URI_B, "viking://user/u/memories/c.md"] },
    },
  ]);
  await using screen = await render(
    <OpenVikingToolCard
      call={call}
      output={`=== ${URI_A} ===\nDoc A`}
      outputPending={false}
      cwd={undefined}
      rawView={RAW_VIEW}
    />,
  );

  await expect.element(screen.getByText("1 memory")).toBeVisible();
  await expect.element(screen.getByText("3 memories")).toBeVisible();
});
