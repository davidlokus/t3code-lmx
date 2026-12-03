import { describe, expect, it } from "vite-plus/test";

import { resolveModelSourceGroup } from "./modelSource";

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

  it("reads picker options that carry no isCustom flag as built-in", () => {
    expect(resolveModelSourceGroup({ slug: "plain" }).kind).toBe("other");
    expect(resolveModelSourceGroup({ slug: "devin/claude-sonnet-5" }).key).toBe("devin");
  });

  it("skips a blank subProvider and keeps only the first segment of a nested route", () => {
    expect(
      resolveModelSourceGroup(
        model("magpie/region-east/subscription-routing/x", { subProvider: "  " }),
      ),
    ).toEqual({ key: "magpie", kind: "provider", rawLabel: "magpie" });
  });

  it("puts a reported source and the same slug prefix in one group whatever their case", () => {
    expect(resolveModelSourceGroup(model("devin/claude-sonnet-5")).key).toBe(
      resolveModelSourceGroup(model("deepseek-v4-pro", { subProvider: "Devin" })).key,
    );
  });
});
