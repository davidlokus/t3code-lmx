import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderSubProvider } from "@t3tools/contracts/server";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../../test/render";
import { ComposerEffortColumn } from "~/components/chat/ComposerModelEffort";
import { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
import type { ModelEsque } from "~/components/chat/providerIconUtils";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { deriveProviderInstanceEntries } from "~/providerInstances";

type ModelSpec = {
  slug: string;
  name: string;
  subProvider?: string;
  isCustom?: boolean;
  isLegacy?: boolean;
};

const snapshot = (
  instanceId: string,
  driver: string,
  displayName: string,
  models: ReadonlyArray<ModelSpec>,
  subProviders?: ReadonlyArray<ServerProviderSubProvider>,
): ServerProvider => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driver: ProviderDriverKind.make(driver),
  displayName,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: models.map((model) => ({
    slug: model.slug,
    name: model.name,
    isCustom: model.isCustom ?? false,
    capabilities: {},
    ...(model.subProvider ? { subProvider: model.subProvider } : {}),
    ...(model.isLegacy ? { isLegacy: true } : {}),
  })),
  ...(subProviders ? { subProviders } : {}),
  slashCommands: [],
  skills: [],
});

const catalog = (providers: ReadonlyArray<ServerProvider>) => {
  const entries = deriveProviderInstanceEntries(providers);
  return {
    entries,
    options: new Map(entries.map((entry) => [entry.instanceId, entry.models])),
  };
};

const OMP = ProviderInstanceId.make("omp");
const ompModels: ReadonlyArray<ModelSpec> = [
  { slug: "devin/a", name: "Alpha", subProvider: "devin" },
  { slug: "devin/b", name: "Beta" },
  { slug: "cursor/c", name: "Gamma", subProvider: "cursor" },
  { slug: "magpie/m", name: "Kestrel One", subProvider: "magpie" },
];

const searchBox = () => page.getByPlaceholder("Search models...");
const scopeControl = () => page.getByRole("group", { name: "Search scope" });
const rail = (name: string | RegExp) =>
  page
    .getByRole("toolbar", { name: "Providers" })
    .getByRole("button", typeof name === "string" ? { name, exact: true } : { name });
const optionTexts = () =>
  page
    .getByRole("option")
    .elements()
    .map((row) => row.textContent ?? "");
// The model list stays mounted (inert) under the source list, so source rows are found inside it.
const sourceList = () => page.getByRole("listbox", { name: "Model source" });
const sourceOption = (name: RegExp) => sourceList().getByRole("option", { name });
const textOf = async (locator: ReturnType<typeof page.getByRole>, text: string) =>
  vi.waitFor(() => expect(locator.element().textContent).toContain(text));

it("searches the browsed Agent until All Agents is chosen, and keeps the rail", async () => {
  const { entries, options } = catalog([
    snapshot("claude", "claude", "Claude", [{ slug: "claude-opus", name: "Claude Opus" }]),
    snapshot("codex", "codex", "Codex", [{ slug: "gpt-5.4", name: "GPT-5.4" }]),
  ]);
  const onSelect = vi.fn();
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={entries[0]!.instanceId}
      model="claude-opus"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={onSelect}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  await searchBox().fill("GPT-5.4");
  await expect.element(page.getByRole("option", { name: /GPT-5\.4/ })).not.toBeInTheDocument();
  await expect.element(rail("Codex")).toBeVisible();
  await expect
    .element(scopeControl().getByRole("button", { name: "Claude" }))
    .toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "Search all Agents" }).click();
  await expect.element(page.getByRole("option", { name: /GPT-5\.4/ })).toBeVisible();
  await expect
    .element(scopeControl().getByRole("button", { name: "All Agents" }))
    .toHaveAttribute("aria-pressed", "true");
  // The scope is not the browsed Agent: the rail still marks Claude.
  await expect.element(rail("Claude")).toHaveAttribute("aria-pressed", "true");

  // All Agents lasts for one search.
  await searchBox().fill("");
  await searchBox().fill("GPT-5.4");
  await expect.element(page.getByRole("option", { name: /GPT-5\.4/ })).not.toBeInTheDocument();
  await scopeControl().getByRole("button", { name: "All Agents" }).click();
  await expect.element(page.getByRole("option", { name: /GPT-5\.4/ })).toBeVisible();
  expect(onSelect).not.toHaveBeenCalled();
});

it("searches every Agent from Favorites with the existing ranking, and narrows to favorites", async () => {
  const { entries, options } = catalog([
    snapshot("claude", "claude", "Claude", [{ slug: "sonnet-large", name: "Sonnet Large" }]),
    snapshot("codex", "codex", "Codex", [{ slug: "sonnet", name: "Sonnet" }]),
  ]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    favorites: [{ provider: entries[0]!.instanceId, model: "sonnet-large" }],
  });
  using _settings = {
    [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
  };
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={entries[1]!.instanceId}
      model="sonnet"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  await expect.element(rail("Favorites")).toHaveAttribute("aria-pressed", "true");
  await searchBox().fill("Sonnet");
  await expect
    .element(scopeControl().getByRole("button", { name: "All Agents" }))
    .toHaveAttribute("aria-pressed", "true");
  // The exact non-favorite match outranks the favorite that only starts with the query.
  await vi.waitFor(() =>
    expect(optionTexts().map((text) => text.match(/Sonnet( Large)?/)?.[0])).toEqual([
      "Sonnet",
      "Sonnet Large",
    ]),
  );
  await expect.element(page.getByRole("button", { name: "All sources" })).not.toBeInTheDocument();

  await scopeControl().getByRole("button", { name: "Favorites" }).click();
  await vi.waitFor(() =>
    expect(optionTexts().map((text) => text.match(/Sonnet( Large)?/)?.[0])).toEqual([
      "Sonnet Large",
    ]),
  );
  await expect.element(page.getByRole("button", { name: "All sources" })).not.toBeInTheDocument();
});

it("keeps a source filter inside the browsed Agent and clears it on scope and Agent changes", async () => {
  const { entries, options } = catalog([
    snapshot("omp", "omp", "omp", ompModels),
    // A display name no model name, slug, source or driver contains.
    snapshot("pi", "pi", "Lab", [
      { slug: "anthropic/sonnet", name: "Sonnet", subProvider: "anthropic" },
    ]),
  ]);
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "f8", command: "modelPicker.nextProvider", when: "modelPickerOpen" },
  ]);
  const onSelect = vi.fn();
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={OMP}
      model="devin/a"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      keybindings={keybindings}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={onSelect}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();

  // A query matches the full slug, the source read from it, or the instance name.
  await searchBox().fill("cursor/c");
  await expect.element(page.getByRole("option", { name: /Gamma/ })).toBeVisible();
  await searchBox().fill("cursor");
  await expect.element(page.getByRole("option", { name: /Gamma/ })).toBeVisible();
  await searchBox().fill("Lab");
  await scopeControl().getByRole("button", { name: "All Agents" }).click();
  await expect.element(page.getByRole("option", { name: /Sonnet/ })).toBeVisible();
  await searchBox().fill("");

  await page.getByRole("button", { name: "All sources" }).click();
  await sourceOption(/^devin/).click();
  await expect.element(page.getByRole("button", { name: "devin (2)" })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Alpha/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Beta/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Gamma/ })).not.toBeInTheDocument();

  await searchBox().fill("Gamma");
  await expect.element(page.getByRole("option", { name: /Gamma/ })).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "Search all Agents" }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText("Clear source filter")).toBeVisible();

  // All Agents drops the instance's source filter and shows no source control.
  await scopeControl().getByRole("button", { name: "All Agents" }).click();
  await expect.element(page.getByRole("option", { name: /Gamma/ })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "devin (2)" })).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "All sources" })).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "Clear source filter" }))
    .not.toBeInTheDocument();

  await scopeControl().getByRole("button", { name: "omp" }).click();
  await expect.element(searchBox()).toHaveValue("Gamma");
  await expect.element(page.getByRole("option", { name: /Gamma/ })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "All sources" })).toBeVisible();

  // An Agent change keeps the query and drops the filter, by click or by shortcut.
  await page.getByRole("button", { name: "All sources" }).click();
  await sourceOption(/^devin/).click();
  await expect.element(page.getByRole("button", { name: "devin (2)" })).toBeVisible();
  await rail("Lab").click();
  await expect.element(searchBox()).toHaveValue("Gamma");
  await expect
    .element(scopeControl().getByRole("button", { name: "Lab" }))
    .toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{F8}");
  await expect.element(rail("Favorites")).toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{F8}");
  await expect.element(rail("omp")).toHaveAttribute("aria-pressed", "true");
  await expect.element(searchBox()).toHaveValue("Gamma");
  await expect.element(page.getByRole("option", { name: /Gamma/ })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "All sources" })).toBeVisible();
  expect(onSelect).not.toHaveBeenCalled();
});

it("drops a source filter whose source left the catalog, even when the source returns", async () => {
  const withMagpie = catalog([snapshot("omp", "omp", "omp", ompModels)]);
  const withoutMagpie = catalog([
    snapshot(
      "omp",
      "omp",
      "omp",
      ompModels.filter((model) => !model.slug.startsWith("magpie/")),
    ),
  ]);
  const onSelect = vi.fn();
  const picker = (current: {
    entries: ReturnType<typeof catalog>["entries"];
    options: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  }) => (
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={OMP}
      model="devin/a"
      lockedProvider={null}
      instanceEntries={current.entries}
      modelOptionsByInstance={current.options}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={onSelect}
      effortColumn={<ComposerEffortColumn traits={null} />}
    />
  );
  await using screen = await render(picker(withMagpie));
  await screen.getByRole("button", { name: "Choose model" }).click();
  await page.getByRole("button", { name: "All sources" }).click();
  await sourceOption(/^magpie/).click();
  await expect.element(page.getByRole("button", { name: "magpie (1)" })).toBeVisible();

  await screen.rerender(picker(withoutMagpie));
  await expect.element(page.getByRole("button", { name: "All sources" })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /^cursor/ })).toBeVisible();

  await screen.rerender(picker(withMagpie));
  await expect.element(page.getByRole("option", { name: /^magpie/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /^cursor/ })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "All sources" })).toBeVisible();
  await textOf(page.getByText(/^Selected model: /), "Alpha, omp, devin/a");

  // A refresh without the selected model keeps it, as the caller's unavailable row, unchanged.
  const withoutSelected = catalog([
    snapshot(
      "omp",
      "omp",
      "omp",
      ompModels.filter((model) => model.slug !== "devin/a"),
    ),
  ]);
  await screen.rerender(
    picker({
      entries: withoutSelected.entries,
      options: new Map([
        [
          OMP,
          [
            ...(withoutSelected.options.get(OMP) ?? []),
            { slug: "devin/a", name: "devin/a", isCustom: false, isUnavailable: true },
          ],
        ],
      ]),
    }),
  );
  await textOf(page.getByText(/^Selected model: /), "omp, devin/a");
  await expect
    .element(page.getByRole("option", { name: /^devin \d+ models?$/ }))
    .toHaveAttribute("aria-expanded", "true");
  expect(onSelect).not.toHaveBeenCalled();
});

it("groups by source, walks headers by keyboard and restores the collapse after a search", async () => {
  const { entries, options } = catalog([
    snapshot("omp", "omp", "omp", [
      { slug: "anthropic/a", name: "Alpha", subProvider: "anthropic" },
      { slug: "anthropic/b", name: "Beta" },
      { slug: "cursor/c", name: "Gamma", subProvider: "cursor" },
      { slug: "cursor/d", name: "Delta", subProvider: "cursor" },
      { slug: "magpie/m", name: "Kestrel One", subProvider: "magpie" },
      { slug: "magpie/old", name: "Kestrel Old", subProvider: "magpie", isLegacy: true },
    ]),
    snapshot("pi", "pi", "Pi", [
      { slug: "zai/new", name: "Lumen New", subProvider: "zai" },
      { slug: "zai/old", name: "Lumen Old", subProvider: "zai", isLegacy: true },
    ]),
  ]);
  const keybindings = compileResolvedKeybindingsConfig(
    ([1, 2, 3, 4] as const).map((index) => ({
      key: `f${index}`,
      command: `modelPicker.jump.${index}` as const,
      when: "modelPickerOpen",
    })),
  );
  const onSelect = vi.fn();
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={OMP}
      model="anthropic/a"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      keybindings={keybindings}
      triggerAriaLabel="Choose model"
      getModelDisabledReason={(_, model) => (model === "cursor/d" ? "Not in this thread" : null)}
      onInstanceModelChange={onSelect}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  const header = (source: string) => page.getByRole("option", { name: new RegExp(`^${source}`) });
  await expect.element(header("anthropic")).toHaveAttribute("aria-expanded", "true");
  await expect.element(header("cursor")).toHaveAttribute("aria-expanded", "false");
  await expect.element(header("magpie")).toHaveAttribute("aria-expanded", "false");
  await expect.element(page.getByRole("option", { name: /Gamma/ })).not.toBeInTheDocument();

  // A source with one disabled row still counts both rows and lists both.
  await header("cursor").click();
  await expect
    .element(page.getByRole("option", { name: /Delta/ }))
    .toHaveAttribute("aria-disabled", "true");
  await page.getByRole("option", { name: /Delta/ }).click({ force: true });
  expect(onSelect).not.toHaveBeenCalled();
  await vi.waitFor(() =>
    expect(
      page
        .getByRole("option")
        .elements()
        .flatMap((row) => {
          const name = row.textContent?.match(/Alpha|Beta|Gamma|Delta/)?.[0];
          return name ? [[name, row.querySelector("kbd")?.textContent ?? null]] : [];
        }),
    ).toEqual([
      ["Alpha", "F1"],
      ["Beta", "F2"],
      ["Gamma", "F3"],
      ["Delta", null],
    ]),
  );
  await page.getByRole("button", { name: "All sources" }).click();
  const cursorSource = sourceOption(/^cursor/);
  await expect.element(cursorSource).toBeVisible();
  expect(cursorSource.element().textContent).toMatch(/2$/);
  await userEvent.keyboard("{Escape}");
  await expect.element(searchBox()).toHaveFocus();

  // A source filter lists older models directly, with no Show more.
  await page.getByRole("button", { name: "All sources" }).click();
  await sourceOption(/^magpie/).click();
  await expect.element(page.getByRole("option", { name: /Kestrel Old/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: "Show more" })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Clear source filter" }).click();

  // A search shows matches from collapsed groups and leaves the collapse alone.
  await header("anthropic").click();
  await expect.element(header("anthropic")).toHaveAttribute("aria-expanded", "false");
  await searchBox().fill("Kestrel One");
  await expect.element(page.getByRole("option", { name: /Kestrel One/ })).toBeVisible();
  await expect.element(header("magpie")).not.toBeInTheDocument();
  await searchBox().fill("");
  await expect.element(header("anthropic")).toHaveAttribute("aria-expanded", "false");
  await expect.element(header("cursor")).toHaveAttribute("aria-expanded", "true");
  await expect.element(header("magpie")).toHaveAttribute("aria-expanded", "false");

  // Enter on a header only toggles it; Enter on a model selects it. Home starts from the first row.
  const highlighted = () =>
    document.querySelector<HTMLElement>('[role="option"][data-highlighted]')?.textContent ?? "";
  await userEvent.keyboard("{Home}");
  await vi.waitFor(() => expect(highlighted()).toMatch(/^anthropic/));
  await userEvent.keyboard("{Enter}");
  await expect.element(header("anthropic")).toHaveAttribute("aria-expanded", "true");
  expect(onSelect).not.toHaveBeenCalled();
  await userEvent.keyboard("{ArrowDown}");
  await vi.waitFor(() => expect(highlighted()).toMatch(/^Alpha/));
  await userEvent.keyboard("{Enter}");
  expect(onSelect).toHaveBeenCalledWith(OMP, "anthropic/a");

  // A single-source Agent keeps its older models behind Show more.
  await screen.getByRole("button", { name: "Choose model" }).click();
  await rail("Pi").click();
  await expect.element(page.getByRole("option", { name: /Lumen New/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: "Show more" })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Lumen Old/ })).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "All sources" })).not.toBeInTheDocument();
});

it("filters a 600-model source with a bounded list and still reaches its last model", async () => {
  // Synthetic, shaped from T3's normalized model contract; not a sampled provider payload.
  const { entries, options } = catalog([
    snapshot("omp", "omp", "omp", [
      { slug: "default", name: "omp default" },
      ...Array.from({ length: 5 }, (_, index) => ({
        slug: `devin/model-${index}`,
        name: `Wren ${index}`,
        subProvider: "devin",
      })),
      ...Array.from({ length: 600 }, (_, index) => ({
        slug: `magpie/region-east/model-${index}`,
        name: `Route ${index}`,
        ...(index % 3 === 0 ? {} : { subProvider: "magpie" }),
        ...(index === 599 ? { isLegacy: true } : {}),
      })),
    ]),
  ]);
  const onSelect = vi.fn();
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={OMP}
      model="devin/model-0"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={onSelect}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  await expect
    .element(page.getByRole("option", { name: /^devin/ }))
    .toHaveAttribute("aria-expanded", "true");
  await expect
    .element(page.getByRole("option", { name: /^magpie/ }))
    .toHaveAttribute("aria-expanded", "false");

  await page.getByRole("button", { name: "All sources" }).click();
  await page.getByPlaceholder("Filter sources...").fill("mag");
  await vi.waitFor(() =>
    expect(
      sourceList()
        .getByRole("option")
        .elements()
        .map((row) => row.textContent),
    ).toEqual([expect.stringMatching(/^magpie.*600$/)]),
  );
  await sourceOption(/^magpie/).click();
  await expect.element(page.getByRole("button", { name: "magpie (600)" })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Route 0\b/ })).toBeVisible();
  expect(page.getByRole("option").elements().length).toBeLessThan(80);

  await searchBox().fill("Route 599");
  await page.getByRole("option", { name: /Route 599/ }).click();
  expect(onSelect).toHaveBeenCalledWith(OMP, "magpie/region-east/model-599");
});

it("keeps the source list's composition keys, Escape and focus inside the picker", async () => {
  // A gateway named `custom` beside user-added models, which fall back to the Custom group.
  const { entries, options } = catalog([
    snapshot("omp", "omp", "omp", [
      ...ompModels,
      { slug: "custom/a", name: "Routed Alpha" },
      { slug: "mine-one", name: "Mine One", isCustom: true },
      { slug: "mine-two", name: "Mine Two", isCustom: true },
    ]),
  ]);
  const onSelect = vi.fn();
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={OMP}
      model="devin/a"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={onSelect}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  await page.getByRole("button", { name: "All sources" }).click();
  const filter = page.getByPlaceholder("Filter sources...");
  await expect.element(filter).toHaveFocus();
  await filter.fill("cur");
  for (const nativeEvent of [{ isComposing: true }, { keyCode: 229 }]) {
    for (const key of ["Enter", "Escape"]) {
      const event = new KeyboardEvent("keydown", {
        key,
        ...nativeEvent,
        bubbles: true,
        cancelable: true,
      });
      await act(() => filter.element().dispatchEvent(event));
      await expect.element(filter).toBeVisible();
    }
  }
  await expect.element(page.getByRole("button", { name: "All sources" })).toBeInTheDocument();

  await userEvent.keyboard("{Escape}");
  await expect.element(filter).not.toBeInTheDocument();
  await expect.element(searchBox()).toHaveFocus();
  await expect.element(page.getByRole("button", { name: "All sources" })).toBeVisible();

  // The `custom` gateway and the Custom group are separate choices with their own rows.
  const modelNames = () =>
    optionTexts().map((text) => text.match(/Routed Alpha|Mine One|Mine Two/)?.[0] ?? text);
  await page.getByRole("button", { name: "All sources" }).click();
  await sourceList().getByRole("option", { name: "custom 1", exact: true }).click();
  await expect.element(page.getByRole("button", { name: "custom (1)" })).toBeVisible();
  await vi.waitFor(() => expect(modelNames()).toEqual(["Routed Alpha"]));
  await page.getByRole("button", { name: "custom (1)" }).click();
  await sourceList().getByRole("option", { name: "Custom 2", exact: true }).click();
  await expect.element(page.getByRole("button", { name: "Custom (2)" })).toBeVisible();
  await vi.waitFor(() => expect(modelNames()).toEqual(["Mine One", "Mine Two"]));
  // A query every row of the instance matches still keeps to the chosen group.
  await searchBox().fill("omp");
  await vi.waitFor(() => expect(modelNames()).toEqual(["Mine One", "Mine Two"]));
  await page.getByRole("option", { name: /Mine Two/ }).click();
  expect(onSelect).toHaveBeenCalledWith(OMP, "mine-two");
});

it("keeps the touch keyboard down while opening the source list", async () => {
  const { entries, options } = catalog([snapshot("omp", "omp", "omp", ompModels)]);
  const matchMedia = window.matchMedia.bind(window);
  using _touch = vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    query === "(pointer: coarse)"
      ? ({
          matches: true,
          media: query,
          onchange: null,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          dispatchEvent: () => false,
        } as MediaQueryList)
      : matchMedia(query),
  );
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={OMP}
      model="devin/a"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  await page.getByRole("button", { name: "All sources" }).click();
  const filter = page.getByPlaceholder("Filter sources...");
  await expect.element(filter).toBeVisible();
  await expect.element(filter).not.toHaveFocus();
  await sourceOption(/^cursor/).click();
  await expect.element(page.getByRole("button", { name: "cursor (1)" })).toBeVisible();
  await expect.element(searchBox()).not.toHaveFocus();
});

it("spells out same-name Pi and OpenCode routes on a narrow screen and commits the exact one", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    async [Symbol.asyncDispose]() {
      await page.viewport(viewport.width, viewport.height);
    },
  };
  await page.viewport(360, 720);
  // Synthetic, contract-shaped collisions: Pi and OpenCode display names were not observable read-only.
  const { entries, options } = catalog([
    snapshot("pi", "pi", "Pi", [
      { slug: "magpie/region-a/model-x", name: "Model X", subProvider: "magpie" },
      { slug: "magpie/region-b/model-x", name: "Model X", subProvider: "magpie" },
      { slug: "openai-codex/gpt", name: "GPT", subProvider: "openai-codex" },
    ]),
    snapshot("opencode", "opencode", "OpenCode", [
      { slug: "openrouter/anthropic/claude-x", name: "Claude X", subProvider: "OpenRouter" },
      { slug: "openrouter/anthropic/claude-x-beta", name: "Claude X", subProvider: "OpenRouter" },
      { slug: "openrouter/unique", name: "Unique", subProvider: "OpenRouter" },
    ]),
  ]);
  const pi = ProviderInstanceId.make("pi");
  const onSelect = vi.fn();
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={pi}
      model="magpie/region-a/model-x"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={onSelect}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  for (const slug of ["magpie/region-a/model-x", "magpie/region-b/model-x"]) {
    const route = page.getByText(slug, { exact: true });
    await expect.element(route).toBeVisible();
    await vi.waitFor(() => {
      const element = route.element();
      expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
      expect(getComputedStyle(element).whiteSpace).not.toBe("nowrap");
    });
  }
  await page.getByRole("option", { name: /magpie\/region-b\/model-x/ }).click();
  expect(onSelect).toHaveBeenLastCalledWith(pi, "magpie/region-b/model-x");

  await screen.getByRole("button", { name: "Choose model" }).click();
  await rail("OpenCode").click();
  await expect
    .element(page.getByText("openrouter/anthropic/claude-x-beta", { exact: true }))
    .toBeVisible();
  // A unique name keeps its one line with the inline source.
  await expect
    .element(page.getByText("openrouter/unique", { exact: true }))
    .not.toBeInTheDocument();
  await textOf(page.getByRole("option", { name: /Unique/ }), "OpenRouter");
  await searchBox().click();
  // Anchor on the first option before stepping so Combobox autoHighlight timing cannot shift the target.
  const highlighted = () =>
    document.querySelector<HTMLElement>('[role="option"][data-highlighted]')?.textContent ?? "";
  await userEvent.keyboard("{Home}");
  await vi.waitFor(() => expect(highlighted()).toContain("openrouter/anthropic/claude-x"));
  await vi.waitFor(() => expect(highlighted()).not.toContain("openrouter/anthropic/claude-x-beta"));
  await userEvent.keyboard("{ArrowDown}");
  await vi.waitFor(() => expect(highlighted()).toContain("openrouter/anthropic/claude-x-beta"));
  await userEvent.keyboard("{Enter}");
  expect(onSelect).toHaveBeenLastCalledWith(
    ProviderInstanceId.make("opencode"),
    "openrouter/anthropic/claude-x-beta",
  );
});

it("names the Agent of same-name rows across instances and commits that instance", async () => {
  const { entries, options } = catalog(
    ["omp", "omp_work"].map((instanceId) =>
      snapshot(instanceId, "omp", instanceId === "omp" ? "omp" : "OMP work", [
        { slug: "devin/claude-fable-5", name: "Claude Fable 5", subProvider: "devin" },
        { slug: "anthropic/opus", name: "Opus", subProvider: "anthropic" },
      ]),
    ),
  );
  const ompWork = ProviderInstanceId.make("omp_work");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "f2", command: "modelPicker.jump.2", when: "modelPickerOpen" },
  ]);
  const onSelect = vi.fn();
  const onToggle = vi.fn();
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={OMP}
      model="devin/claude-fable-5"
      selectedModels={[{ instanceId: OMP, model: "devin/claude-fable-5" }]}
      onToggleModel={onToggle}
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      keybindings={keybindings}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={onSelect}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  await searchBox().fill("Claude Fable");
  await vi.waitFor(() => expect(optionTexts()).toHaveLength(1));
  await scopeControl().getByRole("button", { name: "All Agents" }).click();
  await vi.waitFor(() =>
    expect(
      page
        .getByRole("option")
        .elements()
        .map((row) => row.querySelector(".break-all")?.textContent),
    ).toEqual(["omp devin/claude-fable-5", "OMP work devin/claude-fable-5"]),
  );
  await userEvent.keyboard("{Shift>}");
  try {
    await page.getByRole("option", { name: /OMP work devin\/claude-fable-5/ }).click();
  } finally {
    await userEvent.keyboard("{/Shift}");
  }
  expect(onToggle).toHaveBeenCalledWith(ompWork, "devin/claude-fable-5");
  await userEvent.keyboard("{F2}");
  expect(onSelect).toHaveBeenCalledWith(ompWork, "devin/claude-fable-5");
});

it("keeps a locked thread's All Agents search to its own Agent", async () => {
  const { entries, options } = catalog([
    snapshot("claude", "claude", "Claude", [{ slug: "claude-opus", name: "Claude Opus" }]),
    snapshot("codex", "codex", "Codex", [{ slug: "gpt-5.4", name: "GPT-5.4" }]),
  ]);
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={entries[0]!.instanceId}
      model="claude-opus"
      lockedProvider={ProviderDriverKind.make("claude")}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  await searchBox().fill("GPT");
  await scopeControl().getByRole("button", { name: "All Agents" }).click();
  await expect.element(page.getByRole("option", { name: /GPT-5\.4/ })).not.toBeInTheDocument();
  await expect.element(rail(/^Codex is unavailable in this thread/)).toBeDisabled();
});

it("keeps the options column on the selected model until a model is chosen", async () => {
  const { entries, options } = catalog([
    snapshot("codex", "codex", "Codex", [{ slug: "astra", name: "Astra" }]),
    snapshot("omp", "omp", "omp", ompModels),
  ]);
  const codex = entries[0]!.instanceId;
  const levels: Record<string, ReadonlyArray<string>> = { astra: ["Low", "High"], "cursor/c": [] };
  const onSelect = vi.fn();

  function Picker() {
    const [selection, setSelection] = useState({ instanceId: codex, model: "astra" });
    return (
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={selection.instanceId}
        model={selection.model}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={options}
        triggerAriaLabel="Choose model"
        onInstanceModelChange={(instanceId, model) => {
          onSelect(instanceId, model);
          setSelection({ instanceId, model });
        }}
        effortColumn={
          <>
            <ComposerEffortColumn traits={null} />
            {(levels[selection.model] ?? []).map((level, index, all) => (
              <button
                key={level}
                type="button"
                role="radio"
                aria-checked={index === all.length - 1}
                data-effort-row
                data-effort-level
              >
                {level}
              </button>
            ))}
          </>
        }
      />
    );
  }

  await using screen = await render(<Picker />);
  await screen.getByRole("button", { name: "Choose model" }).click();
  const selectedLabel = () => page.getByText(/^Selected model: /);
  await expect.element(selectedLabel()).toHaveTextContent("Selected model: Astra, Codex, astra");

  await rail("omp").click();
  await page.getByRole("option", { name: /^cursor/ }).click();
  await page.getByRole("button", { name: "All sources" }).click();
  await sourceOption(/^devin/).click();
  await page.getByRole("button", { name: "Clear source filter" }).click();
  await searchBox().fill("Gamma");
  await scopeControl().getByRole("button", { name: "All Agents" }).click();
  expect(onSelect).not.toHaveBeenCalled();
  await expect.element(selectedLabel()).toHaveTextContent("Selected model: Astra, Codex, astra");
  await expect.element(page.getByRole("radio", { name: "High" })).toBeVisible();

  await page.getByRole("option", { name: /Gamma/ }).click();
  expect(onSelect).toHaveBeenCalledWith(OMP, "cursor/c");
  await expect.element(selectedLabel()).toHaveTextContent("Selected model: Gamma, omp, cursor/c");
  await expect.element(page.getByRole("radio", { name: "High" })).not.toBeInTheDocument();
  await expect.element(page.getByText("No effort levels")).toBeVisible();
});

it("fits the search scope and an active source filter in a 360 px docked picker", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    async [Symbol.asyncDispose]() {
      await page.viewport(viewport.width, viewport.height);
    },
  };
  await page.viewport(360, 800);
  // Synthetic, shaped from T3's normalized model contract: a routed source with a three-digit count.
  const route = "magpie/openrouter/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free";
  const models: ReadonlyArray<ModelSpec> = [
    { slug: "anthropic/claude-sonnet-5", name: "Sonnet 5", subProvider: "anthropic" },
    ...Array.from({ length: 105 }, (_, index) => ({
      slug: `magpie/openrouter/vendor/model-${index}`,
      name: `Route ${index}`,
      subProvider: "magpie",
    })),
    { slug: route, name: "Nemotron 3 Nano Omni (free)", subProvider: "magpie" },
  ];
  const longLabel = "OMP Work Account With A Long Name";
  const { entries, options } = catalog([
    snapshot("omp", "omp", "OMP QA", models),
    snapshot("omp_long", "omp", longLabel, models),
  ]);
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={OMP}
      model="anthropic/claude-sonnet-5"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
      effortColumn={<ComposerEffortColumn traits={null} />}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();

  const fitsInViewport = async (browsedLabel: string) => {
    const controls = [
      scopeControl().getByRole("button", { name: browsedLabel }),
      scopeControl().getByRole("button", { name: "All Agents" }),
      page.getByRole("button", { name: "magpie (106)" }),
      page.getByRole("button", { name: "Clear source filter" }),
    ];
    const routeText = page.getByText(route, { exact: true });
    await expect.element(routeText).toBeVisible();
    await vi.waitFor(() => {
      const popup = document
        .querySelector("[data-model-picker-browse-bar]")
        ?.closest('[data-slot="popover-popup"]')
        ?.getBoundingClientRect();
      expect(popup).toBeDefined();
      expect(popup!.left).toBeGreaterThanOrEqual(0);
      expect(popup!.right).toBeLessThanOrEqual(window.innerWidth);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
      for (const control of controls) {
        const rect = control.element().getBoundingClientRect();
        expect(rect.width).toBeGreaterThan(0);
        expect(rect.left).toBeGreaterThanOrEqual(popup!.left);
        expect(rect.right).toBeLessThanOrEqual(popup!.right);
      }
      const routeElement = routeText.element();
      expect(routeElement.scrollWidth).toBeLessThanOrEqual(routeElement.clientWidth);
      expect(getComputedStyle(routeElement).whiteSpace).not.toBe("nowrap");
    });
  };

  for (const browsedLabel of ["OMP QA", longLabel]) {
    if (browsedLabel === longLabel) await rail(longLabel).click();
    await page.getByRole("button", { name: "All sources" }).click();
    await sourceOption(/^magpie/).click();
    await searchBox().fill("nemotron-3-nano-omni");
    await fitsInViewport(browsedLabel);
  }

  // Every control in the bar still works at this width.
  await page.getByRole("button", { name: "magpie (106)" }).click();
  await expect.element(sourceList()).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(searchBox()).toHaveFocus();
  await page.getByRole("button", { name: "Clear source filter" }).click();
  await expect.element(page.getByRole("button", { name: "All sources" })).toBeVisible();
  await scopeControl().getByRole("button", { name: "All Agents" }).click();
  await expect
    .element(scopeControl().getByRole("button", { name: "All Agents" }))
    .toHaveAttribute("aria-pressed", "true");
});
