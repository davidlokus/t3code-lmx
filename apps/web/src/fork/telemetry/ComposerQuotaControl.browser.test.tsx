import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useNowMinute } from "../../hooks/useNowMinute";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { ComposerQuotaControl } from "./ComposerQuotaControl";

const state = vi.hoisted(() => ({
  providers: new Map<unknown, ReadonlyArray<unknown>>(),
  refreshCalls: [] as unknown[],
  settleRefresh: null as (() => void) | null,
}));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentProviders: (() => state.providers) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useServerConfigs: (() => new Map()) as never,
}));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() => (value: unknown) => {
    state.refreshCalls.push(value);
    return new Promise((resolve) => {
      state.settleRefresh = () => resolve(AsyncResult.success({ providers: [] }));
    });
  }) as never,
}));
vi.mock("../../hooks/useNowMinute", { spy: true });
vi.mock("../../state/server", { spy: true });

const ENV_ID = EnvironmentId.make("env-quota");
const INSTANCE_ID = ProviderInstanceId.make("antigravity");
const NOW_MINUTE = "2026-12-03T17:21";
const NOW = Date.parse(`${NOW_MINUTE}:00Z`);
const HOUR = 3_600_000;
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

const EMPTY_SETTINGS_ATOM = Atom.make(null).pipe(Atom.keepAlive);
const ALLOW_ATOM = Atom.make(true).pipe(Atom.keepAlive);

// The windows the server builds from `agy usage --json`.
const antigravityLimits: ServerProviderUsageLimits = {
  checkedAt: iso(0),
  windows: [
    {
      id: "3p-5h",
      kind: "session",
      label: "Claude/GPT 5h",
      usedPercent: 0,
      windowDurationMins: 300,
      scopeLabel: "Claude and GPT models",
    },
    {
      id: "gemini-5h",
      kind: "session",
      label: "Gemini 5h",
      usedPercent: 3.87,
      windowDurationMins: 300,
      scopeLabel: "Gemini Models",
      resetsAt: iso(3 * HOUR + 42 * 60_000),
    },
    {
      id: "3p-weekly",
      kind: "weekly",
      label: "Claude/GPT weekly",
      usedPercent: 0,
      windowDurationMins: 10080,
      scopeLabel: "Claude and GPT models",
    },
    {
      id: "gemini-weekly",
      kind: "weekly",
      label: "Gemini weekly",
      usedPercent: 8.18,
      windowDurationMins: 10080,
      scopeLabel: "Gemini Models",
      resetsAt: iso(4 * 24 * HOUR + 19 * HOUR + 10 * 60_000),
    },
  ],
};

function antigravity(usageLimits: ServerProviderUsageLimits | undefined): ServerProvider {
  return {
    instanceId: INSTANCE_ID,
    driver: ProviderDriverKind.make("antigravity"),
    displayName: "Antigravity",
    status: "ready",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    checkedAt: iso(0),
    version: "1.5.23",
    models: [],
    slashCommands: [],
    skills: [],
    ...(usageLimits ? { usageLimits } : {}),
  };
}

function setup(provider: ServerProvider): Disposable {
  state.providers = new Map([[ENV_ID, [provider]]]);
  state.refreshCalls = [];
  state.settleRefresh = null;
  vi.mocked(useNowMinute).mockReturnValue(NOW_MINUTE);
  vi.mocked(serverEnvironment.settingsValueAtom).mockReturnValue(EMPTY_SETTINGS_ATOM as never);
  vi.mocked(serverEnvironment.refreshProviders.permissionAtom).mockReturnValue(ALLOW_ATOM as never);
  return {
    [Symbol.dispose]: () => {
      state.providers = new Map();
      state.settleRefresh?.();
    },
  };
}

function ui(props: { readonly model?: string; readonly hidden?: boolean } = {}) {
  return (
    <AppAtomRegistryProvider>
      <ComposerQuotaControl
        environmentId={ENV_ID}
        providerInstanceId={INSTANCE_ID}
        model={props.model ?? "gemini-4-carbon"}
        {...(props.hidden === undefined ? {} : { hidden: props.hidden })}
      />
    </AppAtomRegistryProvider>
  );
}

describe("ComposerQuotaControl", () => {
  it("shows both rings for the model's pool and breaks every pool down in the card", async () => {
    using _env = setup(antigravity(antigravityLimits));
    await using screen = await render(ui());

    const trigger = screen.getByTestId("composer-quota-trigger");
    await expect.element(trigger).toBeVisible();
    await expect.element(trigger).toHaveAttribute("data-mode", "dual");
    await expect
      .element(screen.getByTestId("composer-quota-readout"))
      .toHaveTextContent("96% / 92%");
    await expect.element(screen.getByTestId("composer-quota-dual-ring")).toBeInTheDocument();

    await userEvent.click(trigger);
    const popover = page.getByTestId("composer-quota-popover");
    await expect.element(popover).toBeVisible();
    await expect.element(popover).toMatchTextContent(/Account quota/);

    const groups = page.getByTestId("composer-quota-group");
    await expect.element(groups.nth(0)).toHaveAttribute("data-active", "true");
    await expect.element(groups.nth(0)).toMatchTextContent(/Gemini/);
    await expect.element(groups.nth(1)).toHaveAttribute("data-active", "false");
    await expect.element(groups.nth(1)).toMatchTextContent(/Claude\/GPT/);

    const rows = page.getByTestId("composer-quota-row");
    await expect.element(rows.nth(0)).toMatchTextContent(/^5h3h 42m96%$/);
    await expect.element(rows.nth(1)).toMatchTextContent(/^Weekly4d 19h92%$/);
    // Idle Claude/GPT buckets show no reset countdown.
    await expect.element(rows.nth(2)).toMatchTextContent(/^5h100%$/);

    const fills = page.getByTestId("composer-quota-fill");
    expect(fills.nth(0).element().className).toContain("bg-info");
    expect(fills.nth(0).element().className).not.toContain("bg-info/55");
    expect(fills.nth(2).element().className).toContain("bg-info/55");
    expect(fills.nth(0).element().getAttribute("style")).toContain("width: 96%");

    const text = popover.element().textContent ?? "";
    expect(text).not.toContain("·");
    expect(popover.element().querySelector("[title]")).toBeNull();
    expect(trigger.element().textContent ?? "").not.toContain("·");
  });

  it("marks the Claude/GPT pool active for a Claude model", async () => {
    using _env = setup(antigravity(antigravityLimits));
    await using screen = await render(ui({ model: "claude-opus-5-5" }));
    await expect
      .element(screen.getByTestId("composer-quota-readout"))
      .toHaveTextContent("100% / 100%");
    await userEvent.click(screen.getByTestId("composer-quota-trigger"));
    const groups = page.getByTestId("composer-quota-group");
    await expect.element(groups.nth(0)).toHaveAttribute("data-active", "false");
    await expect.element(groups.nth(1)).toHaveAttribute("data-active", "true");
  });

  it("shows a single ring with the warning tone when only one window is reported", async () => {
    using _env = setup(
      antigravity({
        checkedAt: iso(0),
        windows: [
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Gemini weekly",
            usedPercent: 91.6,
            windowDurationMins: 10080,
          },
        ],
      }),
    );
    await using screen = await render(ui());
    const trigger = screen.getByTestId("composer-quota-trigger");
    await expect.element(trigger).toHaveAttribute("data-mode", "single");
    await expect.element(trigger).toHaveAttribute("data-tone", "error");
    await expect.element(screen.getByTestId("composer-quota-single-ring")).toBeInTheDocument();
    await expect.element(screen.getByTestId("composer-quota-readout")).toHaveTextContent("8%");
    await userEvent.click(trigger);
    expect(page.getByTestId("composer-quota-percent").element().className).toContain(
      "text-error-foreground",
    );
  });

  it("renders nothing without usable quota", async () => {
    using _env = setup(
      antigravity({ checkedAt: iso(0), windows: [], unavailable: { reason: "unsupported" } }),
    );
    await using screen = await render(ui());
    expect(screen.container.querySelector("[data-testid='composer-quota-trigger']")).toBeNull();
  });

  it("refreshes this instance's quota and waits out a cooldown", async () => {
    using _env = setup(antigravity(antigravityLimits));
    await using screen = await render(ui());
    await userEvent.click(screen.getByTestId("composer-quota-trigger"));
    const refresh = page.getByTestId("composer-quota-refresh");
    await expect.element(refresh).toBeEnabled();

    await userEvent.click(refresh);
    expect(state.refreshCalls).toEqual([
      { environmentId: ENV_ID, input: { limitsOnly: true, instanceId: INSTANCE_ID } },
    ]);
    await expect.element(refresh).toHaveAttribute("data-refreshing", "true");
    await expect.element(refresh).toBeDisabled();

    state.settleRefresh?.();
    await expect.element(refresh).toHaveAttribute("data-refreshing", "false");
    // Still cooling down, so a second click cannot start another `agy usage` run.
    await expect.element(refresh).toBeDisabled();
    await expect.element(refresh, { timeout: 5_000 }).toBeEnabled();
  });

  it("links to the usage page and closes the card", async () => {
    using _env = setup(antigravity(antigravityLimits));
    await using screen = await render(ui());
    await userEvent.click(screen.getByTestId("composer-quota-trigger"));
    const link = page.getByTestId("composer-quota-view-all");
    await expect.element(link).toHaveAttribute("href", "/usage");
    await expect.element(link).toMatchTextContent(/View accounts & quota/);
    await userEvent.click(link);
    await expect.element(page.getByTestId("composer-quota-popover")).not.toBeInTheDocument();
  });

  it("closes the card when the composer hides it", async () => {
    using _env = setup(antigravity(antigravityLimits));
    await using screen = await render(ui());
    await userEvent.click(screen.getByTestId("composer-quota-trigger"));
    await expect.element(page.getByTestId("composer-quota-popover")).toBeVisible();
    await screen.rerender(ui({ hidden: true }));
    await expect.element(page.getByTestId("composer-quota-popover")).not.toBeInTheDocument();
  });
});
