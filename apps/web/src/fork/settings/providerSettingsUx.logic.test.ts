import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  findRemovableDisabledInstances,
  formatModelSlugInGroup,
  groupModelsBySource,
  matchesModelFilters,
  nextHiddenModelsForScopedBulkToggle,
  resolveExpandedSourceGroups,
  resolveModelSourceGroup,
} from "./providerSettingsUx.logic";

const model = (slug: string, extra: { subProvider?: string; isCustom?: boolean } = {}) => ({
  slug,
  name: slug,
  isCustom: extra.isCustom ?? false,
  ...(extra.subProvider === undefined ? {} : { subProvider: extra.subProvider }),
});

describe("resolveModelSourceGroup", () => {
  it("puts provider aliases in the default group", () => {
    expect(resolveModelSourceGroup(model("default"))).toEqual({
      key: "default",
      kind: "default",
      rawLabel: null,
    });
    expect(resolveModelSourceGroup(model("auto", { subProvider: "cursor" })).key).toBe("default");
  });

  it("prefers the reported subProvider over the slug prefix", () => {
    expect(
      resolveModelSourceGroup(model("deepseek/deepseek-v4", { subProvider: " CommandCode " })),
    ).toEqual({ key: "commandcode", kind: "provider", rawLabel: "CommandCode" });
  });

  it("falls back to the first slug segment", () => {
    expect(resolveModelSourceGroup(model("commandcode/deepseek/deepseek-v4-flash"))).toEqual({
      key: "commandcode",
      kind: "provider",
      rawLabel: "commandcode",
    });
    expect(resolveModelSourceGroup(model("/leading-slash")).kind).toBe("other");
  });

  it("separates unprefixed custom models from unprefixed built-in models", () => {
    expect(resolveModelSourceGroup(model("my-model", { isCustom: true })).kind).toBe("custom");
    expect(resolveModelSourceGroup(model("claude-opus-5-5")).kind).toBe("other");
  });
});

describe("formatModelSlugInGroup", () => {
  it("drops only a matching source prefix", () => {
    const commandcode = resolveModelSourceGroup(model("commandcode/deepseek/deepseek-v4-flash"));
    expect(formatModelSlugInGroup("commandcode/deepseek/deepseek-v4-flash", commandcode)).toBe(
      "deepseek/deepseek-v4-flash",
    );
    expect(
      formatModelSlugInGroup(
        "Anthropic/claude-opus-5-5",
        resolveModelSourceGroup(model("anthropic/x")),
      ),
    ).toBe("claude-opus-5-5");
    expect(formatModelSlugInGroup("openai/gpt-6", commandcode)).toBe("openai/gpt-6");
    expect(
      formatModelSlugInGroup("my-model", resolveModelSourceGroup(model("x", { isCustom: true }))),
    ).toBe("my-model");
  });
});

describe("matchesModelFilters", () => {
  const filters = {
    statusFilter: "all" as const,
    sourceFilter: null,
    query: "",
    hiddenModelSet: new Set(["anthropic/hidden"]),
    favoriteModelSet: new Set(["anthropic/fav"]),
  };

  it("filters by status, treating custom models as always enabled", () => {
    const hidden = model("anthropic/hidden");
    const custom = model("anthropic/hidden", { isCustom: true });
    expect(matchesModelFilters(hidden, { ...filters, statusFilter: "enabled" })).toBe(false);
    expect(matchesModelFilters(hidden, { ...filters, statusFilter: "hidden" })).toBe(true);
    expect(matchesModelFilters(custom, { ...filters, statusFilter: "enabled" })).toBe(true);
    expect(matchesModelFilters(custom, { ...filters, statusFilter: "hidden" })).toBe(false);
    expect(
      matchesModelFilters(model("anthropic/fav"), { ...filters, statusFilter: "favorites" }),
    ).toBe(true);
    expect(matchesModelFilters(hidden, { ...filters, statusFilter: "favorites" })).toBe(false);
  });

  it("filters by source key and matches the query against the subProvider", () => {
    const routed = model("deepseek-v4", { subProvider: "CommandCode" });
    expect(matchesModelFilters(routed, { ...filters, sourceFilter: "commandcode" })).toBe(true);
    expect(matchesModelFilters(routed, { ...filters, sourceFilter: "anthropic" })).toBe(false);
    expect(matchesModelFilters(routed, { ...filters, query: "commandc" })).toBe(true);
    expect(matchesModelFilters(routed, { ...filters, query: "openai" })).toBe(false);
  });
});

describe("groupModelsBySource", () => {
  const listed = [
    model("default"),
    model("openrouter/a"),
    model("openrouter/b"),
    model("commandcode/x"),
    model("commandcode/y"),
    model("anthropic/opus"),
    model("anthropic/sonnet"),
    model("mine", { isCustom: true }),
  ];
  const hiddenModelSet = new Set(["commandcode/x", "commandcode/y", "openrouter/b"]);

  it("orders default first, then groups with enabled models, then all-hidden groups", () => {
    const grouping = groupModelsBySource({
      listedModels: listed,
      visibleModels: listed,
      hiddenModelSet,
      favoriteModelSet: new Set(["anthropic/opus"]),
    });
    expect(grouping.allSources.map((summary) => summary.source.key)).toEqual([
      "default",
      "anthropic",
      "custom",
      "openrouter",
      "commandcode",
    ]);
    expect(grouping.isMultiSource).toBe(true);
    const commandcode = grouping.allSources.find((summary) => summary.source.key === "commandcode");
    expect(commandcode).toMatchObject({ totalCount: 2, enabledCount: 0, allBuiltInHidden: true });
    const anthropic = grouping.sourceGroups.find((group) => group.source.key === "anthropic");
    // The favorite leaves the group's rows but still counts toward the whole source.
    expect(anthropic?.models.map((entry) => entry.slug)).toEqual(["anthropic/sonnet"]);
    expect(anthropic).toMatchObject({ totalCount: 2, enabledCount: 2 });
    expect(anthropic?.builtInSlugs).toEqual(["anthropic/opus", "anthropic/sonnet"]);
    expect(grouping.favoriteModels.map((entry) => entry.slug)).toEqual(["anthropic/opus"]);
  });

  it("keeps the source stats while dropping groups the filter emptied", () => {
    const grouping = groupModelsBySource({
      listedModels: listed,
      visibleModels: listed.filter((entry) => entry.slug.startsWith("commandcode/")),
      hiddenModelSet,
      favoriteModelSet: new Set(),
    });
    expect(grouping.allSources).toHaveLength(5);
    expect(grouping.sourceGroups.map((group) => group.source.key)).toEqual(["commandcode"]);
  });

  it("needs two provider sources before grouping", () => {
    const single = [model("default"), model("claude-opus"), model("mine", { isCustom: true })];
    expect(
      groupModelsBySource({
        listedModels: single,
        visibleModels: single,
        hiddenModelSet: new Set(),
        favoriteModelSet: new Set(),
      }).isMultiSource,
    ).toBe(false);
    const oneProvider = [model("anthropic/a"), model("anthropic/b")];
    expect(
      groupModelsBySource({
        listedModels: oneProvider,
        visibleModels: oneProvider,
        hiddenModelSet: new Set(),
        favoriteModelSet: new Set(),
      }).isMultiSource,
    ).toBe(false);
  });
});

describe("source group expansion", () => {
  const groups = [
    { source: resolveModelSourceGroup(model("anthropic/a")), enabledCount: 3 },
    { source: resolveModelSourceGroup(model("commandcode/a")), enabledCount: 0 },
  ];

  it("expands groups with enabled models and collapses all-hidden groups", () => {
    expect([
      ...resolveExpandedSourceGroups({
        sourceGroups: groups,
        overrides: new Map(),
        forceExpanded: false,
      }),
    ]).toEqual(["anthropic"]);
  });

  it("applies manual overrides on top of the defaults", () => {
    const overrides = new Map([
      ["anthropic", false],
      ["commandcode", true],
    ]);
    expect([
      ...resolveExpandedSourceGroups({ sourceGroups: groups, overrides, forceExpanded: false }),
    ]).toEqual(["commandcode"]);
  });

  it("opens every visible group while filtering unless the user collapsed it then", () => {
    expect([
      ...resolveExpandedSourceGroups({
        sourceGroups: groups,
        overrides: new Map(),
        forceExpanded: true,
      }),
    ]).toEqual(["anthropic", "commandcode"]);
    expect([
      ...resolveExpandedSourceGroups({
        sourceGroups: groups,
        overrides: new Map([["anthropic", false]]),
        forceExpanded: true,
      }),
    ]).toEqual(["commandcode"]);
  });
});

describe("nextHiddenModelsForScopedBulkToggle", () => {
  const scoped = [
    model("commandcode/x"),
    model("commandcode/y"),
    model("commandcode/c", { isCustom: true }),
  ];

  it("hides only the scoped built-in models and keeps others hidden", () => {
    const result = nextHiddenModelsForScopedBulkToggle(scoped, ["openrouter/b", "commandcode/x"]);
    expect(result.allHidden).toBe(false);
    expect(result.nextHidden).toEqual(["openrouter/b", "commandcode/x", "commandcode/y"]);
    expect(result.affectedSlugs).toEqual(["commandcode/y"]);
  });

  it("shows the scoped models again when all were hidden, leaving outside models hidden", () => {
    const result = nextHiddenModelsForScopedBulkToggle(scoped, [
      "openrouter/b",
      "commandcode/x",
      "commandcode/y",
    ]);
    expect(result.allHidden).toBe(true);
    expect(result.nextHidden).toEqual(["openrouter/b"]);
    expect(result.affectedSlugs).toEqual(["commandcode/x", "commandcode/y"]);
  });

  it("changes nothing for a scope of custom models", () => {
    const result = nextHiddenModelsForScopedBulkToggle([model("c", { isCustom: true })], ["a"]);
    expect(result).toEqual({ nextHidden: ["a"], affectedSlugs: [], allHidden: false });
  });
});

describe("findRemovableDisabledInstances", () => {
  const codex = ProviderDriverKind.make("codex");
  const cursor = ProviderDriverKind.make("cursor");
  const row = (
    id: string,
    isDefault: boolean,
    explicitInstance: { driver: ProviderDriverKind; enabled?: boolean } | undefined,
  ) => ({ instanceId: ProviderInstanceId.make(id), isDefault, explicitInstance });

  it("returns only disabled extra instances", () => {
    const rows = [
      row("codex", true, { driver: codex, enabled: false }),
      row("cursor", true, undefined),
      row("codex_work", false, { driver: codex, enabled: true }),
      row("codex_old", false, { driver: codex, enabled: false }),
      // Cursor instances are off unless switched on.
      row("cursor_trial", false, { driver: cursor }),
      row("codex_implicit", false, { driver: codex }),
    ];
    expect(findRemovableDisabledInstances(rows).map((entry) => entry.instanceId)).toEqual([
      "codex_old",
      "cursor_trial",
    ]);
  });
});
