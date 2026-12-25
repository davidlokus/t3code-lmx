import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";

import type { ProvidersEnvironment } from "./providersMatrix.ts";
import {
  OLLAMA_DEFAULT_SOURCE_URL,
  OMP_DEFAULT_SOURCE_URL,
  buildUsageSourceRows,
  defaultUsageLimitSourceRegion,
  defaultUsageLimitSourceUrl,
  displayUsageLimitSourceTarget,
  removeUsageSource,
  saveUsageSource,
  usageSourceForm,
  usageSourceId,
  usageSourceView,
} from "./usageSources.ts";

describe("adding usage limit sources", () => {
  it.each([["http://proxy.test:8318/hub-a", "http://proxy.test:8318/hub-b"]])(
    "retains saved configurations for %s and %s",
    (firstUrl, secondUrl) => {
      let settings: ServerSettings = DEFAULT_SERVER_SETTINGS;
      const sources = [
        [firstUrl, "First hub", "first-key"],
        [secondUrl, "Second hub", "second-key"],
        [`${secondUrl}/extra`, "Third hub", "third-key"],
      ] as const;
      for (const [url, label, managementKey] of sources) {
        const id = usageSourceId(url, settings.usageLimitSources);
        settings = applyServerSettingsPatch(settings, {
          usageLimitSources: {
            [id]: { kind: "cliproxy", url, label, managementKey, enabled: true },
          },
        });
      }
      expect(Object.values(settings.usageLimitSources)).toEqual(
        sources.map(([url, label, managementKey]) => ({
          kind: "cliproxy",
          url,
          label,
          managementKey,
          enabled: true,
        })),
      );
    },
  );

  it("assigns distinct non-reusable IDs for concurrent and repeated Kimi/Z.ai additions", () => {
    let settings: ServerSettings = DEFAULT_SERVER_SETTINGS;
    const kimiUrl = defaultUsageLimitSourceUrl("kimi", "cn");
    // Two tabs reading the same empty snapshot allocate non-colliding IDs.
    const concurrentA = usageSourceId(kimiUrl, settings.usageLimitSources, "kimi", "cn");
    const concurrentB = usageSourceId(kimiUrl, settings.usageLimitSources, "kimi", "cn");
    expect(concurrentA).toMatch(/^kimi-cn-[a-f0-9-]{32,}$/);
    expect(concurrentB).toMatch(/^kimi-cn-[a-f0-9-]{32,}$/);
    expect(concurrentA).not.toBe(concurrentB);

    settings = applyServerSettingsPatch(settings, {
      usageLimitSources: {
        [concurrentA]: {
          kind: "kimi",
          region: "cn",
          url: kimiUrl,
          label: "Kimi Personal",
          managementKey: "k1",
          enabled: true,
        },
      },
    });
    const nextKimiId = usageSourceId(kimiUrl, settings.usageLimitSources, "kimi", "cn");
    expect(nextKimiId).toMatch(/^kimi-cn-[a-f0-9-]{32,}$/);
    expect(nextKimiId).not.toBe(concurrentA);

    const zaiUrl = defaultUsageLimitSourceUrl("zai", "global");
    expect(usageSourceId(zaiUrl, settings.usageLimitSources, "zai", "global")).toMatch(
      /^zai-global-[a-f0-9-]{32,}$/,
    );
  });

  it("deduplicates default OMP cache path and resolves display targets", () => {
    let settings: ServerSettings = DEFAULT_SERVER_SETTINGS;
    const firstId = usageSourceId(OMP_DEFAULT_SOURCE_URL, settings.usageLimitSources, "omp");
    settings = applyServerSettingsPatch(settings, {
      usageLimitSources: {
        [firstId]: {
          kind: "omp",
          url: OMP_DEFAULT_SOURCE_URL,
          managementKey: "",
          enabled: true,
        },
      },
    });
    expect(firstId).toBe("omp-default");
    expect(usageSourceId(OMP_DEFAULT_SOURCE_URL, settings.usageLimitSources, "omp")).toBe(
      "omp-default",
    );
    expect(defaultUsageLimitSourceRegion("kimi")).toBe("cn");
    expect(defaultUsageLimitSourceRegion("zai")).toBe("global");
    expect(displayUsageLimitSourceTarget({ kind: "omp", url: OMP_DEFAULT_SOURCE_URL })).toBe(
      "~/.omp/agent/agent.db",
    );
    expect(
      displayUsageLimitSourceTarget({
        kind: "kimi",
        region: "global",
        url: "https://api.kimi.ai/coding/v1/usages",
      }),
    ).toBe("api.kimi.ai");
    expect(
      displayUsageLimitSourceTarget({
        kind: "zai",
        region: "cn",
        url: "https://open.bigmodel.cn",
      }),
    ).toBe("open.bigmodel.cn");
  });

  it("allocates non-reusable IDs for OpenRouter/Copilot/OpenAI API and deduplicates Ollama default key path", () => {
    let settings: ServerSettings = DEFAULT_SERVER_SETTINGS;
    for (const kind of ["openrouter", "copilot", "openaiApi"] as const) {
      const url = defaultUsageLimitSourceUrl(kind);
      const first = usageSourceId(url, settings.usageLimitSources, kind);
      const second = usageSourceId(url, settings.usageLimitSources, kind);
      expect(first).toMatch(new RegExp(`^${kind}-[a-f0-9-]{32,}$`));
      expect(second).toMatch(new RegExp(`^${kind}-[a-f0-9-]{32,}$`));
      expect(first).not.toBe(second);
    }

    const ollamaId = usageSourceId(OLLAMA_DEFAULT_SOURCE_URL, settings.usageLimitSources, "ollama");
    expect(ollamaId).toBe("ollama-default");
    settings = applyServerSettingsPatch(settings, {
      usageLimitSources: {
        [ollamaId]: {
          kind: "ollama",
          url: OLLAMA_DEFAULT_SOURCE_URL,
          managementKey: "",
          enabled: true,
        },
      },
    });
    expect(usageSourceId(OLLAMA_DEFAULT_SOURCE_URL, settings.usageLimitSources, "ollama")).toBe(
      "ollama-default",
    );
    expect(displayUsageLimitSourceTarget({ kind: "ollama", url: OLLAMA_DEFAULT_SOURCE_URL })).toBe(
      "~/.ollama/id_ed25519",
    );
    expect(
      displayUsageLimitSourceTarget({ kind: "openrouter", url: "https://openrouter.ai" }),
    ).toBe("openrouter.ai");
    expect(
      displayUsageLimitSourceTarget({
        kind: "copilot",
        url: "https://api.github.com/copilot_internal/user",
      }),
    ).toBe("api.github.com");
    expect(
      displayUsageLimitSourceTarget({
        kind: "openaiApi",
        url: "https://api.openai.com/v1/organization/costs",
      }),
    ).toBe("api.openai.com");
  });

  it("lists accounts that share a fixed endpoint apart, so removing one keeps the other", async () => {
    const url = defaultUsageLimitSourceUrl("openrouter");
    const [personal, work] = [
      usageSourceId(url, {}, "openrouter"),
      usageSourceId(url, {}, "openrouter"),
    ];
    const environment = {
      environmentId: EnvironmentId.make("environment-a"),
      online: true,
      config: {
        settings: {
          usageLimitSources: {
            [personal]: {
              kind: "openrouter",
              url,
              label: "Personal",
              managementKey: "",
              enabled: true,
            },
            [work]: { kind: "openrouter", url, managementKey: "", enabled: true },
          },
        },
      },
    } as unknown as ProvidersEnvironment;

    const rows = buildUsageSourceRows([environment]);
    expect(rows.map((row) => row.name).toSorted()).toEqual(["Personal", "openrouter.ai"]);
    const removed: unknown[] = [];
    await removeUsageSource(
      rows.find((row) => row.name === "Personal")!.cells,
      async (_, patch) => {
        removed.push(patch.usageLimitSources);
        return AsyncResult.success(undefined);
      },
    );
    expect(removed).toEqual([{ [personal]: null }]);
  });

  it("falls back to crypto.getRandomValues hex entropy when crypto.randomUUID is unavailable", () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    const realCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      value: {
        getRandomValues: realCrypto.getRandomValues.bind(realCrypto),
      },
    });
    try {
      const id = usageSourceId("https://openrouter.ai", {}, "openrouter");
      expect(id).toMatch(/^openrouter-[a-f0-9]{32}$/);
    } finally {
      if (descriptor) {
        Object.defineProperty(globalThis, "crypto", descriptor);
      }
    }
  });
});

describe("editing a usage limit source", () => {
  const url = "https://hub.test";
  const environment = (id: string, managementKey: string, enabled: boolean) =>
    ({
      environmentId: EnvironmentId.make(id),
      label: id,
      machine: "laptop",
      online: true,
      canManage: true,
      canWriteSettings: true,
      providers: [],
      config: {
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          usageLimitSources: { [`${id}-hub`]: { kind: "http", url, managementKey, enabled } },
        },
      },
    }) as unknown as ProvidersEnvironment;
  const environments = [environment("a", "marker-a", false), environment("b", "marker-b", true)];
  const [row] = buildUsageSourceRows(environments);

  it.each([
    { patch: { label: "Work" }, keys: ["marker-a", "marker-b"], asksAgain: false },
    { patch: { url: "https://other.test" }, keys: ["", ""], asksAgain: true },
  ])("keeps each environment's own key and switch: $patch", async ({ patch, keys, asksAgain }) => {
    const form = { ...usageSourceForm(environments, row!), ...patch };
    const view = usageSourceView(form, environments);
    expect(view.keyNote !== null).toBe(asksAgain);
    const written: unknown[] = [];
    await saveUsageSource(
      view.targets.chosen,
      form,
      view.source!,
      (id) =>
        environments.find(({ environmentId }) => environmentId === id)?.config?.settings
          .usageLimitSources,
      async (_, { usageLimitSources }) => {
        written.push(usageLimitSources);
        return AsyncResult.success(null);
      },
    );
    const saved = { kind: "http", url, ...patch };
    expect(written).toEqual([
      { "a-hub": { ...saved, managementKey: keys[0], enabled: false } },
      { "b-hub": { ...saved, managementKey: keys[1], enabled: true } },
    ]);
  });

  // fork: these have no web address to check, and a row shows their target instead of the saved URL.
  it.each([
    { kind: "omp", url: OMP_DEFAULT_SOURCE_URL, managementKey: "" },
    { kind: "kimi", url: defaultUsageLimitSourceUrl("kimi", "global"), managementKey: "marker" },
    { kind: "openrouter", url: defaultUsageLimitSourceUrl("openrouter"), managementKey: "marker" },
  ] as const)("renames a $kind source without changing what it reads", async (held) => {
    const source = { ...held, ...(held.kind === "kimi" ? { region: "global" as const } : {}) };
    const base = environment("a", "", true);
    const other = { ...source, label: "Other account" };
    const usageLimitSources = {
      [UsageLimitSourceId.make("first")]: { ...source, enabled: true },
      ...(held.kind === "omp"
        ? {}
        : { [UsageLimitSourceId.make("second")]: { ...other, enabled: true } }),
    };
    const only = {
      ...base,
      config: { ...base.config, settings: { ...DEFAULT_SERVER_SETTINGS, usageLimitSources } },
    } as unknown as ProvidersEnvironment;
    const edited = buildUsageSourceRows([only]).find(({ cells }) => cells[0]!.id === "first")!;
    const form = { ...usageSourceForm([only], edited), label: "Work" };
    const view = usageSourceView(form, [only]);
    expect([...view.problems]).toEqual([]);
    const written: unknown[] = [];
    await saveUsageSource(
      view.targets.chosen,
      form,
      view.source!,
      () => usageLimitSources,
      async (_, patch) => {
        written.push(patch.usageLimitSources);
        return AsyncResult.success(null);
      },
    );
    expect(written).toEqual([{ first: { ...source, label: "Work", enabled: true } }]);
  });
});
