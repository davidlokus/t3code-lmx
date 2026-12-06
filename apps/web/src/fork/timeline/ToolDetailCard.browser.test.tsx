import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { ToolDetailCard, ToolDetailSection, ToolKeyValueArgs } from "./ToolDetailCard";

it("renders a command and output as labelled sections of one card", async () => {
  await using screen = await render(
    <ToolDetailCard>
      <ToolDetailSection label="Command" copyText="ls -la" copyLabel="Copy command" scroll="input">
        <span>ls -la</span>
      </ToolDetailSection>
      <ToolDetailSection label="Output" copyText="total 0" copyLabel="Copy output">
        <pre>total 0</pre>
      </ToolDetailSection>
    </ToolDetailCard>,
  );

  const card = screen.container.querySelector("[data-tool-detail-card]");
  expect(card).not.toBeNull();
  expect(card?.hasAttribute("data-failed")).toBe(false);
  expect(card?.querySelectorAll("[data-tool-detail-section]")).toHaveLength(2);
  await expect.element(screen.getByText("Command")).toBeVisible();
  await expect.element(screen.getByText("Output")).toBeVisible();
  await expect.element(screen.getByText("total 0")).toBeVisible();
  // Input sections cap their height; output sections scroll at a taller cap.
  const bodies = card?.querySelectorAll("[data-tool-detail-section] > div:last-child");
  expect(bodies?.[0]?.className).toContain("max-h-36");
  expect(bodies?.[1]?.className).toContain("max-h-72");
});

it("marks a failed call with a quiet border, an exit badge and a tinted output", async () => {
  await using screen = await render(
    <ToolDetailCard failed>
      <ToolDetailSection label="Output" meta={<span>exit 2</span>} failed scroll="none">
        <pre>boom</pre>
      </ToolDetailSection>
    </ToolDetailCard>,
  );

  const card = screen.container.querySelector("[data-tool-detail-card]");
  expect(card?.hasAttribute("data-failed")).toBe(true);
  expect(card?.className).toContain("border-destructive/40");
  await expect.element(screen.getByText("exit 2")).toBeVisible();
  const body = screen.getByText("boom").element().parentElement;
  expect(body?.className).toContain("bg-destructive/5");
  // A child that owns its scroller gets no second one.
  expect(body?.className).not.toContain("overflow-auto");
});

it("aligns arguments in a key/value grid", async () => {
  await using screen = await render(
    <ToolKeyValueArgs
      rows={[
        { key: "path", value: "src/main.ts" },
        { key: "limit", value: "40" },
      ]}
    />,
  );

  const terms = [...screen.container.querySelectorAll("dt")].map((node) => node.textContent);
  const values = [...screen.container.querySelectorAll("dd")].map((node) => node.textContent);
  expect(terms).toEqual(["path", "limit"]);
  expect(values).toEqual(["src/main.ts", "40"]);
});

it("copies a section's text and confirms with a check", async () => {
  using clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await using screen = await render(
    <ToolDetailCard>
      <ToolDetailSection label="Output" copyText="hello world" copyLabel="Copy output">
        <pre>hello world</pre>
      </ToolDetailSection>
    </ToolDetailCard>,
  );

  const copy = page.getByRole("button", { name: "Copy output" });
  await userEvent.click(copy);
  await vi.waitFor(() => expect(clipboard).toHaveBeenCalledWith("hello world"));
  await vi.waitFor(() => expect(copy.element().hasAttribute("data-copied")).toBe(true));
  expect(screen.container.textContent).toContain("hello world");
});
