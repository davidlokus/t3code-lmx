import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  composerQuotaTone,
  formatComposerQuotaReset,
  resolveComposerQuota,
} from "./composerQuota.logic";

const NOW = Date.parse("2026-12-03T17:21:00.000Z");
const HOUR = 3_600_000;
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

function provider(
  driver: string,
  instanceId: string,
  usageLimits: ServerProviderUsageLimits | undefined,
  displayName?: string,
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    ...(displayName ? { displayName } : {}),
    status: "ready",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    checkedAt: iso(0),
    version: "1.0.0",
    models: [],
    slashCommands: [],
    skills: [],
    ...(usageLimits ? { usageLimits } : {}),
  };
}

function window(
  id: string,
  kind: ServerProviderUsageWindow["kind"],
  usedPercent: number,
  extra: Partial<ServerProviderUsageWindow> = {},
): ServerProviderUsageWindow {
  return {
    id,
    kind,
    label: id,
    usedPercent,
    ...(kind === "session" ? { windowDurationMins: 300 } : {}),
    ...(kind === "weekly" ? { windowDurationMins: 10080 } : {}),
    ...extra,
  };
}

// The shape `agy usage --json` produces on the server (see antigravityUsageLimits.ts).
const antigravityLimits: ServerProviderUsageLimits = {
  checkedAt: iso(0),
  windows: [
    window("3p-5h", "session", 0, { label: "Claude/GPT 5h", scopeLabel: "Claude and GPT models" }),
    window("gemini-5h", "session", 3.87, {
      label: "Gemini 5h",
      scopeLabel: "Gemini Models",
      resetsAt: iso(3 * HOUR + 42 * 60_000),
    }),
    window("3p-weekly", "weekly", 0, {
      label: "Claude/GPT weekly",
      scopeLabel: "Claude and GPT models",
    }),
    window("gemini-weekly", "weekly", 8.18, {
      label: "Gemini weekly",
      scopeLabel: "Gemini Models",
      resetsAt: iso(4 * 24 * HOUR + 19 * HOUR + 10 * 60_000),
    }),
  ],
};

const agy = provider("antigravity", "antigravity", antigravityLimits, "Antigravity");

function resolve(
  providers: readonly ServerProvider[],
  instanceId: string,
  model: string | null | undefined,
) {
  return resolveComposerQuota({
    providerInstanceId: ProviderInstanceId.make(instanceId),
    model,
    providers,
    sources: [],
    nowMs: NOW,
  });
}

describe("resolveComposerQuota", () => {
  it("groups Antigravity windows by pool with 5h before weekly and marks the model's pool", () => {
    const state = resolve([agy], "antigravity", "gemini-4-carbon");
    expect(
      state?.groups.map((group) => ({
        key: group.key,
        label: group.label,
        isActive: group.isActive,
        rows: group.rows.map((row) => [row.windowKey, row.remainingPercent]),
      })),
    ).toEqual([
      {
        key: "gemini",
        label: "Gemini",
        isActive: true,
        rows: [
          ["5h", 96],
          ["weekly", 92],
        ],
      },
      {
        key: "claude-gpt",
        label: "Claude/GPT",
        isActive: false,
        rows: [
          ["5h", 100],
          ["weekly", 100],
        ],
      },
    ]);
    expect(state?.trigger).toEqual({
      mode: "dual",
      fiveHPercent: 96,
      weeklyPercent: 92,
      tone: "normal",
    });
    expect(state?.groups[0]?.rows[0]?.resetsAtMs).toBe(NOW + 3 * HOUR + 42 * 60_000);
    // An idle bucket has no reset to show.
    expect(state?.groups[1]?.rows.map((row) => row.resetsAtMs)).toEqual([null, null]);
  });

  it("follows the selected model to the Claude/GPT pool", () => {
    const state = resolve([agy], "antigravity", "claude-opus-5-5");
    expect(state?.groups.map((group) => [group.key, group.isActive])).toEqual([
      ["gemini", false],
      ["claude-gpt", true],
    ]);
    expect(state?.trigger).toMatchObject({ mode: "dual", fiveHPercent: 100, weeklyPercent: 100 });
  });

  it("uses a dedicated Argon pool only when the account reports one", () => {
    const withArgon = provider("antigravity", "antigravity", {
      checkedAt: iso(0),
      windows: [
        ...antigravityLimits.windows,
        window("gemini-argon-5h", "session", 80, { scopeLabel: "Argon Models" }),
      ],
    });
    expect(
      resolve([withArgon], "antigravity", "gemini-pro-orchestrator-argon")?.groups.map((group) => [
        group.key,
        group.isActive,
      ]),
    ).toEqual([
      ["gemini", false],
      ["argon", true],
      ["claude-gpt", false],
    ]);
    // agy 1.5.23 bills the Argon orchestrator to the Gemini pool.
    expect(
      resolve([agy], "antigravity", "gemini-pro-orchestrator-argon")?.groups.find(
        (group) => group.isActive,
      )?.key,
    ).toBe("gemini");
  });

  it("falls back to the first pool for an unrecognized model and labels unknown pools by scope", () => {
    const state = resolve(
      [
        provider("antigravity", "antigravity", {
          checkedAt: iso(0),
          windows: [
            ...antigravityLimits.windows,
            window("xenon-weekly", "weekly", 50, { scopeLabel: "Xenon Models" }),
          ],
        }),
      ],
      "antigravity",
      "mystery-model",
    );
    expect(state?.groups.map((group) => [group.label, group.isActive])).toEqual([
      ["Gemini", false],
      ["Claude/GPT", false],
      ["Xenon", false],
    ]);
    expect(state?.trigger).toMatchObject({ mode: "dual", fiveHPercent: 96 });
  });

  it("shows a single window as a single ring with its own label", () => {
    const state = resolve(
      [
        provider("antigravity", "antigravity", {
          checkedAt: iso(0),
          windows: [window("gemini-weekly", "weekly", 91.6, { label: "Gemini weekly" })],
        }),
      ],
      "antigravity",
      "gemini-4-neon",
    );
    expect(state?.trigger).toEqual({
      mode: "single",
      percent: 8,
      windowKey: "weekly",
      windowLabel: "Gemini weekly",
      tone: "error",
    });
  });

  it("puts another provider's windows in one pool in canonical order", () => {
    const codex = provider(
      "codex",
      "codex-work",
      {
        checkedAt: iso(0),
        windows: [
          window("individual", "monthly", 40, { label: "Monthly credit limit" }),
          window("secondary", "weekly", 70, { label: "Weekly" }),
          window("primary", "session", 80, { label: "Session" }),
        ],
      },
      "Codex Work",
    );
    const state = resolve([codex, agy], "codex-work", "gpt-6.2-sol");
    expect(state?.groups).toHaveLength(1);
    expect(state?.groups[0]).toMatchObject({
      key: "provider",
      label: "Codex Work",
      isActive: true,
    });
    expect(state?.groups[0]?.rows.map((row) => [row.windowKey, row.remainingPercent])).toEqual([
      ["5h", 20],
      ["weekly", 30],
      ["monthly", 60],
    ]);
    expect(state?.trigger).toEqual({
      mode: "dual",
      fiveHPercent: 20,
      weeklyPercent: 30,
      tone: "warning",
    });
  });

  it("names a session of another length Session and leaves out other models' windows", () => {
    const claude = provider("claudeAgent", "claude", {
      checkedAt: iso(0),
      windows: [
        window("session", "session", 10, { windowDurationMins: 120, label: "Session" }),
        window("opus-weekly", "weekly", 90, { modelIds: ["claude-opus-5-5"], label: "Opus" }),
      ],
    });
    expect(
      resolve([claude], "claude", "claude-sonnet-5-5")?.groups[0]?.rows.map((row) => row.windowKey),
    ).toEqual(["session"]);
    expect(resolve([claude], "claude", "claude-opus-5-5")?.trigger).toMatchObject({
      mode: "dual",
      fiveHPercent: 90,
      weeklyPercent: 10,
      tone: "warning",
    });
  });

  it("keeps last good windows after a failed read but hides unusable reports", () => {
    const stale = provider("antigravity", "antigravity", {
      ...antigravityLimits,
      unavailable: { reason: "probeFailed" },
    });
    expect(resolve([stale], "antigravity", "gemini-4-neon")?.trigger.mode).toBe("dual");
    for (const usageLimits of [
      undefined,
      { checkedAt: iso(0), windows: [], unavailable: { reason: "probeFailed" as const } },
      { checkedAt: iso(0), windows: [], unavailable: { reason: "unsupported" as const } },
      { ...antigravityLimits, needsUsageAccess: true as const },
    ]) {
      expect(
        resolve([provider("antigravity", "antigravity", usageLimits)], "antigravity", null),
      ).toBeNull();
    }
    expect(resolve([agy], "missing", "gemini-4-neon")).toBeNull();
    expect(
      resolveComposerQuota({
        providerInstanceId: null,
        model: null,
        providers: [agy],
        sources: [],
        nowMs: NOW,
      }),
    ).toBeNull();
  });
});

describe("composerQuotaTone", () => {
  it("warns under 25% and errors under 10%", () => {
    expect([0, 9, 10, 24, 25, 100].map(composerQuotaTone)).toEqual([
      "error",
      "error",
      "warning",
      "warning",
      "normal",
      "normal",
    ]);
  });
});

describe("formatComposerQuotaReset", () => {
  it("formats a compact countdown and hides missing or past resets", () => {
    expect(formatComposerQuotaReset(NOW + 3 * HOUR + 42 * 60_000, NOW)).toBe("3h 42m");
    expect(formatComposerQuotaReset(NOW + 4 * 24 * HOUR + 19 * HOUR + 5 * 60_000, NOW)).toBe(
      "4d 19h",
    );
    expect(formatComposerQuotaReset(null, NOW)).toBeNull();
    expect(formatComposerQuotaReset(NOW, NOW)).toBeNull();
    expect(formatComposerQuotaReset(NOW - 1, NOW)).toBeNull();
    expect(formatComposerQuotaReset(Number.NaN, NOW)).toBeNull();
  });
});
