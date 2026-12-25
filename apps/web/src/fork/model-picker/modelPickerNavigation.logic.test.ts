import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  modelPickerModelKey,
  modelPickerSubProviderSectionKey,
} from "~/components/chat/modelPickerKeys";

import {
  deriveModelPickerSourceView,
  initialModelPickerExpandedSections,
  modelPickerSearchCandidates,
  resolveModelPickerRowIdentities,
  resolveModelPickerSearchScope,
} from "./modelPickerNavigation.logic";

type Item = {
  instanceId: ProviderInstanceId;
  slug: string;
  name: string;
  instanceDisplayName: string;
  subProvider?: string;
  isCustom?: boolean;
  isLegacy?: boolean;
  isUnavailable?: boolean;
};

const OMP = ProviderInstanceId.make("omp");
const OMP_WORK = ProviderInstanceId.make("omp_work");

const item = (
  slug: string,
  extra: Partial<Omit<Item, "slug">> = {},
  instanceId: ProviderInstanceId = OMP,
): Item => ({
  instanceId,
  slug,
  name: extra.name ?? slug,
  instanceDisplayName: instanceId === OMP ? "omp" : "OMP work",
  ...extra,
});

// Synthetic: shaped from T3's normalized ServerProviderModel contract (`<provider>/<id>` slugs,
// `subProvider` = provider, nested ids, repeated names), not sampled from a provider CLI.
const SOURCES = [
  "anthropic",
  "commandcode",
  "cursor",
  "deepseek",
  "devin",
  "kimi-code",
  "magpie",
  "moonshot",
  "muse-code",
  "openai-codex",
  "opencode-go",
  "xai-oauth",
  "zai",
  "gateway-a",
  "gateway-b",
];
const syntheticCatalog = (): Item[] => [
  item("default", { name: "omp default" }),
  item("my-model", { isCustom: true }),
  ...Array.from({ length: 600 }, (_, index) => {
    const source = SOURCES[index % SOURCES.length]!;
    const id = index % 7 === 0 ? `region-${index % 3}/route/model-${index}` : `model-${index}`;
    return item(`${source}/${id}`, {
      name: index % 10 === 0 ? `Shared ${index % 4}` : `Model ${index}`,
      // Every fourth model reports no subProvider, so its source comes from the slug.
      ...(index % 4 === 0 ? {} : { subProvider: source }),
      ...(index % 50 === 1 ? { isLegacy: true } : {}),
      ...(index % 60 === 6 ? { isUnavailable: true } : {}),
    });
  }),
];

const view = (
  models: ReadonlyArray<Item>,
  options: {
    sourceFilter?: string | null;
    expanded?: ReadonlySet<string>;
    explicit?: ReadonlyArray<{ name: string; unavailableReason?: string }>;
  } = {},
) =>
  deriveModelPickerSourceView({
    instanceId: OMP,
    models,
    explicitSubProviders: options.explicit,
    sourceFilter: options.sourceFilter ?? null,
    expandedSectionKeys: options.expanded ?? new Set(),
  });

// Filters take a summary's opaque id; tests read it from the summary instead of spelling it.
const sourceId = (
  models: ReadonlyArray<Item>,
  key: string,
  kind: "provider" | "default" | "custom" | "other" = "provider",
) =>
  view(models).sources.find((summary) => summary.source.key === key && summary.source.kind === kind)
    ?.id ?? null;

describe("deriveModelPickerSourceView", () => {
  it("counts every catalog row once, and a source filter lists exactly its count", () => {
    const catalog = syntheticCatalog();
    const grouped = view(catalog);
    expect(grouped.isGroupable).toBe(true);
    expect(grouped.sources.map((summary) => summary.source.key)).toEqual([
      ...SOURCES.toSorted((left, right) =>
        left.localeCompare(right, undefined, { sensitivity: "base" }),
      ),
      "default",
      "custom",
    ]);
    expect(grouped.sources.reduce((sum, summary) => sum + summary.count, 0)).toBe(catalog.length);
    expect(grouped.totalCount).toBe(catalog.length);
    // Group headers are not models: the expanded groups and the top rows hold every model once.
    const groupedRows = [
      ...(grouped.grouped?.top ?? []),
      ...(grouped.grouped?.sections.flatMap((section) => section.models) ?? []),
    ];
    expect(groupedRows).toHaveLength(catalog.length);
    expect(new Set(groupedRows).size).toBe(catalog.length);

    for (const summary of grouped.sources) {
      const filtered = view(catalog, { sourceFilter: summary.id });
      expect(filtered.activeSourceFilter).toBe(summary.id);
      expect(filtered.grouped).toBeNull();
      expect(filtered.filtered).toHaveLength(summary.count);
    }
    const magpie = view(catalog, { sourceFilter: sourceId(catalog, "magpie") }).filtered ?? [];
    expect(magpie.some((model) => model.isLegacy)).toBe(true);
    expect(magpie.some((model) => model.isUnavailable)).toBe(true);
    expect(magpie.every((model) => model.slug.startsWith("magpie/"))).toBe(true);
  });

  it("counts disabled and retained unavailable rows like any other row", () => {
    const models = [
      item("cursor/a", { subProvider: "cursor" }),
      item("cursor/b", { subProvider: "cursor", isUnavailable: true }),
      item("devin/c"),
    ];
    const result = view(models, { sourceFilter: sourceId(models, "cursor") });
    expect(result.sources.find((summary) => summary.source.key === "cursor")?.count).toBe(2);
    expect(result.filtered?.map((model) => model.slug)).toEqual(["cursor/a", "cursor/b"]);
  });

  it("keeps a single provider source flat even with aliases and custom models", () => {
    const result = view([
      item("default"),
      item("anthropic/opus", { subProvider: "anthropic" }),
      item("anthropic/sonnet"),
      item("mine", { isCustom: true }),
      item("also-mine", { isCustom: true }),
    ]);
    expect(result.isGroupable).toBe(false);
    expect(result.grouped).toBeNull();
    expect(result.filtered).toBeNull();
  });

  it("reads a missing or blank subProvider from the slug's first segment", () => {
    const result = view([
      item("devin/claude-sonnet-5"),
      item("devin/deepseek-v4-pro", { subProvider: "devin" }),
      item("magpie/region-east/model-a", { subProvider: "  " }),
    ]);
    expect(
      result.grouped?.sections.map((section) => [section.source.key, section.models.length]),
    ).toEqual([
      ["devin", 2],
      ["magpie", 1],
    ]);
  });

  it("keeps reported sub-providers first and in order, signed-out ones included", () => {
    const result = view(
      [
        item("default"),
        item("vercel/x", { subProvider: "Vercel AI Gateway" }),
        item("zeta/y"),
        item("alpha/z"),
      ],
      {
        explicit: [
          { name: "Vercel AI Gateway" },
          { name: "Signed Out", unavailableReason: "Sign in" },
        ],
        expanded: new Set([modelPickerSubProviderSectionKey(OMP, "signed out")]),
      },
    );
    expect(
      result.grouped?.sections.map((section) => [
        section.source.rawLabel,
        section.models.length,
        section.unavailableReason,
        section.isExpanded,
      ]),
    ).toEqual([
      ["Vercel AI Gateway", 1, undefined, false],
      ["Signed Out", 0, "Sign in", false],
      ["alpha", 1, undefined, false],
      ["zeta", 1, undefined, false],
    ]);
    expect(result.grouped?.top.map((model) => model.slug)).toEqual(["default"]);
    // Only reported metadata carries a status; an inferred source claims none.
    expect(result.sources.filter((summary) => summary.unavailableReason !== undefined)).toEqual([
      expect.objectContaining({
        source: { key: "signed out", kind: "provider", rawLabel: "Signed Out" },
        count: 0,
        unavailableReason: "Sign in",
      }),
    ]);
  });

  it("keeps identical names on several sources and instances as separate rows", () => {
    const models = [
      item("anthropic/claude-fable-5", { name: "Claude Fable 5" }),
      item("cursor/claude-fable-5", { name: "Claude Fable 5" }),
      item("devin/claude-fable-5", { name: "Claude Fable 5" }, OMP_WORK),
    ];
    const rows = view(models).grouped?.sections.flatMap((section) => section.models) ?? [];
    const keys = rows.map((model) => modelPickerModelKey(model.instanceId, model.slug));
    expect(new Set(keys).size).toBe(3);
    expect(rows.map((model) => model.slug)).toEqual(models.map((model) => model.slug));
  });

  it("drops a filter whose source left the catalog and keeps the grouped layout", () => {
    const magpie = sourceId([item("magpie/m"), item("devin/a")], "magpie");
    const result = view([item("devin/a"), item("cursor/b")], { sourceFilter: magpie });
    expect(result.activeSourceFilter).toBeNull();
    expect(result.filtered).toBeNull();
    expect(result.grouped?.sections.map((section) => section.source.key)).toEqual([
      "cursor",
      "devin",
    ]);
    expect(result.sources.some((summary) => summary.source.key === "magpie")).toBe(false);
  });

  it("keeps favorites first inside their source and lists each model once", () => {
    // The caller sorts favorites first; grouping keeps that order inside each group.
    const models = [
      item("devin/favorite"),
      item("cursor/favorite"),
      item("devin/other"),
      item("cursor/other"),
      item("default"),
    ];
    const grouped = view(models).grouped;
    expect(grouped?.sections.map((section) => section.models.map((model) => model.slug))).toEqual([
      ["cursor/favorite", "cursor/other"],
      ["devin/favorite", "devin/other"],
    ]);
    expect(grouped?.top.map((model) => model.slug)).toEqual(["default"]);
  });

  it("projects only headers and top rows while every group is collapsed", () => {
    const catalog = syntheticCatalog();
    const grouped = view(catalog).grouped;
    const collapsedProjection = [
      ...(grouped?.top ?? []),
      ...(grouped?.sections.flatMap((section) => [
        section.key,
        ...(section.isExpanded ? section.models : []),
      ]) ?? []),
    ];
    expect(collapsedProjection).toHaveLength(SOURCES.length + 2);
  });

  it("opens only the groups that hold a selected model", () => {
    const expanded = initialModelPickerExpandedSections([
      { instanceId: OMP, slug: "devin/claude-sonnet-5" },
      { instanceId: OMP, slug: "deepseek-v4", subProvider: "CommandCode" },
      { instanceId: OMP_WORK, slug: "cursor/x" },
      { instanceId: OMP, slug: "default" },
    ]);
    expect([...expanded]).toEqual([
      modelPickerSubProviderSectionKey(OMP, "devin"),
      modelPickerSubProviderSectionKey(OMP, "commandcode"),
      modelPickerSubProviderSectionKey(OMP_WORK, "cursor"),
    ]);
    // Another instance's selection leaves this instance's groups collapsed.
    const other = view([item("devin/a"), item("cursor/b")], {
      expanded: initialModelPickerExpandedSections([{ instanceId: OMP_WORK, slug: "devin/a" }]),
    });
    expect(other.grouped?.sections.every((section) => !section.isExpanded)).toBe(true);
  });
});

describe("source identity", () => {
  // Source names are free strings, so a gateway or a routed custom model may be named like a
  // fallback group. The two stay separate choices with their own rows.
  it.each([
    {
      fallback: "custom",
      provider: item("custom/a"),
      fallbackRows: [item("mine-one", { isCustom: true }), item("mine-two", { isCustom: true })],
    },
    {
      fallback: "default",
      provider: item("default/a"),
      fallbackRows: [item("default"), item("auto")],
    },
    {
      fallback: "other",
      provider: item("other/a"),
      fallbackRows: [item("plain-one"), item("plain-two")],
    },
  ] as const)(
    "keeps a provider named $fallback apart from the $fallback fallback group",
    ({ fallback, provider, fallbackRows }) => {
      const models = [provider, item("anthropic/b"), ...fallbackRows];
      const { sources } = view(models);
      expect(new Set(sources.map((summary) => summary.id)).size).toBe(sources.length);
      const sameKey = sources.filter((summary) => summary.source.key === fallback);
      expect(sameKey.map((summary) => [summary.source.kind, summary.count])).toEqual([
        ["provider", 1],
        [fallback, fallbackRows.length],
      ]);
      for (const summary of sameKey) {
        const expected =
          summary.source.kind === "provider"
            ? [provider.slug]
            : fallbackRows.map((model) => model.slug);
        // Browsing with the filter and searching within it list the same rows.
        expect(
          view(models, { sourceFilter: summary.id }).filtered?.map((model) => model.slug),
        ).toEqual(expected);
        expect(
          modelPickerSearchCandidates({
            models,
            browsed: OMP,
            scope: "browsed",
            sourceFilter: summary.id,
            isFavorite: () => false,
          }).map((model) => model.slug),
        ).toEqual(expected);
      }
    },
  );
});

describe("search scope", () => {
  it("defaults to the browsed Agent, and to every Agent from Favorites", () => {
    expect(resolveModelPickerSearchScope(OMP, null)).toBe("browsed");
    expect(resolveModelPickerSearchScope("favorites", null)).toBe("all");
    expect(resolveModelPickerSearchScope(OMP, "all")).toBe("all");
    expect(resolveModelPickerSearchScope("favorites", "browsed")).toBe("browsed");
  });

  it("narrows candidates to the browsed Agent and its source, never in All Agents", () => {
    // The caller passes only lock-compatible models; the scope never adds any back.
    const models = [item("devin/a"), item("cursor/b"), item("devin/c", {}, OMP_WORK)];
    const isFavorite = (model: Item) => model.slug === "cursor/b";
    const slugs = (input: Parameters<typeof modelPickerSearchCandidates<Item>>[0]) =>
      modelPickerSearchCandidates(input).map((model) => `${model.instanceId}:${model.slug}`);
    const devin = sourceId(models, "devin");
    expect(
      slugs({ models, browsed: OMP, scope: "browsed", sourceFilter: null, isFavorite }),
    ).toEqual(["omp:devin/a", "omp:cursor/b"]);
    expect(
      slugs({ models, browsed: OMP, scope: "browsed", sourceFilter: devin, isFavorite }),
    ).toEqual(["omp:devin/a"]);
    expect(slugs({ models, browsed: OMP, scope: "all", sourceFilter: devin, isFavorite })).toEqual([
      "omp:devin/a",
      "omp:cursor/b",
      "omp_work:devin/c",
    ]);
    expect(
      slugs({ models, browsed: "favorites", scope: "browsed", sourceFilter: null, isFavorite }),
    ).toEqual(["omp:cursor/b"]);
  });
});

describe("resolveModelPickerRowIdentities", () => {
  it("spells out the route of same-name rows in one Pi or OpenCode source", () => {
    const pi = ProviderInstanceId.make("pi");
    const opencode = ProviderInstanceId.make("opencode");
    // Synthetic, contract-shaped collisions: the CLIs' display names were not observable read-only.
    const identities = resolveModelPickerRowIdentities(
      [
        item("magpie/region-a/model-x", { name: "Model X", subProvider: "magpie" }, pi),
        item("magpie/region-b/model-x", { name: "Model X", subProvider: "magpie" }, pi),
        item(
          "openrouter/anthropic/claude-x",
          { name: "Claude X", subProvider: "OpenRouter" },
          opencode,
        ),
        item(
          "openrouter/anthropic/claude-x-beta",
          { name: "Claude X", subProvider: "OpenRouter" },
          opencode,
        ),
        item("openrouter/unique", { name: "Unique", subProvider: "OpenRouter" }, opencode),
      ],
      { perInstance: true },
    );
    expect(identities.get(modelPickerModelKey(pi, "magpie/region-b/model-x"))).toEqual({
      route: "magpie/region-b/model-x",
    });
    expect(
      identities.get(modelPickerModelKey(opencode, "openrouter/anthropic/claude-x-beta")),
    ).toEqual({
      route: "openrouter/anthropic/claude-x-beta",
    });
    expect(identities.has(modelPickerModelKey(opencode, "openrouter/unique"))).toBe(false);
    expect(identities.size).toBe(4);
  });

  it("names the Agent instance only when the repeats span instances", () => {
    const models = [
      item("anthropic/claude-fable-5", { name: "Claude Fable 5" }),
      item("cursor/claude-fable-5", { name: " claude  fable 5 " }),
      item("devin/claude-fable-5", { name: "Claude Fable 5" }, OMP_WORK),
    ];
    expect(
      resolveModelPickerRowIdentities(models).get(
        modelPickerModelKey(OMP_WORK, "devin/claude-fable-5"),
      ),
    ).toEqual({
      route: "devin/claude-fable-5",
      instanceLabel: "OMP work",
    });
    const perInstance = resolveModelPickerRowIdentities(models, { perInstance: true });
    expect(perInstance.get(modelPickerModelKey(OMP, "cursor/claude-fable-5"))).toEqual({
      route: "cursor/claude-fable-5",
    });
    expect(perInstance.has(modelPickerModelKey(OMP_WORK, "devin/claude-fable-5"))).toBe(false);
  });

  it("marks a row from its whole view, not from what a source filter shows", () => {
    const models = [item("devin/a", { name: "Twin" }), item("cursor/b", { name: "Twin" })];
    const base = modelPickerSearchCandidates({
      models,
      browsed: OMP,
      scope: "browsed",
      sourceFilter: null,
      isFavorite: () => false,
    });
    expect(resolveModelPickerRowIdentities(base).has(modelPickerModelKey(OMP, "devin/a"))).toBe(
      true,
    );
  });
});
