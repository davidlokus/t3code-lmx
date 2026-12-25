import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { ComposerCommandMenu, type ComposerCommandItem } from "./ComposerCommandMenu";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { matchComposerModelItems } from "./composerModelMentions";

const LONG = "A description long enough to be cut off in a narrow menu row";
const items: ComposerCommandItem[] = Array.from({ length: 30 }, (_, index) => ({
  id: `command:${index}`,
  type: "slash-command",
  command: "model",
  label: `/command-${index}`,
  description: `${LONG} ${index}`,
}));

function Menu(props: {
  activeItemId: string | null;
  loading?: boolean;
  focusedComposer?: boolean;
}) {
  const composerFormRef = useRef<HTMLFormElement>(null);
  return (
    <div className="w-80">
      {props.focusedComposer ? (
        // fork: mirror ChatComposer owning aria-controls focus so description tooltips stay open on mount
        <input aria-label="Composer" aria-controls="suggestions" autoFocus />
      ) : null}
      <ComposerCommandMenu
        listId="suggestions"
        composerFormRef={composerFormRef}
        items={props.loading ? [] : items}
        resolvedTheme="light"
        isLoading={props.loading ?? false}
        triggerKind="slash-command"
        activeItemId={props.activeItemId}
        onHighlightedItemChange={() => {}}
        onSelect={() => {}}
        onDismiss={() => {}}
      />
    </div>
  );
}

const tooltipText = () =>
  document.querySelector('[data-slot="tooltip-popup"]:not([data-ending-style])')?.textContent ??
  null;
const viewport = () => document.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;

it("closes the highlighted row's description tooltip when the menu scrolls", async () => {
  await using _screen = await render(<Menu activeItemId="command:0" focusedComposer />);
  await vi.waitFor(() => expect(tooltipText()).toBe(`${LONG} 0`));

  viewport().scrollTop = 40;
  await vi.waitFor(() => expect(tooltipText()).toBeNull());
});

it("keeps the tooltip open when highlighting scrolls a row into view", async () => {
  await using screen = await render(<Menu activeItemId="command:0" focusedComposer />);
  await vi.waitFor(() => expect(tooltipText()).toBe(`${LONG} 0`));

  const onScroll = vi.fn();
  viewport().addEventListener("scroll", onScroll);
  await screen.rerender(<Menu activeItemId="command:25" focusedComposer />);
  await vi.waitFor(() => expect(onScroll).toHaveBeenCalled());
  expect(tooltipText()).toBe(`${LONG} 25`);
});

it("closes the highlighted row's description tooltip when a modal dialog opens over the menu", async () => {
  await using screen = await render(<Menu activeItemId="command:0" focusedComposer />);
  await vi.waitFor(() => expect(tooltipText()).toBe(`${LONG} 0`));

  await screen.rerender(
    <>
      <Menu activeItemId="command:0" focusedComposer />
      <Dialog open>
        <DialogPopup>
          <DialogTitle>Usage</DialogTitle>
        </DialogPopup>
      </Dialog>
    </>,
  );
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
  await vi.waitFor(() => expect(tooltipText()).toBeNull());
});

it("wraps OMP model sources so matching names remain distinguishable in a narrow menu", async () => {
  const instanceId = ProviderInstanceId.make("omp");
  const models = ["revision-a", "revision-b"].map((revision) => ({
    slug: `magpie/region-east/subscription-routing/shared-model-${revision}`,
    name: "Shared model",
    subProvider: "magpie",
    isCustom: false,
    capabilities: {},
  }));
  const instanceEntries = deriveProviderInstanceEntries([
    {
      instanceId,
      driver: ProviderDriverKind.make("omp"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models,
      slashCommands: [],
      skills: [],
    },
  ]);
  const suggestions = matchComposerModelItems({
    instanceEntries,
    modelOptionsByInstance: new Map([[instanceId, models]]),
    query: "Shared model",
  });
  const onSelect = vi.fn();
  await using screen = await render(
    <div className="w-64">
      <ComposerCommandMenu
        listId="model-suggestions"
        composerFormRef={{ current: null }}
        items={suggestions}
        resolvedTheme="light"
        isLoading={false}
        triggerKind="path"
        activeItemId={suggestions[0]!.id}
        onHighlightedItemChange={() => {}}
        onSelect={onSelect}
        onDismiss={() => {}}
      />
    </div>,
  );
  for (const model of models) {
    const source = screen.getByText(model.slug, { exact: true });
    await expect.element(source).toBeVisible();
    await vi.waitFor(() => {
      const element = source.element();
      expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
      expect(element.scrollHeight).toBeLessThanOrEqual(element.clientHeight);
      expect(getComputedStyle(element).whiteSpace).not.toBe("nowrap");
    });
  }
  await screen.getByText(models[1]!.slug, { exact: true }).click();
  expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ model: models[1]!.slug }));
});

it("closes the highlighted row's description tooltip when focus leaves the composer and reopens on return", async () => {
  await using screen = await render(
    <>
      <div>Outside</div>
      <input aria-label="Composer" aria-controls="suggestions" />
      <button type="button">Stash</button>
      <Menu activeItemId="command:0" />
    </>,
  );
  const composer = screen.getByRole("textbox", { name: "Composer" });
  await userEvent.click(composer);
  await vi.waitFor(() => expect(tooltipText()).toBe(`${LONG} 0`));

  await userEvent.click(screen.getByRole("button", { name: "Stash" }));
  await vi.waitFor(() => expect(tooltipText()).toBeNull());

  await userEvent.click(composer);
  await vi.waitFor(() => expect(tooltipText()).toBe(`${LONG} 0`));

  await userEvent.click(screen.getByText("Outside"));
  await vi.waitFor(() => expect(tooltipText()).toBeNull());
});

it("keeps descriptions closed when slash search results arrive after focus leaves", async () => {
  const tree = (loading: boolean) => (
    <>
      <input aria-label="Composer" aria-controls={loading ? undefined : "suggestions"} />
      <button type="button">Outside the composer</button>
      <Menu activeItemId={loading ? null : "command:0"} loading={loading} />
    </>
  );
  await using screen = await render(tree(true));
  const outside = screen.getByRole("button", { name: "Outside the composer" });
  await userEvent.click(screen.getByRole("textbox", { name: "Composer" }));
  await expect.element(screen.getByText("Searching workspace skills...")).toBeVisible();
  await userEvent.tab();
  await expect.element(outside).toHaveFocus();

  await screen.rerender(tree(false));
  await expect.element(screen.getByText("/command-0", { exact: true })).toBeVisible();
  await expect.element(outside).toHaveFocus();
  expect(tooltipText()).toBeNull();
});

const UNAVAILABLE = "Pull requests are not available for this project.";

function Composer() {
  const composerFormRef = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState(true);
  return (
    <div>
      <button type="button">Conversation</button>
      <form ref={composerFormRef}>
        <textarea aria-label="Message" defaultValue="#" />
      </form>
      {open && (
        <ComposerCommandMenu
          listId="composer-suggestions"
          composerFormRef={composerFormRef}
          items={[]}
          resolvedTheme="light"
          isLoading={false}
          triggerKind="pull-request"
          emptyStateText={UNAVAILABLE}
          activeItemId={null}
          onHighlightedItemChange={() => {}}
          onSelect={() => {}}
          onDismiss={() => setOpen(false)}
        />
      )}
    </div>
  );
}

it("closes on a click outside the drawer and the composer, and stays open on clicks inside them", async () => {
  await using _ = await render(<Composer />);
  const notice = page.getByText(UNAVAILABLE);

  await notice.click();
  await page.getByRole("textbox", { name: "Message" }).click();
  await expect.element(notice).toBeVisible();

  await page.getByRole("button", { name: "Conversation" }).click();
  await expect.element(notice).not.toBeInTheDocument();
});
