import "~/index.css";

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import { SecretProviderKind } from "@t3tools/contracts/settings";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import type { ComponentProps } from "react";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const updateSettings = vi.hoisted(() =>
  vi.fn((_patch: unknown, callbacks?: { readonly onSaved?: () => void }) => callbacks?.onSaved?.()),
);
const secretSources = vi.hoisted(() => ({
  current: [] as Array<{
    readonly id: SecretProviderId;
    readonly kind: SecretProviderKind;
    readonly label: string;
  }>,
}));

vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useUpdateEnvironmentSettings: (() => updateSettings) as never,
}));
vi.mock(import("./SecretSourceInput"), async (original) => ({
  ...(await original()),
  useSecretSources: () => secretSources.current,
}));

import { UsageLimitSourceDialog } from "./AddUsageLimitSourceDialog";
import { UsageProviderSettings } from "./UsageProviderSettings";

const savedSources = () =>
  (updateSettings.mock.calls[0]![0] as { usageLimitSources: Record<string, unknown> })
    .usageLimitSources;

const sourceDialog = (props: Partial<ComponentProps<typeof UsageLimitSourceDialog>>) => (
  <UsageLimitSourceDialog
    target={{ kind: "cliproxy", saved: null }}
    onClose={vi.fn()}
    environmentId={EnvironmentId.make("local")}
    environmentLabel="This Mac"
    sources={{}}
    {...props}
  />
);

/** Opens the add dialog for a kind from the section's menu. */
async function openSource(kind: string) {
  await userEvent.click(page.getByRole("button", { name: "Add source" }));
  // An item's name goes on with its description.
  await userEvent.click(page.getByRole("menuitem", { name: kind, exact: false }));
  return page.getByRole("dialog");
}

describe("UsageLimitSourceDialog", () => {
  it("adds the hub when Enter is pressed in a field", async () => {
    updateSettings.mockClear();
    const onClose = vi.fn();
    await using _screen = await render(sourceDialog({ onClose }));

    await userEvent.type(page.getByLabelText("Hub URL"), "https://hub.example.ts.net:8318");
    await userEvent.type(page.getByLabelText("Management key"), "secret-key{Enter}");

    expect(updateSettings).toHaveBeenCalledOnce();
    expect(savedSources()).toEqual({
      "cliproxy-hub.example.ts.net-8318": expect.objectContaining({
        kind: "cliproxy",
        url: "https://hub.example.ts.net:8318",
        managementKey: "secret-key",
      }),
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("adds an OMP local cache source from UsageProviderSettings without a secret", async () => {
    updateSettings.mockClear();
    await using _screen = await render(
      <UsageProviderSettings
        environmentId={EnvironmentId.make("local")}
        environmentLabel="This Mac"
        readOnly={false}
        sources={{}}
      />,
    );

    const dialog = await openSource("OMP local cache");
    await expect.element(dialog.getByLabelText("Database path (optional)")).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Add source" }));

    expect(updateSettings).toHaveBeenCalledOnce();
    expect(savedSources()).toEqual({
      "omp-default": { kind: "omp", url: "omp://default", managementKey: "", enabled: true },
    });
  });

  it("switches to Kimi Code and saves with region and API key", async () => {
    updateSettings.mockClear();
    await using _screen = await render(
      <UsageProviderSettings
        environmentId={EnvironmentId.make("local")}
        environmentLabel="This Mac"
        readOnly={false}
        sources={{}}
      />,
    );

    const dialog = await openSource("OMP local cache");
    await userEvent.click(dialog.getByLabelText("Source type"));
    await userEvent.click(page.getByRole("option", { name: "Kimi Code" }));

    await userEvent.click(dialog.getByRole("button", { name: "Add source" }));
    await expect.element(dialog.getByRole("alert")).toHaveTextContent("Enter the API key.");
    expect(updateSettings).not.toHaveBeenCalled();
    await userEvent.type(dialog.getByLabelText("API key"), "sk-kimi-test");
    await userEvent.type(dialog.getByLabelText("Name (optional)"), "Kimi Work");
    await userEvent.click(dialog.getByRole("button", { name: "Add source" }));

    expect(updateSettings).toHaveBeenCalledOnce();
    const saved = savedSources();
    const [savedId] = Object.keys(saved);
    expect(savedId).toMatch(/^kimi-cn-[a-f0-9-]{32,}$/);
    expect(saved[savedId!]).toEqual({
      kind: "kimi",
      region: "cn",
      label: "Kimi Work",
      url: "https://api.kimi.com/coding/v1/usages",
      managementKey: "sk-kimi-test",
      enabled: true,
    });
  });

  it("switches to Z.ai / BigModel, switches region to China, and saves", async () => {
    updateSettings.mockClear();
    await using _screen = await render(
      <UsageProviderSettings
        environmentId={EnvironmentId.make("local")}
        environmentLabel="This Mac"
        readOnly={false}
        sources={{}}
      />,
    );

    const dialog = await openSource("Z.ai / BigModel");
    await userEvent.click(dialog.getByLabelText("Region"));
    await userEvent.click(page.getByRole("option", { name: "China (open.bigmodel.cn)" }));
    await userEvent.type(dialog.getByLabelText("API key"), "zai-key-123{Enter}");

    expect(updateSettings).toHaveBeenCalledOnce();
    const saved = savedSources();
    const [savedId] = Object.keys(saved);
    expect(savedId).toMatch(/^zai-cn-[a-f0-9-]{32,}$/);
    expect(saved[savedId!]).toEqual({
      kind: "zai",
      region: "cn",
      url: "https://open.bigmodel.cn",
      managementKey: "zai-key-123",
      enabled: true,
    });
  });

  it("resets secret-provider picker and invalid-reference state when switching between secret-bearing source kinds", async () => {
    updateSettings.mockClear();
    secretSources.current = [
      {
        id: SecretProviderId.make("op-personal"),
        kind: SecretProviderKind.make("one_password"),
        label: "1Password",
      },
    ];
    try {
      await using _screen = await render(sourceDialog({ target: { kind: "kimi", saved: null } }));

      const dialog = page.getByRole("dialog");
      // Pick 1Password on Kimi and commit a malformed reference to trigger invalid-reference state.
      await userEvent.click(dialog.getByLabelText("API key source"));
      await userEvent.click(page.getByRole("option", { name: "1Password" }));
      const refInput = dialog.getByLabelText("API key reference");
      await expect.element(refInput).toBeVisible();
      await userEvent.type(refInput, "not-an-op-ref");
      await userEvent.tab();
      await expect.element(refInput).toHaveAttribute("aria-invalid", "true");
      await userEvent.click(dialog.getByRole("button", { name: "Add source" }));
      expect(updateSettings).not.toHaveBeenCalled();

      // Switch directly to HTTP: the secret field must remount back to direct value mode.
      await userEvent.click(dialog.getByLabelText("Source type"));
      await userEvent.click(page.getByRole("option", { name: "HTTP quota source" }));
      await expect.element(dialog.getByLabelText("Bearer token (optional)")).toBeVisible();
      await expect
        .element(dialog.getByLabelText("Bearer token (optional) reference"))
        .not.toBeInTheDocument();

      await userEvent.type(dialog.getByLabelText("Endpoint URL"), "https://quota.test/v1");
      await userEvent.click(dialog.getByRole("button", { name: "Add source" }));
      expect(updateSettings).toHaveBeenCalledOnce();
      expect(savedSources()).toEqual({
        "http-quota.test": {
          kind: "http",
          url: "https://quota.test/v1",
          managementKey: "",
          enabled: true,
        },
      });
    } finally {
      secretSources.current = [];
    }
  });

  it("hides extended and external source kinds when connected to an older server", async () => {
    updateSettings.mockClear();
    await using _screen = await render(
      <UsageProviderSettings
        environmentId={EnvironmentId.make("local")}
        environmentLabel="Older Host"
        readOnly={false}
        supportsExtendedSources={false}
        supportsExternalSources={false}
        sources={{}}
      />,
    );

    const dialog = await openSource("HTTP quota source");
    await expect.element(dialog.getByLabelText("Endpoint URL")).toBeVisible();
    await userEvent.click(dialog.getByLabelText("Source type"));
    await expect.element(page.getByRole("option", { name: "HTTP quota source" })).toBeVisible();
    await expect
      .element(page.getByRole("option", { name: "OMP local cache" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("option", { name: "Kimi Code" })).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("option", { name: "Z.ai / BigModel" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("option", { name: "OpenRouter" })).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("option", { name: "GitHub Copilot" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("option", { name: "Ollama Cloud" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("option", { name: "OpenAI API" })).not.toBeInTheDocument();
  });

  it("hides external source kinds on a Wave-2 server that only supports extended sources", async () => {
    updateSettings.mockClear();
    await using _screen = await render(
      <UsageProviderSettings
        environmentId={EnvironmentId.make("local")}
        environmentLabel="Wave 2 Host"
        readOnly={false}
        supportsExtendedSources
        supportsExternalSources={false}
        sources={{}}
      />,
    );

    const dialog = await openSource("Kimi Code");
    await userEvent.click(dialog.getByLabelText("Source type"));
    await expect.element(page.getByRole("option", { name: "Kimi Code" })).toBeVisible();
    await expect.element(page.getByRole("option", { name: "OpenRouter" })).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("option", { name: "GitHub Copilot" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("option", { name: "Ollama Cloud" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("option", { name: "OpenAI API" })).not.toBeInTheDocument();
  });

  it("adds Ollama Cloud without a secret and OpenRouter/Copilot/OpenAI API with explicit credentials", async () => {
    updateSettings.mockClear();
    await using _screen = await render(
      <UsageProviderSettings
        environmentId={EnvironmentId.make("local")}
        environmentLabel="This Mac"
        readOnly={false}
        sources={{}}
      />,
    );

    const dialog = await openSource("Ollama Cloud");
    await expect.element(dialog.getByLabelText("Signing key path (optional)")).toBeVisible();
    await expect.element(dialog.getByLabelText("API key")).not.toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Add source" }));

    expect(savedSources()).toEqual({
      "ollama-default": {
        kind: "ollama",
        url: "ollama://default",
        managementKey: "",
        enabled: true,
      },
    });

    updateSettings.mockClear();
    await expect.element(dialog).not.toBeInTheDocument();
    await openSource("OpenAI API");
    await expect.element(dialog.getByLabelText("Endpoint URL")).not.toBeInTheDocument();
    await userEvent.type(dialog.getByLabelText("Admin API key"), "sk-admin-test{Enter}");

    expect(updateSettings).toHaveBeenCalledOnce();
    const saved = savedSources();
    const [savedId] = Object.keys(saved);
    expect(savedId).toMatch(/^openaiApi-[a-f0-9-]{32,}$/);
    expect(saved[savedId!]).toEqual({
      kind: "openaiApi",
      url: "https://api.openai.com/v1/organization/costs",
      managementKey: "sk-admin-test",
      enabled: true,
    });
  });

  it("renders saved OMP, Kimi, Z.ai, OpenRouter, Copilot, Ollama, and OpenAI API rows", async () => {
    await using _screen = await render(
      <UsageProviderSettings
        environmentId={EnvironmentId.make("local")}
        environmentLabel="This Mac"
        readOnly={false}
        sources={{
          [UsageLimitSourceId.make("omp-default")]: {
            kind: "omp",
            url: "omp://default",
            managementKey: "",
            enabled: true,
          },
          [UsageLimitSourceId.make("kimi-cn")]: {
            kind: "kimi",
            region: "cn",
            label: "Kimi Personal",
            url: "https://api.kimi.com/coding/v1/usages",
            managementKey: "••••••",
            enabled: true,
          },
          [UsageLimitSourceId.make("zai-global")]: {
            kind: "zai",
            region: "global",
            url: "https://api.z.ai",
            managementKey: "••••••",
            enabled: true,
          },
          [UsageLimitSourceId.make("openrouter-1")]: {
            kind: "openrouter",
            url: "https://openrouter.ai",
            managementKey: "••••••",
            enabled: true,
          },
          [UsageLimitSourceId.make("copilot-1")]: {
            kind: "copilot",
            url: "https://api.github.com/copilot_internal/user",
            managementKey: "••••••",
            enabled: true,
          },
          [UsageLimitSourceId.make("ollama-default")]: {
            kind: "ollama",
            url: "ollama://default",
            managementKey: "",
            enabled: true,
          },
          [UsageLimitSourceId.make("openaiApi-1")]: {
            kind: "openaiApi",
            url: "https://api.openai.com/v1/organization/costs",
            managementKey: "••••••",
            enabled: true,
          },
        }}
      />,
    );

    await expect.element(page.getByText("OMP local cache", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Kimi Personal")).toBeVisible();
    await expect.element(page.getByText("Z.ai / BigModel", { exact: true })).toBeVisible();
    await expect.element(page.getByText("OpenRouter", { exact: true })).toBeVisible();
    await expect.element(page.getByText("GitHub Copilot", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Ollama Cloud", { exact: true })).toBeVisible();
    await expect.element(page.getByText("OpenAI API", { exact: true })).toBeVisible();
  });

  it("renames a saved Kimi account without its key, and asks again once its region moves it", async () => {
    updateSettings.mockClear();
    const id = UsageLimitSourceId.make("kimi-cn-1");
    const source = {
      kind: "kimi",
      region: "cn",
      url: "https://api.kimi.com/coding/v1/usages",
      managementKey: "••••••",
      enabled: false,
    } as const;
    await using _screen = await render(
      sourceDialog({ target: { kind: "kimi", saved: { id, source } }, sources: { [id]: source } }),
    );
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByLabelText("Source type")).not.toBeInTheDocument();
    await userEvent.type(dialog.getByLabelText("Name (optional)"), "Work");
    await userEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(savedSources()).toEqual({ [id]: { ...source, label: "Work" } });

    updateSettings.mockClear();
    await userEvent.click(dialog.getByLabelText("Region"));
    await userEvent.click(page.getByRole("option", { name: "Global (api.kimi.ai)" }));
    await userEvent.click(dialog.getByRole("button", { name: "Save" }));
    await expect.element(dialog.getByRole("alert")).toBeVisible();
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("resets draft state and blocks saving an external source when capabilities downgrade while open", async () => {
    updateSettings.mockClear();
    const target = { kind: "openrouter", saved: null } as const;
    await using screen = await render(sourceDialog({ target }));

    const dialog = page.getByRole("dialog");
    await userEvent.type(dialog.getByLabelText("API key"), "sk-or-temp-secret");

    await screen.rerender(sourceDialog({ target, supportsExternalSources: false }));

    const downgradedDialog = page.getByRole("dialog");
    await expect.element(downgradedDialog.getByLabelText("Endpoint URL")).toBeVisible();
    await expect
      .element(downgradedDialog.getByLabelText("Bearer token (optional)"))
      .toHaveValue("");
    await userEvent.click(downgradedDialog.getByRole("button", { name: "Add source" }));
    await expect.element(downgradedDialog.getByRole("alert")).toBeVisible();
    await userEvent.click(downgradedDialog.getByLabelText("Source type"));
    await expect.element(page.getByRole("option", { name: "OpenRouter" })).not.toBeInTheDocument();
    expect(updateSettings).not.toHaveBeenCalled();
  });
});
