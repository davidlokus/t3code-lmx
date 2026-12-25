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
  type RefusedWrite,
  sortMatrixRows,
  writeToEnvironments,
} from "./environmentMatrix.ts";
import { type ProvidersEnvironment, providerSettingLock } from "./providersMatrix.ts";
import {
  isBlankSecretDraft,
  type SecretForUrl,
  secretForUrlOrSaved,
  type SecretSettingDraft,
  secretSettingDraft,
  secretSettingDraftValue,
  settingSecretSources,
} from "./secretRequest.ts";
import type { SwitchTarget } from "./scopedSwitch.ts";
import type { AtomCommandResult } from "./state/runtime.ts";

type UsageSources = ServerSettings["usageLimitSources"];
export type UsageSourceKind = UsageLimitSourceConfig["kind"];

export function usageSourceKindLabel(kind: UsageSourceKind, resolve: M = mSource): string {
  switch (kind) {
    case "cliproxy":
      return resolve(msg("CLIProxyAPI hub"));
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

/**
 * fork: What a source's form asks for. A fixed endpoint has no address to type, and a source read
 * from a local file has no key.
 */
export const usageSourceFields = (kind: UsageSourceKind) => ({
  url: !isFixedEndpointSource(kind),
  key: kind !== "omp" && kind !== "ollama",
});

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

/** fork: Only these two are read from a web address the user enters. */
const hasWebAddress = (kind: UsageSourceKind) => kind === "cliproxy" || kind === "http";

/** The name given to a source, or the host it is read from. */
export const usageSourceName = ({
  label,
  url,
  kind = "cliproxy",
  region,
}: Pick<UsageLimitSourceConfig, "label" | "url"> &
  Partial<Pick<UsageLimitSourceConfig, "kind" | "region">>): string =>
  label?.trim() ||
  (hasWebAddress(kind)
    ? parseUrl(url)?.host || url
    : displayUsageLimitSourceTarget({ kind, url, region }));

/** fork: An unnamed source of a known service goes by the service, which says more than its host. */
export const usageSourceTitle = (source: UsageLimitSourceConfig, resolve: M = mSource): string =>
  source.label?.trim() ||
  (hasWebAddress(source.kind)
    ? usageSourceName(source)
    : usageSourceKindLabel(source.kind, resolve));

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

/** Why a source can't be saved with this address, or null when it can. */
export function usageSourceUrlProblem(
  url: string,
  resolve: M = mSource,
  kind: UsageSourceKind = "cliproxy",
): string | null {
  if (url === "") return resolve(msg("Enter the address."));
  if (!hasWebAddress(kind)) return null;
  const endpoint = parseUrl(url);
  return endpoint !== null &&
    /^https?:$/.test(endpoint.protocol) &&
    !endpoint.username &&
    !endpoint.password
    ? null
    : resolve(msg("Enter an http:// or https:// URL without a user name or password."));
}

/** The other source an environment reads from this address, which can't be saved twice. */
export const usageSourceWithUrl = (
  sources: UsageSources,
  { kind, url }: Pick<UsageLimitSourceConfig, "kind" | "url">,
  /** The one being edited. */
  except: UsageLimitSourceId | undefined,
): UsageLimitSourceConfig | undefined =>
  // fork: accounts of one service share its fixed endpoint.
  isFixedEndpointSource(kind)
    ? undefined
    : Object.entries(sources).find(
        ([id, source]) => id !== except && source.kind === kind && source.url === url,
      )?.[1];

export const usageSourceUrlTaken = (source: UsageLimitSourceConfig, resolve: M = mSource): string =>
  resolve(msg`${{ name: usageSourceTitle(source, resolve) }} already uses this URL.`);

/** Why a source can't be saved with this key, or null when it can. */
export function usageSourceKeyProblem(
  kind: UsageSourceKind,
  key: SecretForUrl,
  resolve: M = mSource,
): string | null {
  if (key.refused) {
    return resolve(
      msg(
        "This secret was saved for the old URL. Pick another one, or remove this source and add it again.",
      ),
    );
  }
  if (kind === "http" || !usageSourceFields(kind).key || key.value !== "") return null;
  if (key.leftBehind) return usageSourceKeyNote(kind, resolve);
  return kind === "cliproxy"
    ? resolve(msg("Enter the management key."))
    : resolve(msg("Enter the API key."));
}

/** What the secret a source is read with is called. */
export function usageSourceKeyLabel(kind: UsageSourceKind, resolve: M = mSource): string {
  switch (kind) {
    case "http":
      return resolve(msg("Bearer token (optional)"));
    case "cliproxy":
      return resolve(msg("Management key"));
    case "copilot":
      return resolve(msg("GitHub token"));
    case "openaiApi":
      return resolve(msg("Admin API key"));
    default:
      return resolve(msg("API key"));
  }
}

/** Said while a new address leaves the saved key behind and none is entered. */
export const usageSourceKeyNote = (kind: UsageSourceKind, resolve: M = mSource): string =>
  kind === "http"
    ? resolve(
        msg("The saved token isn't sent to a new URL. Enter it again if the new URL needs it."),
      )
    : resolve(msg("The saved key isn't sent to a new URL. Enter it again."));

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

/** Why an environment couldn't read a source it has turned on. */
export const usageSourceError = ({ environment, id, source }: UsageSourceCell) =>
  source.enabled
    ? environment.config?.usageLimitSources?.find((reading) => reading.id === id)?.error
    : undefined;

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
      const label = cells.map(({ source }) => source.label?.trim()).find(Boolean);
      const name = usageSourceName({ ...source, label });
      return {
        key,
        kind,
        url,
        cells,
        name,
        // Two unnamed sources on one host only differ in their address.
        grid: { name, detail: url },
        states: new Map<EnvironmentId, MatrixState>([
          ...unread,
          ...cells.map((cell): readonly [EnvironmentId, MatrixState] => [
            cell.environment.environmentId,
            usageSourceError(cell) !== undefined
              ? { kind: "failed", text: msg("Couldn't read limits") }
              : { kind: cell.source.enabled ? "on" : "off" },
          ]),
        ]),
        added: new Set(cells.map(({ environment }) => environment.environmentId)),
      };
    }),
  );
}

/** The second line of a plain row: why its limits can't be read, or what it is. */
export function usageSourceRowNote(
  { kind, url, cells }: UsageSourceRow,
  resolve: M = mSource,
): { readonly tone: "danger" | "muted"; readonly text: string } {
  const error = cells.map(usageSourceError).find((text) => text !== undefined);
  return error === undefined
    ? { tone: "muted", text: `${usageSourceKindLabel(kind, resolve)} · ${url}` }
    : { tone: "danger", text: error };
}

/** Why a session can't change an environment's sources, in one short line, or null when it can. */
export const usageSourceLock = (
  environment: ProvidersEnvironment,
  /** One of them, or all when left out. */
  id = "",
) => providerSettingLock(environment, `usageLimitSources.${id}`);

interface SentUsageSource {
  readonly source: UsageLimitSourceConfig;
  /** Where the same one was before, so finding it there later proves nothing. */
  readonly had: ReadonlyArray<EnvironmentId>;
}

export interface UsageSourceForm {
  /** Null while adding one. */
  readonly editing: UsageSourceRow | null;
  readonly kind: UsageSourceKind;
  readonly url: string;
  readonly label: string;
  readonly key: SecretSettingDraft;
  readonly attempted: boolean;
  readonly choice: EnvironmentFormChoice<ProvidersEnvironment, SentUsageSource>;
}

const NO_KEY = secretSettingDraft(undefined);

export function usageSourceForm(
  environments: ReadonlyArray<ProvidersEnvironment>,
  editing: UsageSourceRow | null,
): UsageSourceForm {
  const cells = editing?.cells ?? [];
  const [only, ...others] = cells;
  return {
    editing,
    kind: editing?.kind ?? "cliproxy",
    // fork: a row shows where a source reads from, which isn't always the saved address.
    url: cells[0]?.source.url ?? "",
    label: cells.map(({ source }) => source.label).find(Boolean) ?? "",
    // A reference names a secret of one environment.
    key:
      only === undefined || others.length > 0
        ? NO_KEY
        : secretSettingDraft(only.source.managementKey),
    attempted: false,
    choice: environmentFormChoice(
      editing !== null
        ? cells.map(({ environment }) => environment.environmentId)
        : environments.length === 1
          ? [environments[0]!.environmentId]
          : [],
    ),
  };
}

/** A reference names a secret of one environment, so it goes once the environments change. */
export const toggleUsageSourceEnvironment = (
  form: UsageSourceForm,
  environmentId: EnvironmentId,
): UsageSourceForm => ({
  ...form,
  key: form.key.sourceId === null ? form.key : NO_KEY,
  choice: toggleFormEnvironment(form.choice, environmentId),
});

export function hasUsageSourceInput({ editing, url, label, key }: UsageSourceForm): boolean {
  const opened = usageSourceForm([], editing);
  return (
    url.trim() !== opened.url ||
    label.trim() !== opened.label ||
    (key.sourceId === null
      ? !isBlankSecretDraft(key)
      : key.sourceId !== opened.key.sourceId || key.text !== opened.key.text)
  );
}

export type UsageSourceProblem = "url" | "key";

const sameSource = (held: UsageLimitSourceConfig, sent: UsageLimitSourceConfig) =>
  held.kind === sent.kind && held.url === sent.url && (held.label ?? "") === (sent.label ?? "");

/** What the form shows, from the environments as they are now. */
export function usageSourceView(
  form: UsageSourceForm,
  environments: ReadonlyArray<ProvidersEnvironment>,
  resolve: M = mSource,
) {
  const { editing } = form;
  const region = editing?.cells[0]?.source.region; // fork:
  const { attempt } = form.choice;
  const cellOn = ({ environmentId }: ProvidersEnvironment) =>
    editing?.cells.find(({ environment }) => environment.environmentId === environmentId);
  const targets = environmentFormTargets({
    environments,
    choice: form.choice,
    // A reply can get lost after the write landed.
    landed: (attempt?.outcome.failed ?? []).flatMap(({ environment: { environmentId } }) => {
      const now = environments.find((entry) => entry.environmentId === environmentId);
      const { source, had } = attempt!.draft;
      return !had.includes(environmentId) &&
        Object.values(now?.config?.settings.usageLimitSources ?? {}).some((held) =>
          sameSource(held, source),
        )
        ? [environmentId]
        : [];
    }),
    ready: ({ config }) => config !== null,
    lock: (environment) => usageSourceLock(environment, cellOn(environment)?.id),
    lists: (environment) => editing === null || cellOn(environment) !== undefined,
  });
  const picked = targets.listed.flatMap((entry) => (entry.picked ? [entry.environment] : []));
  // As they are now, or as they were when the form opened while an environment is offline.
  const saved = picked.flatMap((environment) => {
    const cell = cellOn(environment);
    return cell === undefined
      ? []
      : [readSource(environment.config?.settings.usageLimitSources ?? {}, cell.id) ?? cell.source];
  });
  const secretSources =
    picked.length === 1
      ? settingSecretSources(picked[0]!.config, saved[0]?.managementKey, resolve)
      : [];
  const url = form.url.trim();
  const label = form.label.trim();
  const key = secretSettingDraftValue(form.key, secretSources);
  const managementKey = typeof key === "string" ? key.trim() : key;
  const problems = new Map<UsageSourceProblem, string>();
  const taken = targets.chosen.flatMap(
    (environment) =>
      usageSourceWithUrl(
        environment.config?.settings.usageLimitSources ?? {},
        { kind: form.kind, url },
        cellOn(environment)?.id,
      ) ?? [],
  )[0];
  const urlProblem =
    usageSourceUrlProblem(url, resolve, form.kind) ??
    (taken && usageSourceUrlTaken(taken, resolve));
  if (urlProblem !== undefined) problems.set("url", urlProblem);
  const keys = (saved.length === 0 ? [null] : saved).map((held) =>
    secretForUrlOrSaved(
      held && { url: held.url, secret: held.managementKey },
      url,
      managementKey ?? "",
    ),
  );
  if (managementKey === undefined) {
    problems.set(
      "key",
      secretSources.find(({ id }) => id === form.key.sourceId)?.invalidReferenceMessage ??
        resolve(msg("Enter a valid secret reference.")),
    );
  } else {
    const keyProblem = keys
      .map((entry) => usageSourceKeyProblem(form.kind, entry, resolve))
      .find((problem) => problem !== null);
    if (keyProblem !== undefined) problems.set("key", keyProblem);
  }
  return {
    targets,
    secretSources,
    problems,
    /** Whether a key is saved for this address, which stays unless another is typed. */
    storedKey: keys.some(({ stored }) => stored),
    keyNote:
      managementKey === "" && keys.some(({ leftBehind }) => leftBehind)
        ? usageSourceKeyNote(form.kind, resolve)
        : null,
    source:
      problems.size > 0 || managementKey === undefined
        ? null
        : ({
            kind: form.kind,
            ...(region === undefined ? {} : { region }),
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

const readSource = (sources: UsageSources, id: UsageLimitSourceId) =>
  Object.hasOwn(sources, id) ? sources[id] : undefined;

const REMOVED: RefusedWrite = { refused: msg("This usage source no longer exists.") };

/** Adds the source to each environment, or saves the edited one there. */
export async function saveUsageSource(
  environments: ReadonlyArray<ProvidersEnvironment>,
  { editing, choice }: UsageSourceForm,
  source: UsageLimitSourceConfig,
  /** The environment's sources now, not when the form last rendered. */
  currentSources: (environmentId: EnvironmentId) => UsageSources | undefined,
  update: UpdateUsageSources,
): Promise<{
  readonly sent: SentUsageSource;
  readonly outcome: EnvironmentWriteOutcome<ProvidersEnvironment>;
}> {
  const sent: SentUsageSource = {
    source,
    // The last try can have failed on an environment this one leaves out.
    had: [
      ...new Set([
        ...(choice.attempt && sameSource(choice.attempt.draft.source, source)
          ? choice.attempt.draft.had
          : []),
        ...environments.flatMap(({ environmentId }) =>
          Object.values(currentSources(environmentId) ?? {}).some((held) =>
            sameSource(held, source),
          )
            ? [environmentId]
            : [],
        ),
      ]),
    ],
  };
  const outcome = await writeToEnvironments(environments, async ({ environmentId }) => {
    const current = currentSources(environmentId) ?? {};
    const id =
      editing === null
        ? usageSourceId(source.url, current, source.kind, source.region)
        : editing.cells.find(({ environment }) => environment.environmentId === environmentId)?.id;
    const saved = id === undefined ? undefined : readSource(current, id);
    // Saving would add back one that was removed meanwhile.
    if (id === undefined || (editing !== null && saved === undefined)) return REMOVED;
    return update(environmentId, {
      usageLimitSources: {
        [id]: {
          ...source,
          managementKey: secretForUrlOrSaved(
            saved === undefined ? null : { url: saved.url, secret: saved.managementKey },
            source.url,
            source.managementKey,
          ).value,
          enabled: editing === null || (saved?.enabled ?? true),
        },
      },
    });
  });
  return { sent, outcome };
}

/** One per environment, which can have the same address twice. */
export const usageSourceSwitchTargets = ({
  cells,
}: UsageSourceRow): ReadonlyArray<SwitchTarget<ProvidersEnvironment>> => [
  ...new Map(
    cells
      .filter(({ environment }) => environment.online)
      .map(({ environment, id, source }) => {
        const lock = usageSourceLock(environment, id);
        return [
          environment.environmentId,
          { environment, on: source.enabled, blocked: { on: lock, off: lock } },
        ] as const;
      }),
  ).values(),
];

export const setUsageSourceEnabled = (
  { cells }: UsageSourceRow,
  { environmentId }: ProvidersEnvironment,
  enabled: boolean,
  update: UpdateUsageSources,
) =>
  update(environmentId, {
    usageLimitSources: Object.fromEntries(
      cells.flatMap(({ environment, id, source }) =>
        environment.environmentId === environmentId ? [[id, { ...source, enabled }]] : [],
      ),
    ),
  });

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
