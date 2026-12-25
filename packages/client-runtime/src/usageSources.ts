import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ServerSettings,
  UsageLimitSourceConfig,
  UsageLimitSourceRegion,
} from "@t3tools/contracts/settings";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { parseUrl } from "@t3tools/shared/url";
import { type M, mSource, msg } from "gt-i18n";

import {
  type EnvironmentFormChoice,
  environmentFormChoice,
  environmentFormTargets,
  toggleFormEnvironment,
} from "./environmentForm.ts";
import {
  type EnvironmentWriteOutcome,
  type MatrixRow,
  type MatrixState,
  sortMatrixRows,
  writeToEnvironments,
} from "./environmentMatrix.ts";
import { type ProvidersEnvironment, providerSettingLock } from "./providersMatrix.ts";
import {
  isBlankSecretDraft,
  type SecretSettingDraft,
  secretSettingDraftValue,
  settingSecretSources,
} from "./secretRequest.ts";
import type { AtomCommandResult } from "./state/runtime.ts";

type UsageSources = ServerSettings["usageLimitSources"];
export type UsageSourceKind = UsageLimitSourceConfig["kind"];

export function usageSourceKindLabel(kind: UsageSourceKind, resolve: M = mSource): string {
  switch (kind) {
    case "cliproxy":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- Product name.
      return "CLI Proxy";
    case "http":
      return resolve(msg("HTTP quota source"));
    // fork: extended quota sources
    case "omp":
      return resolve(msg("OMP local cache"));
    case "kimi":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- Product name.
      return "Kimi Code";
    case "zai":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- Product name.
      return "Z.ai / BigModel";
    case "openrouter":
      return "OpenRouter";
    case "copilot":
      return "GitHub Copilot";
    case "ollama":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- Product name.
      return "Ollama Cloud";
    case "openaiApi":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- Product name.
      return "OpenAI API";
  }
}

export const OMP_DEFAULT_SOURCE_URL = "omp://default";
export const OLLAMA_DEFAULT_SOURCE_URL = "ollama://default";

export function defaultUsageLimitSourceRegion(
  kind: UsageSourceKind,
): UsageLimitSourceRegion | undefined {
  if (kind === "kimi") return "cn";
  if (kind === "zai") return "global";
  return undefined;
}

export function defaultUsageLimitSourceUrl(
  kind: UsageSourceKind,
  region?: UsageLimitSourceRegion,
): string {
  switch (kind) {
    case "omp":
      return OMP_DEFAULT_SOURCE_URL;
    case "kimi":
      return (region ?? "cn") === "global"
        ? "https://api.kimi.ai/coding/v1/usages"
        : "https://api.kimi.com/coding/v1/usages";
    case "zai":
      return (region ?? "global") === "cn" ? "https://open.bigmodel.cn" : "https://api.z.ai";
    case "openrouter":
      return "https://openrouter.ai";
    case "copilot":
      return "https://api.github.com/copilot_internal/user";
    case "ollama":
      return OLLAMA_DEFAULT_SOURCE_URL;
    case "openaiApi":
      return "https://api.openai.com/v1/organization/costs";
    case "cliproxy":
    case "http":
      return "";
  }
}

export function displayUsageLimitSourceTarget(
  source: Pick<UsageLimitSourceConfig, "kind" | "url" | "region">,
): string {
  if (source.kind === "omp") {
    return source.url === OMP_DEFAULT_SOURCE_URL ? "~/.omp/agent/agent.db" : source.url;
  }
  if (source.kind === "ollama") {
    return source.url === OLLAMA_DEFAULT_SOURCE_URL ? "~/.ollama/id_ed25519" : source.url;
  }
  if (source.kind === "kimi") {
    return (source.region ?? "cn") === "global" ? "api.kimi.ai" : "api.kimi.com";
  }
  if (source.kind === "zai") {
    return (source.region ?? "global") === "cn" ? "open.bigmodel.cn" : "api.z.ai";
  }
  if (source.kind === "openrouter") return "openrouter.ai";
  if (source.kind === "copilot") return "api.github.com";
  if (source.kind === "openaiApi") return "api.openai.com";
  return source.url;
}

/** Fixed-endpoint API sources share one URL across independent accounts, so only their ID tells them apart. */
const isFixedEndpointSource = (kind: UsageSourceKind): boolean =>
  kind === "kimi" ||
  kind === "zai" ||
  kind === "openrouter" ||
  kind === "copilot" ||
  kind === "openaiApi";

function randomSourceSuffix(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- Sync form submission allocates a collision-free ID outside Effect.
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The ID to save a source under: that of the same one, or one no other source uses. */
export function usageSourceId(
  url: string,
  sources: UsageSources,
  kind: UsageSourceKind = "cliproxy",
  region?: UsageLimitSourceRegion,
): UsageLimitSourceId {
  // fork: non-reusable IDs avoid concurrent-tab overwrites and inheriting a removed source's overrides.
  if (isFixedEndpointSource(kind)) {
    const effectiveRegion = region ?? defaultUsageLimitSourceRegion(kind);
    const base = effectiveRegion ? `${kind}-${effectiveRegion}` : kind;
    let id = `${base}-${randomSourceSuffix()}`;
    while (id in sources) id = `${base}-${randomSourceSuffix()}`;
    return UsageLimitSourceId.make(id);
  }
  const saved = Object.entries(sources).find(
    ([, source]) => source.kind === kind && source.url === url,
  );
  if (saved) return UsageLimitSourceId.make(saved[0]);
  const isDefaultPath = url === OMP_DEFAULT_SOURCE_URL || url === OLLAMA_DEFAULT_SOURCE_URL;
  const isLocalPath = kind === "omp" || kind === "ollama";
  const slug = (isDefaultPath ? "default" : isLocalPath ? url : (parseUrl(url)?.host ?? url))
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  // Settings merge by ID, so adding a different hub must not replace an existing entry.
  const base = `${kind}-${slug || "source"}`;
  let id = base;
  for (let suffix = 2; id in sources; suffix += 1) {
    id = `${base}-${suffix}`;
  }
  return UsageLimitSourceId.make(id);
}

/** Whether a source can be saved with this address. A hub's is checked when it is first read. */
export function isUsageSourceUrl(kind: UsageSourceKind, url: string): boolean {
  if (kind !== "http") return url !== "";
  const endpoint = parseUrl(url);
  return (
    endpoint !== null &&
    /^https?:$/.test(endpoint.protocol) &&
    !endpoint.username &&
    !endpoint.password
  );
}

export interface UsageSourceCell {
  readonly environment: ProvidersEnvironment;
  readonly id: UsageLimitSourceId;
  readonly source: UsageLimitSourceConfig;
}

/** A place quotas are read from, once for every environment that reads it. */
export interface UsageSourceRow extends MatrixRow {
  readonly kind: UsageSourceKind;
  readonly url: string;
  readonly cells: ReadonlyArray<UsageSourceCell>;
}

const usageSourceKey = (id: string, { kind, url }: Pick<UsageLimitSourceConfig, "kind" | "url">) =>
  isFixedEndpointSource(kind) ? `${kind}:${id}` : `${kind}:${url}`;

export function buildUsageSourceRows(
  environments: ReadonlyArray<ProvidersEnvironment>,
): ReadonlyArray<UsageSourceRow> {
  const found = new Map<string, UsageSourceCell[]>();
  for (const environment of environments) {
    for (const [id, source] of Object.entries(
      environment.config?.settings.usageLimitSources ?? {},
    )) {
      const key = usageSourceKey(id, source);
      const cells = found.get(key) ?? [];
      cells.push({ environment, id: UsageLimitSourceId.make(id), source });
      found.set(key, cells);
    }
  }
  const unread = environments.flatMap(({ environmentId, online, config }) =>
    online && config === null
      ? [[environmentId, { kind: "unknown", failed: false } satisfies MatrixState] as const]
      : [],
  );
  return sortMatrixRows(
    [...found].map(([key, cells]): UsageSourceRow => {
      const { source } = cells[0]!;
      const { kind } = source;
      const url = displayUsageLimitSourceTarget(source);
      return {
        key,
        kind,
        url,
        cells,
        name: cells.map(({ source }) => source.label?.trim()).find(Boolean) ?? url,
        states: new Map<EnvironmentId, MatrixState>([
          ...unread,
          ...cells.map(
            ({ environment, source }) =>
              [environment.environmentId, { kind: source.enabled ? "on" : "off" }] as const,
          ),
        ]),
        added: new Set(cells.map(({ environment }) => environment.environmentId)),
      };
    }),
  );
}

/** Why a session can't change an environment's sources, in one short line, or null when it can. */
export const usageSourceLock = (
  environment: ProvidersEnvironment,
  /** One of them, or all when left out. */
  id = "",
) => providerSettingLock(environment, `usageLimitSources.${id}`);

interface SentUsageSource {
  readonly source: UsageLimitSourceConfig;
  /** Where it replaces one with the same address, so finding it there later proves nothing. */
  readonly replaces: ReadonlyArray<EnvironmentId>;
}

export interface UsageSourceForm {
  readonly kind: UsageSourceKind;
  readonly url: string;
  readonly label: string;
  readonly key: SecretSettingDraft;
  readonly attempted: boolean;
  readonly choice: EnvironmentFormChoice<ProvidersEnvironment, SentUsageSource>;
}

const NO_KEY: SecretSettingDraft = { sourceId: null, text: "" };

export const usageSourceForm = (
  environments: ReadonlyArray<ProvidersEnvironment>,
): UsageSourceForm => ({
  kind: "cliproxy",
  url: "",
  label: "",
  key: NO_KEY,
  attempted: false,
  choice: environmentFormChoice(environments.length === 1 ? [environments[0]!.environmentId] : []),
});

/** A reference names a secret of one environment, so it goes once the environments change. */
export const toggleUsageSourceEnvironment = (
  form: UsageSourceForm,
  environmentId: EnvironmentId,
): UsageSourceForm => ({
  ...form,
  key: form.key.sourceId === null ? form.key : NO_KEY,
  choice: toggleFormEnvironment(form.choice, environmentId),
});

export const hasUsageSourceInput = ({ url, label, key }: UsageSourceForm): boolean =>
  url.trim() !== "" || label.trim() !== "" || !isBlankSecretDraft(key);

export type UsageSourceProblem = "url" | "key";

const sameSource = (held: UsageLimitSourceConfig, sent: UsageLimitSourceConfig) =>
  held.kind === sent.kind && held.url === sent.url && (held.label ?? "") === (sent.label ?? "");

/** What the form shows, from the environments as they are now. */
export function usageSourceView(
  form: UsageSourceForm,
  environments: ReadonlyArray<ProvidersEnvironment>,
  resolve: M = mSource,
) {
  const { attempt } = form.choice;
  const targets = environmentFormTargets({
    environments,
    choice: form.choice,
    // A reply can get lost after the write landed.
    landed: (attempt?.outcome.failed ?? []).flatMap(({ environment: { environmentId } }) => {
      const now = environments.find((entry) => entry.environmentId === environmentId);
      const { source, replaces } = attempt!.draft;
      return !replaces.includes(environmentId) &&
        Object.values(now?.config?.settings.usageLimitSources ?? {}).some((held) =>
          sameSource(held, source),
        )
        ? [environmentId]
        : [];
    }),
    ready: ({ config }) => config !== null,
    lock: (environment) => usageSourceLock(environment),
    lists: () => true,
  });
  const picked = targets.listed.flatMap((entry) => (entry.picked ? [entry.environment] : []));
  const secretSources =
    picked.length === 1 ? settingSecretSources(picked[0]!.config, undefined, resolve) : [];
  const url = form.url.trim();
  const label = form.label.trim();
  const key = secretSettingDraftValue(form.key, secretSources);
  const managementKey = typeof key === "string" ? key.trim() : key;
  const problems = new Map<UsageSourceProblem, string>();
  if (!isUsageSourceUrl(form.kind, url)) {
    problems.set(
      "url",
      url === ""
        ? resolve(msg("Enter the address."))
        : resolve(msg("Enter an http:// or https:// URL without a user name or password.")),
    );
  }
  if (managementKey === undefined) {
    problems.set(
      "key",
      secretSources.find(({ id }) => id === form.key.sourceId)?.invalidReferenceMessage ??
        resolve(msg("Enter a valid secret reference.")),
    );
  } else if (form.kind !== "http" && managementKey === "") {
    problems.set("key", resolve(msg("Enter the management key.")));
  }
  return {
    targets,
    secretSources,
    problems,
    source:
      problems.size > 0 || managementKey === undefined
        ? null
        : ({
            kind: form.kind,
            ...(label === "" ? {} : { label }),
            url,
            managementKey,
            enabled: true,
          } satisfies UsageLimitSourceConfig),
  };
}

type UpdateUsageSources = (
  environmentId: EnvironmentId,
  patch: {
    readonly usageLimitSources: Readonly<Record<UsageLimitSourceId, UsageLimitSourceConfig | null>>;
  },
) => Promise<AtomCommandResult<unknown, unknown>>;

export const sameSentUsageSource = (left: SentUsageSource, right: SentUsageSource) =>
  JSON.stringify(left.source) === JSON.stringify(right.source);

/** Adds the source to each environment, or replaces the one there with the same address. */
export async function addUsageSourceTo(
  environments: ReadonlyArray<ProvidersEnvironment>,
  source: UsageLimitSourceConfig,
  /** The environment's sources now, not when the form last rendered. */
  currentSources: (environmentId: EnvironmentId) => UsageSources | undefined,
  update: UpdateUsageSources,
  /** The form's last try, which can have failed on an environment this one leaves out. */
  earlier: SentUsageSource | undefined,
): Promise<{
  readonly sent: SentUsageSource;
  readonly outcome: EnvironmentWriteOutcome<ProvidersEnvironment>;
}> {
  const ids = new Map(
    environments.map(({ environmentId }) => {
      const current = currentSources(environmentId) ?? {};
      const id = usageSourceId(source.url, current, source.kind);
      return [environmentId, { id, replaces: Object.hasOwn(current, id) }] as const;
    }),
  );
  const replaced = [...ids].flatMap(([environmentId, { replaces }]) =>
    replaces ? [environmentId] : [],
  );
  return {
    sent: {
      source,
      replaces: [
        ...new Set([
          // Another source's replacements say nothing about this one.
          ...(earlier && sameSentUsageSource(earlier, { source, replaces: [] })
            ? earlier.replaces
            : []),
          ...replaced,
        ]),
      ],
    },
    outcome: await writeToEnvironments(environments, ({ environmentId }) =>
      update(environmentId, { usageLimitSources: { [ids.get(environmentId)!.id]: source } }),
    ),
  };
}

export const removeUsageSource = (
  cells: ReadonlyArray<UsageSourceCell>,
  update: UpdateUsageSources,
): Promise<EnvironmentWriteOutcome<ProvidersEnvironment>> =>
  writeToEnvironments(
    // One environment can have the same address twice, and one write removes both.
    [...new Set(cells.map(({ environment }) => environment))],
    ({ environmentId }) =>
      update(environmentId, {
        usageLimitSources: Object.fromEntries(
          cells.flatMap(({ environment, id }) =>
            environment.environmentId === environmentId ? [[id, null]] : [],
          ),
        ),
      }),
  );
