import { describe, expect, it } from "vite-plus/test";
import { TrimmedString } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { makeProviderSettingsSchema } from "@t3tools/contracts/settings";
import { SettingsSecretValue } from "@t3tools/contracts/settingsSecretValue";
import * as Schema from "effect/Schema";
import { sourceControlClients } from "./sourceControlClients.ts";
import { mSource, type M, type Msg } from "gt-i18n";

import { providerClients } from "./providerClients.ts";
import { signInKeyText } from "./providerInstanceSettings.ts";
import {
  deriveProviderSettingsFields,
  nextProviderConfigWithFieldValue,
  reconcileRowsDraft,
  seedRowsDraft,
  toCommandArgumentRows,
} from "./providerSettingsForm.ts";

describe("ProviderSettingsForm helpers", () => {
  it("links the Bitbucket API token description to token creation with the required scopes", () => {
    const settingsSchema = sourceControlClients.get("bitbucket").settings;
    if (settingsSchema === undefined) throw new Error("Bitbucket has no settings schema");
    const field = deriveProviderSettingsFields({ settingsSchema }).find(
      (candidate) => candidate.key === "apiToken",
    );
    const link = field?.descriptionLink;
    if (link === undefined) throw new Error("The API token description has no creation link");
    const url = new URL(link.href);

    expect(field).toMatchObject({
      control: "password",
      secret: true,
      description: "Reaches every repository your Atlassian account can.",
    });
    expect(link.label).toBe("Create an API token");
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://id.atlassian.com/manage-profile/security/api-tokens",
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      autofillToken: "",
      appId: "bitbucket",
      expiryDays: "30",
      selectedScopes: JSON.stringify([
        "read:user:bitbucket",
        "read:workspace:bitbucket",
        "read:repository:bitbucket",
        "write:repository:bitbucket",
        "admin:repository:bitbucket",
        "read:pullrequest:bitbucket",
        "write:pullrequest:bitbucket",
        "read:pipeline:bitbucket",
        "write:pipeline:bitbucket",
      ]),
    });
  });

  it("keeps every masked field as a stored secret and offers a reference only where typed so", () => {
    const settingsSchema = makeProviderSettingsSchema({
      token: TrimmedString.pipe(
        Schema.annotateKey({ providerSettingsForm: { control: "password" } }),
      ),
      apiKey: SettingsSecretValue,
    });

    expect(
      deriveProviderSettingsFields({ settingsSchema }).map(
        ({ key, secret, acceptsSecretReference }) => ({ key, secret, acceptsSecretReference }),
      ),
    ).toEqual([
      { key: "token", secret: true, acceptsSecretReference: undefined },
      { key: "apiKey", secret: true, acceptsSecretReference: true },
    ]);
  });

  it("preserves unknown config keys while omitting empty configurable fields", () => {
    const opencode = providerClients.get(ProviderDriverKind.make("opencode"));
    expect(opencode).toBeDefined();

    const serverUrl = deriveProviderSettingsFields(opencode!).find(
      (field) => field.key === "serverUrl",
    );
    expect(serverUrl).toBeDefined();

    const next = nextProviderConfigWithFieldValue(
      { forkOwned: 1, serverUrl: "http://127.0.0.1:4096" },
      serverUrl!,
      "",
    );

    expect(next).toEqual({ forkOwned: 1 });
  });

  it("does not store a text value its field's schema rejects", () => {
    const claude = providerClients.get(ProviderDriverKind.make("claudeAgent"));
    expect(claude).toBeDefined();
    const autoCompactWindow = deriveProviderSettingsFields(claude!).find(
      (field) => field.key === "autoCompactWindow",
    );
    expect(autoCompactWindow).toBeDefined();

    for (const invalid of ["300k", "50000"]) {
      expect(
        nextProviderConfigWithFieldValue({ launchArgs: "--x" }, autoCompactWindow!, invalid),
      ).toEqual({ launchArgs: "--x" });
    }
    expect(
      nextProviderConfigWithFieldValue({ launchArgs: "--x" }, autoCompactWindow!, "300000"),
    ).toEqual({ launchArgs: "--x", autoCompactWindow: "300000" });
  });
  it("derives and translates omp Wave 1 settings in order while omitting defaults", () => {
    const omp = providerClients.get(ProviderDriverKind.make("omp"));
    expect(omp).toBeDefined();

    const translated: string[] = [];
    const resolve = ((value: string | Msg | null | undefined) => {
      if (typeof value === "string") {
        translated.push(value);
        return `t:${value}`;
      }
      if (value != null) {
        const english = mSource(value);
        translated.push(english);
        return `t:${english}`;
      }
      return value;
    }) as M;
    const fields = deriveProviderSettingsFields(omp!, undefined, resolve);

    expect(fields.map((field) => field.key)).toEqual([
      "binaryPath",
      "profile",
      "agentDir",
      "serviceTier",
      "smolModel",
      "slowModel",
      "planModel",
      "advisor",
      "warnCostUsd",
      "maxCostUsd",
      "maxTime",
      "launchArgs",
    ]);

    const serviceTier = fields.find((field) => field.key === "serviceTier");
    expect(serviceTier?.control).toBe("select");
    expect(serviceTier?.options?.map((option) => option.value)).toEqual([
      "",
      "none",
      "auto",
      "default",
      "flex",
      "scale",
      "priority",
      "ultrafast",
    ]);
    expect(serviceTier?.options?.every((option) => option.label.startsWith("t:"))).toBe(true);

    const profile = fields.find((field) => field.key === "profile");
    expect(profile?.label.startsWith("t:")).toBe(true);
    expect(profile?.description?.startsWith("t:")).toBe(true);

    const advisor = fields.find((field) => field.key === "advisor");
    expect(advisor?.control).toBe("switch");
    expect(nextProviderConfigWithFieldValue({ advisor: true }, advisor!, false)).toBeUndefined();
    expect(
      nextProviderConfigWithFieldValue({ serviceTier: "priority" }, serviceTier!, ""),
    ).toBeUndefined();

    const warnCostUsd = fields.find((field) => field.key === "warnCostUsd");
    const maxCostUsd = fields.find((field) => field.key === "maxCostUsd");
    const maxTime = fields.find((field) => field.key === "maxTime");
    expect(warnCostUsd?.label.startsWith("t:")).toBe(true);
    expect(warnCostUsd?.description?.startsWith("t:")).toBe(true);
    expect(maxCostUsd?.label.startsWith("t:")).toBe(true);
    expect(maxCostUsd?.description?.startsWith("t:")).toBe(true);
    expect(maxTime?.label.startsWith("t:")).toBe(true);
    expect(maxTime?.description?.startsWith("t:")).toBe(true);
    expect(maxTime?.placeholder?.startsWith("t:")).toBe(true);
    expect(nextProviderConfigWithFieldValue({ maxTime: "30m" }, maxTime!, "")).toBeUndefined();
    expect(translated.length).toBeGreaterThan(20);
  });

  // An upstream sync can drop or reword a shared string that only the fork's providers still use.
  it.each(["omp", "mcode"])("translates every field and sign-in text of %s", (driver) => {
    const definition = providerClients.get(ProviderDriverKind.make(driver))!;
    const untranslated = (text: string) => !text.startsWith("t:");
    const resolve = ((message: string | Msg) => `t:${mSource(message)}`) as M;
    const { signInKey } = definition;
    const key = signInKey && signInKeyText(signInKey, resolve);
    const texts = [
      ...deriveProviderSettingsFields(definition, undefined, resolve).flatMap((field) => [
        field.label,
        field.description ?? [],
        (field.options ?? []).map((option) => option.label),
      ]),
      key === undefined ? [] : [key.label, key.description ?? [], key.action, key.choice],
    ].flat(2);
    expect(texts.filter(untranslated)).toEqual([]);
  });
});

describe("reconcileRowsDraft", () => {
  let nextId = 0;
  const toRows = (values: ReadonlyArray<string>) =>
    values.map((value) => ({ id: nextId++, value }));
  const equal = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
    left.length === right.length && left.every((value, index) => value === right[index]);

  it("keeps row ids when the published value echoes back", () => {
    const seeded = seedRowsDraft(["a"], toRows);
    const edited = { rows: [...seeded.rows, { id: 99, value: "" }], seen: seeded.seen };
    const draft = { ...edited, lastPublished: ["a", ""] };
    const next = reconcileRowsDraft(draft, ["a", ""], equal, toRows);
    expect(next.rows).toBe(draft.rows);
    expect(next.seen).toEqual(["a", ""]);
    expect(next.lastPublished).toBeUndefined();
  });

  it("reseeds rows when the value changes from outside", () => {
    const draft = { ...seedRowsDraft(["a"], toRows), lastPublished: ["b"] };
    const next = reconcileRowsDraft(draft, ["c"], equal, toRows);
    expect(next.rows.map((row) => row.value)).toEqual(["c"]);
    expect(next.lastPublished).toBeUndefined();
  });
});

describe("toCommandArgumentRows", () => {
  it("keeps row ids across an outside edit unless a duplicate value lost a copy", () => {
    const rows = toCommandArgumentRows(["--a", "--b", "--x", "--x"]);
    const ids = rows.map((row) => row.id);

    expect(toCommandArgumentRows(["--b", "--x", "--x"], rows).map((row) => row.id)).toEqual(
      ids.slice(1),
    );
    const afterDuplicateRemoved = toCommandArgumentRows(["--a", "--b", "--x"], rows);
    expect(afterDuplicateRemoved.map((row) => row.id).slice(0, 2)).toEqual(ids.slice(0, 2));
    expect(ids).not.toContain(afterDuplicateRemoved[2]!.id);
  });
});
