import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import { type ComponentProps, type ReactNode, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";

const state = vi.hoisted(() => ({
  providers: null as unknown as Atom.Writable<ReadonlyArray<ServerProvider>>,
  settings: null as unknown as UnifiedSettings,
  uninstall: vi.fn(),
  mutateProviderInstance: vi.fn(),
  confirm: vi.fn<(message: string) => Promise<boolean>>(),
  openInstance: vi.fn(),
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const providers = Atom.make<ReadonlyArray<ServerProvider>>([]).pipe(Atom.keepAlive);
  state.providers = providers;
  const config = Atom.make(null);
  return {
    ...actual,
    providersIgnoringCheckedAtAtom: (() => providers) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      uninstallAcpRegistryManagedBinary: {
        ...actual.serverEnvironment.uninstallAcpRegistryManagedBinary,
        label: "uninstall",
      },
      configValueAtom: (() => config) as never,
      providerAuthState: (() => Atom.make(null)) as never,
      providersValueAtom: (() => providers) as never,
    } as never,
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { label?: string }) =>
    command.label === "uninstall" ? state.uninstall : vi.fn()) as never,
}));
vi.mock(import("~/localApi"), async (original) => {
  const api = { dialogs: { confirm: state.confirm } };
  return {
    ...(await original()),
    readLocalApi: (() => api) as never,
    ensureLocalApi: (() => api) as never,
  };
});
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: (() => state.settings) as never,
  useUpdateEnvironmentSettings: (() => vi.fn()) as never,
  useUpdateEnvironmentModelPreferences: (() => vi.fn()) as never,
  useToggleEnvironmentModelFavorite: (() => vi.fn()) as never,
  usePersistEnvironmentProviderInstanceMutation: (() => state.mutateProviderInstance) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => true) as never,
  readEnvironmentScope: (() => true) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => []) as never,
}));
vi.mock(import("../../components/settings/settingsLayout"), async (original) => ({
  ...(await original()),
  useSettingsSearchTargetId: () => null,
  SettingsRow: (({
    title,
    description,
    status,
    control,
    children,
  }: {
    title: ReactNode;
    description?: ReactNode;
    status?: ReactNode;
    control?: ReactNode;
    children?: ReactNode;
  }) => (
    <div>
      <h4>{title}</h4>
      {description}
      {status}
      {control}
      {children}
    </div>
  )) as never,
}));
vi.mock(import("../../components/settings/UsageProviderSettings"), async (original) => ({
  ...(await original()),
  UsageProviderSettings: (() => null) as never,
}));
vi.mock(import("../../components/ProviderUpdatesAction"), async (original) => ({
  ...(await original()),
  ProviderUpdatesAction: (() => null) as never,
}));

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { ProviderModelsSection } from "../../components/settings/ProviderModelsSection";
import { EnvironmentProviderSettings } from "../../components/settings/ProviderSettingsPanel";

const builtIn = (slug: string, name = slug): ServerProviderModel => ({
  slug,
  name,
  isCustom: false,
  capabilities: null,
});

const commandcodeModels = Array.from({ length: 30 }, (_, index) =>
  builtIn(
    index < 3
      ? `commandcode/deepseek/deepseek-v4-flash-${index}`
      : `commandcode/vendor-${index}/model-${index}`,
  ),
);
const catalog: ServerProviderModel[] = [
  builtIn("default", "Default"),
  builtIn("anthropic/claude-opus-5-5", "Claude Opus 5.5"),
  builtIn("anthropic/claude-sonnet-5", "Claude Sonnet 5"),
  ...commandcodeModels,
  builtIn("openrouter/deepseek/deepseek-r2", "DeepSeek R2"),
  builtIn("openrouter/openai/gpt-6", "GPT-6"),
  builtIn("openrouter/meta/llama-5", "Llama 5"),
];
const initiallyHidden = [
  ...commandcodeModels.map((model) => model.slug),
  "openrouter/deepseek/deepseek-r2",
];

function MultiSourceSection(props: {
  readonly onHiddenModelsChange?: ComponentProps<
    typeof ProviderModelsSection
  >["onHiddenModelsChange"];
  readonly favoriteModels?: ReadonlyArray<string>;
}) {
  const [hiddenModels, setHiddenModels] = useState<ReadonlyArray<string>>(initiallyHidden);
  return (
    <ProviderModelsSection
      instanceId={ProviderInstanceId.make("omp")}
      driverKind={ProviderDriverKind.make("omp")}
      models={catalog}
      customModels={[]}
      canManageCustomModels
      hiddenModels={hiddenModels}
      favoriteModels={props.favoriteModels ?? []}
      modelOrder={[]}
      onChange={async () => true}
      onHiddenModelsChange={(next, affected) => {
        props.onHiddenModelsChange?.(next, affected);
        setHiddenModels(next);
      }}
      onFavoriteModelsChange={() => {}}
      onToggleFavorite={() => {}}
      onModelOrderChange={() => {}}
    />
  );
}

const rowSlugs = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLElement>("[data-model-slug]"), (row) =>
    row.getAttribute("data-model-slug"),
  );
const groupExpanded = (container: HTMLElement, source: string) =>
  container
    .querySelector(`[data-model-source="${source}"] button[aria-expanded]`)
    ?.getAttribute("aria-expanded");

describe("multi-source model groups", () => {
  it("expands groups with enabled models and collapses all-hidden ones", async () => {
    await using screen = await render(<MultiSourceSection />);
    expect(groupExpanded(screen.container, "anthropic")).toBe("true");
    expect(groupExpanded(screen.container, "openrouter")).toBe("true");
    expect(groupExpanded(screen.container, "commandcode")).toBe("false");
    expect(rowSlugs(screen.container).some((slug) => slug?.startsWith("commandcode/"))).toBe(false);
    // Inside its group a model drops the repeated source prefix but keeps its full slug.
    const llama = screen.container.querySelector('[data-model-slug="openrouter/meta/llama-5"]');
    expect(llama?.textContent).toContain("meta/llama-5");
    expect(llama?.textContent).not.toContain("openrouter/");
  });

  it("shows a whole hidden source with one switch and leaves other sources alone", async () => {
    const onHiddenModelsChange = vi.fn();
    await using screen = await render(
      <MultiSourceSection onHiddenModelsChange={onHiddenModelsChange} />,
    );
    await screen.getByRole("switch", { name: "Show all models from commandcode" }).click();
    expect(onHiddenModelsChange).toHaveBeenCalledExactlyOnceWith(
      ["openrouter/deepseek/deepseek-r2"],
      commandcodeModels.map((model) => model.slug),
    );
    await expect
      .element(screen.getByRole("switch", { name: "Show all models from commandcode" }))
      .toBeChecked();
    await expect
      .element(screen.getByRole("switch", { name: "Show DeepSeek R2 in the model picker" }))
      .not.toBeChecked();
  });

  it("scopes the bulk toggle to the rows a text filter matches", async () => {
    const onHiddenModelsChange = vi.fn();
    await using screen = await render(
      <MultiSourceSection onHiddenModelsChange={onHiddenModelsChange} />,
    );
    await expect.element(screen.getByRole("button", { name: "Hide all" })).toBeVisible();
    await userEvent.type(screen.getByRole("textbox", { name: "Filter models" }), "deepseek");

    expect(groupExpanded(screen.container, "commandcode")).toBe("true");
    // Sources with an enabled model list before all-hidden ones.
    expect(rowSlugs(screen.container)).toEqual([
      "openrouter/deepseek/deepseek-r2",
      "commandcode/deepseek/deepseek-v4-flash-0",
      "commandcode/deepseek/deepseek-v4-flash-1",
      "commandcode/deepseek/deepseek-v4-flash-2",
    ]);
    await screen.getByRole("button", { name: "Show 4 matches" }).click();
    const [nextHidden, affected] = onHiddenModelsChange.mock.calls[0]!;
    expect(affected).toEqual([
      "commandcode/deepseek/deepseek-v4-flash-0",
      "commandcode/deepseek/deepseek-v4-flash-1",
      "commandcode/deepseek/deepseek-v4-flash-2",
      "openrouter/deepseek/deepseek-r2",
    ]);
    expect(nextHidden).toEqual(commandcodeModels.slice(3).map((model) => model.slug));
    await expect.element(screen.getByRole("button", { name: "Hide 4 matches" })).toBeVisible();
  });

  it("filters by status and by source", async () => {
    await using screen = await render(
      <MultiSourceSection favoriteModels={["anthropic/claude-opus-5-5"]} />,
    );
    await screen.getByRole("button", { name: "Favorites", exact: true }).click();
    expect(rowSlugs(screen.container)).toEqual(["anthropic/claude-opus-5-5"]);

    await screen.getByRole("button", { name: "Enabled", exact: true }).click();
    expect(rowSlugs(screen.container)).toEqual([
      "anthropic/claude-opus-5-5",
      "default",
      "anthropic/claude-sonnet-5",
      "openrouter/openai/gpt-6",
      "openrouter/meta/llama-5",
    ]);

    await screen.getByRole("button", { name: "Hidden", exact: true }).click();
    expect(rowSlugs(screen.container)).toHaveLength(31);
    await expect.element(screen.getByRole("button", { name: "Show 31 matches" })).toBeVisible();

    await screen.getByRole("button", { name: "All", exact: true }).click();
    await screen.getByRole("combobox", { name: "Model source" }).click();
    await page.getByRole("option", { name: "openrouter (2/3)" }).click();
    expect(rowSlugs(screen.container)).toEqual([
      "openrouter/openai/gpt-6",
      "openrouter/meta/llama-5",
      "openrouter/deepseek/deepseek-r2",
    ]);
  });

  it("switches to a flat list and expands or collapses every group", async () => {
    await using screen = await render(<MultiSourceSection />);
    await screen.getByRole("button", { name: "Expand all" }).click();
    expect(rowSlugs(screen.container)).toHaveLength(catalog.length);
    await screen.getByRole("button", { name: "Collapse all" }).click();
    expect(rowSlugs(screen.container)).toHaveLength(0);

    await screen.getByRole("button", { name: "Flat" }).click();
    expect(screen.container.querySelectorAll("[data-model-source]")).toHaveLength(0);
    await screen.getByRole("button", { name: `Show all ${catalog.length} models` }).click();
    expect(rowSlugs(screen.container)).toHaveLength(catalog.length);
    await expect
      .element(screen.getByRole("button", { name: "Expand all" }))
      .not.toBeInTheDocument();
  });

  it("shows a freshly hidden model when switching to the Hidden status tab", async () => {
    await using screen = await render(<MultiSourceSection />);
    await screen.getByRole("switch", { name: "Show Claude Sonnet 5 in the model picker" }).click();
    await screen.getByRole("button", { name: "Hidden", exact: true }).click();
    expect(rowSlugs(screen.container)).toContain("anthropic/claude-sonnet-5");
  });
});

const environmentId = EnvironmentId.make("remote-device");
const codex = ProviderDriverKind.make("codex");
const codexId = ProviderInstanceId.make("codex");
const workId = ProviderInstanceId.make("codex_work");
const oldId = ProviderInstanceId.make("codex_old");
const trialId = ProviderInstanceId.make("codex_trial");

async function setupPanel() {
  await page.viewport(1280, 900);
  state.settings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    providerInstances: {
      // A disabled default slot is never cleaned up.
      [codexId]: { driver: codex, enabled: false },
      [workId]: { driver: codex, enabled: true, displayName: "Work" },
      [oldId]: { driver: codex, enabled: false, displayName: "Old" },
      [trialId]: { driver: codex, enabled: false, displayName: "Trial" },
    },
  };
  state.mutateProviderInstance.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.uninstall.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.confirm.mockReset().mockResolvedValue(false);
  state.openInstance.mockReset();
  await act(async () => appAtomRegistry.set(state.providers, []));
}

function panel(openInstanceId?: ProviderInstanceId) {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <div className="@container/providers">
        <EnvironmentProviderSettings
          environmentId={environmentId}
          environmentLabel="Remote device"
          openInstanceId={openInstanceId}
          onOpenInstance={state.openInstance}
        />
      </div>
    </RegistryContext.Provider>
  );
}

describe("provider instance cleanup", () => {
  it("removes a non-default instance from the list once confirmed", async () => {
    await setupPanel();
    await using _screen = await render(panel());
    await expect
      .element(page.getByRole("button", { name: "Remove Codex instance" }))
      .not.toBeInTheDocument();
    const remove = page.getByRole("button", { name: "Remove Old instance" });
    await userEvent.click(remove);
    expect(state.confirm).toHaveBeenCalledOnce();
    expect(state.mutateProviderInstance).not.toHaveBeenCalled();

    state.confirm.mockResolvedValue(true);
    await userEvent.click(remove);
    await vi.waitFor(() =>
      expect(state.mutateProviderInstance).toHaveBeenCalledExactlyOnceWith({
        operation: "remove",
        instanceId: oldId,
      }),
    );
  });

  it("offers Remove instance at the bottom of an extra instance's editor only", async () => {
    await setupPanel();
    state.confirm.mockResolvedValue(true);
    await using screen = await render(panel(oldId));
    await userEvent.click(page.getByTestId("provider-editor-remove-instance"));
    await vi.waitFor(() =>
      expect(state.mutateProviderInstance).toHaveBeenCalledExactlyOnceWith({
        operation: "remove",
        instanceId: oldId,
      }),
    );
    // The page it was removed from closes.
    await vi.waitFor(() => expect(state.openInstance).toHaveBeenCalledExactlyOnceWith(null));

    await screen.rerender(panel(codexId));
    await expect.element(page.getByRole("heading", { name: "Codex", level: 2 })).toBeVisible();
    await expect
      .element(page.getByTestId("provider-editor-remove-instance"))
      .not.toBeInTheDocument();
  });

  it("cleans up only disabled extra instances", async () => {
    await setupPanel();
    await using _screen = await render(panel());
    const cleanup = page.getByRole("button", { name: "Clean up disabled (2)" });
    await userEvent.click(cleanup);
    expect(state.confirm).toHaveBeenCalledOnce();
    const message = state.confirm.mock.calls[0]![0];
    expect(message).toContain("Remove 2 disabled provider instances?");
    expect(message).toContain("Old");
    expect(message).toContain("Trial");
    expect(message).not.toContain("Work");
    expect(state.mutateProviderInstance).not.toHaveBeenCalled();

    state.confirm.mockResolvedValue(true);
    await userEvent.click(cleanup);
    await vi.waitFor(() => expect(state.mutateProviderInstance).toHaveBeenCalledTimes(2));
    expect(state.mutateProviderInstance.mock.calls.map(([input]) => input)).toEqual([
      { operation: "remove", instanceId: oldId },
      { operation: "remove", instanceId: trialId },
    ]);
  });

  it("renders bundled official icons for local ACP providers with an agentId and falls back without one", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      await page.viewport(1280, 900);
      const acpDriver = ProviderDriverKind.make("acpRegistry");
      const localEntries = [
        ["acpRegistry_grok_build", "Grok Build", "grok-build"],
        ["acpRegistry_kimi_cli", "Kimi CLI", "kimi"],
        ["cursor_cli", "Cursor CLI", "cursor"],
        ["droid", "Factory Droid", "factory-droid"],
        ["acpRegistry_devin", "Devin", "devin"],
        ["acpRegistry_kimi_code", "Kimi Code", "kimi-code"],
      ] as const;
      state.settings = {
        ...DEFAULT_UNIFIED_SETTINGS,
        providerInstances: {
          ...Object.fromEntries(
            localEntries.map(([id, displayName, agentId]) => [
              ProviderInstanceId.make(id),
              {
                driver: acpDriver,
                enabled: true,
                displayName,
                config: {
                  source: "local",
                  agentId,
                  registryIconUrl: `https://cdn.agentclientprotocol.com/registry/v1/latest/${agentId}.svg`,
                  commandPath: `/usr/local/bin/${agentId}`,
                },
              },
            ]),
          ),
          [ProviderInstanceId.make("custom_local_acp")]: {
            driver: acpDriver,
            enabled: true,
            displayName: "Custom Local ACP",
            config: {
              source: "local",
              commandPath: "/usr/local/bin/custom-acp",
            },
          },
        },
      };
      await act(async () => appAtomRegistry.set(state.providers, []));

      await using screen = await render(panel(ProviderInstanceId.make("acpRegistry_grok_build")));

      // 6 list rows + 1 open provider header = 7 bundled official icons; 1 custom row fallback.
      expect(screen.container.querySelectorAll('[data-slot="acp-icon-bundled"]')).toHaveLength(7);
      expect(screen.container.querySelectorAll('[data-slot="acp-icon-fallback"]')).toHaveLength(1);
      // Ignore background primary-environment discovery retries (`/.well-known/t3/environment`) on the shared worker.
      const iconFetches = fetchSpy.mock.calls.filter(([input]) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        return url.includes("cdn.agentclientprotocol.com") || /\.svg(?:[?#]|$)/i.test(url);
      });
      expect(iconFetches).toEqual([]);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
