// oxlint-disable effecttsgo/node-builtin-import -- canonical OMP cache paths are checked during atomic publication.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type {
  ProviderInstanceConfig,
  ProviderDriverKind,
} from "@t3tools/contracts/providerInstance";
import {
  HttpQuotaResponse,
  UsageLimitSourceError,
  type UsageLimitSourceConsumeResetCreditInput,
  type ProviderConsumeResetCreditResult,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts/providerUsageLimits";
import type { SecretReference } from "@t3tools/contracts/secretReference";
import {
  DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL,
  resolveProviderInstanceEnabled,
  UsageLimitSourceConfig,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { settingsSecretLiteral } from "@t3tools/contracts/settingsSecretValue";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import {
  ompBaseEnvironment,
  resolveOmpInstancePaths,
  resolveOmpLaunchArgs,
  type OmpInstancePaths,
} from "@t3tools/provider-omp/server";
import { OmpSettings } from "@t3tools/provider-omp/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveServerBackgroundActivitySettings } from "@t3tools/shared/backgroundActivitySettings";
import { hubRoutes, windowLimitsModel } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClientError from "effect/http/HttpClientError";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as SecretResolverLayer from "../secrets/SecretResolver.ts";
import { resolveSettingsSecrets } from "../secrets/settingsSecretValue.ts";
import * as Settings from "../serverSettings.ts";
import { makeCliproxyApi, normalizeCliproxyHubUrl } from "./cliproxyApi.ts";
// fork: Opt-in read-only local claude-swap quota cache reader.
import { readClaudeSwapUsage } from "./localSources/claudeSwap.ts";
import { COPILOT_USAGE_ENDPOINT, readCopilotUsage } from "./sources/copilot.ts";
import { kimiUsageEndpoint, readKimiUsage } from "./sources/kimi.ts";
import {
  readOllamaKeyGenerationSync,
  readOllamaKeyIdentity,
  readOllamaUsage,
  resolveOllamaKeyPath,
} from "./sources/ollama.ts";
import { OPENAI_API_COSTS_ENDPOINT, readOpenAiApiUsage } from "./sources/openaiApi.ts";
import { OPENROUTER_USAGE_ORIGIN, readOpenRouterUsage } from "./sources/openrouter.ts";
import { readOmpUsage, resolveOmpDbPath } from "./sources/omp.ts";
import { readZaiUsage, zaiUsageOrigin } from "./sources/zai.ts";

export type ReadQuotaJson = (
  url: string,
  headers: Readonly<Record<string, string>>,
  options?: { readonly method?: "GET" | "POST" },
) => Effect.Effect<{ readonly status: number; readonly body?: unknown } | undefined>;

const decodeHttpQuota = Schema.decodeUnknownEffect(HttpQuotaResponse);
const decodeQuotaJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const readQuotaBody = Effect.fn("UsageLimitSources.readQuotaBody")(function* (
  response: HttpClientResponse.HttpClientResponse,
) {
  let bytes = 0;
  const text = yield* response.stream.pipe(
    Stream.mapEffect((chunk) => {
      bytes += chunk.byteLength;
      return bytes > 1024 * 1024
        ? Effect.fail(
            new HttpClientError.DecodeError({
              request: response.request,
              response,
              description: "Usage quota response exceeds 1 MiB.",
            }),
          )
        : Effect.succeed(chunk);
    }),
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (text, chunk) => text + chunk,
    ),
  );
  return yield* decodeQuotaJson(text);
});

export class UsageLimitSources extends Context.Service<
  UsageLimitSources,
  {
    readonly current: Effect.Effect<ReadonlyArray<UsageLimitSourceSnapshot>>;
    readonly streamChanges: Stream.Stream<ReadonlyArray<UsageLimitSourceSnapshot>>;
    readonly refresh: Effect.Effect<void>;
    readonly consumeResetCredit: (
      input: UsageLimitSourceConsumeResetCreditInput,
    ) => Effect.Effect<ProviderConsumeResetCreditResult, UsageLimitSourceError>;
  }
>()("t3/usage/UsageLimitSources") {}

function sourceLabel(id: string, config: UsageLimitSourceConfig): string {
  if (config.label) return config.label;
  switch (config.kind) {
    case "omp":
      return "OMP Local Cache";
    case "kimi":
      return "Kimi Code";
    case "zai":
      return "Z.ai / BigModel";
    case "openrouter":
      return "OpenRouter";
    case "copilot":
      return "GitHub Copilot";
    case "ollama":
      return "Ollama Cloud";
    case "openaiApi":
      return "OpenAI API";
  }
  const fallback = id.trim() || "Usage limit source";
  try {
    return new URL(config.url).host || fallback;
  } catch {
    return fallback;
  }
}

interface SourceReading {
  // HTTP query strings, credential digests, and local paths belong to cache identity, not wire snapshots.
  readonly target: string;
  // Optional verified scope (e.g. Copilot seat org) so partial fallbacks never borrow across scopes.
  readonly scope?: string | undefined;
  readonly snapshot: UsageLimitSourceSnapshot;
}

function isCopilotOrgBalanceId(id: string): boolean {
  return id.startsWith("org-credits-") || id.startsWith("org-spend-");
}

/**
 * A refused read of one account keeps its last good reading, as provider probes keep their bars
 * (see ServerProviderUsageLimits); a reading with none to keep stays listed as unreadable.
 */
function keepLastGoodReadings(
  previous: readonly SourceReading[],
  next: readonly SourceReading[],
): readonly SourceReading[] {
  return next.map((reading) => {
    const source = reading.snapshot;
    const beforeEntry = previous.find(
      (candidate) =>
        candidate.snapshot.id === source.id &&
        candidate.snapshot.kind === source.kind &&
        candidate.target === reading.target,
    );
    const before = beforeEntry?.snapshot;
    if (!before) return reading;
    // A valid seat response that switched or cleared its org scope must never lend prior org data.
    const scopeChanged =
      reading.scope !== undefined &&
      beforeEntry.scope !== undefined &&
      reading.scope !== beforeEntry.scope;
    if (
      !scopeChanged &&
      source.error &&
      source.quotaAccounts === undefined &&
      source.accounts.length === 0 &&
      (before.quotaAccounts?.length || (source.kind === "omp" && before.accounts.length > 0))
    ) {
      return {
        ...reading,
        ...(beforeEntry.scope === undefined ? {} : { scope: beforeEntry.scope }),
        snapshot: {
          ...source,
          ...(source.kind === "omp" && before.accounts.length > 0
            ? { accounts: before.accounts }
            : {}),
          ...(before.quotaAccounts?.length ? { quotaAccounts: before.quotaAccounts } : {}),
        },
      };
    }
    if (
      source.kind === "copilot" &&
      source.error &&
      source.quotaAccounts?.length === 1 &&
      reading.scope !== undefined &&
      beforeEntry.scope === reading.scope
    ) {
      const priorOrgBalances = (before.quotaAccounts?.[0]?.balances ?? []).filter((balance) =>
        isCopilotOrgBalanceId(balance.id),
      );
      if (priorOrgBalances.length > 0) {
        const account = source.quotaAccounts[0]!;
        const currentBalances = account.balances ?? [];
        const existingIds = new Set(currentBalances.map((balance) => balance.id));
        const mergedBalances = [
          ...currentBalances,
          ...priorOrgBalances.filter((balance) => !existingIds.has(balance.id)),
        ];
        return {
          ...reading,
          snapshot: {
            ...source,
            quotaAccounts: [{ ...account, balances: mergedBalances }],
          },
        };
      }
    }
    if (source.kind !== "cliproxy" || source.accounts.length === 0) return reading;
    const accounts = source.accounts.map((account) => {
      if (account.usageLimits.unavailable?.reason !== "probeFailed") return account;
      // Without a listed login, a reused auth file name cannot be told apart from the old one.
      if (account.email === undefined && account.workspaceId === undefined) return account;
      const last = before.accounts.find(
        (candidate) =>
          candidate.id === account.id &&
          candidate.driver === account.driver &&
          // Fingerprinted Antigravity readings omit the listed identity, so they are never lent.
          candidate.usageLimits.credentialFingerprint === undefined &&
          candidate.email === account.email &&
          candidate.workspaceId === account.workspaceId,
      );
      if (!last || last.usageLimits.unavailable) return account;
      // Only the reading is lent; an unread model list stays unknown.
      return { ...last, models: account.models };
    });
    return { ...reading, snapshot: { ...source, accounts } };
  });
}

function samePlainValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    for (let index = 0; index < left.length; index += 1) {
      if (!samePlainValue(left[index], right[index])) return false;
    }
    return true;
  }
  const before = left as Record<string, unknown>;
  const after = right as Record<string, unknown>;
  for (const key of Object.keys(before)) {
    if (!samePlainValue(before[key], Object.hasOwn(after, key) ? after[key] : undefined)) {
      return false;
    }
  }
  for (const key of Object.keys(after)) {
    if (!Object.hasOwn(before, key) && after[key] !== undefined) {
      return false;
    }
  }
  return true;
}

function missingManagementKey(config: UsageLimitSourceConfig): string {
  const label =
    config.kind === "cliproxy"
      ? "management key"
      : config.kind === "openaiApi"
        ? "OpenAI organization Admin API key"
        : "API key";
  return typeof config.managementKey === "string"
    ? `No ${label} configured.`
    : `Could not read the ${label} from its secret provider.`;
}

// Reject control characters and non-ISO-8859-1 bytes before Fetch Headers validation can throw with raw secrets.
function hasValidHttpHeaderValues(headers: Readonly<Record<string, string>>): boolean {
  for (const [name, value] of Object.entries(headers)) {
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) return false;
    if (/[\u0000-\u001f\u007f]|[^\u0000-\u00ff]/.test(value)) return false;
  }
  return true;
}

function sameSecretField(
  left: UsageLimitSourceConfig["managementKey"],
  right: UsageLimitSourceConfig["managementKey"],
): boolean {
  if (typeof left === "string" || typeof right === "string") return left === right;
  return left.provider === right.provider && left.reference === right.reference;
}

function sameSourceConfig(left: UsageLimitSourceConfig, right: UsageLimitSourceConfig): boolean {
  return (
    left.kind === right.kind &&
    left.url === right.url &&
    left.label === right.label &&
    left.region === right.region &&
    left.enabled === right.enabled &&
    sameSecretField(left.managementKey, right.managementKey)
  );
}

function sameJsonValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== typeof right || left === null || right === null || typeof left !== "object") {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameJsonValue(item, right[index]))
    );
  }
  const leftObj = left as Record<string, unknown>;
  const rightObj = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftObj);
  const rightKeys = Object.keys(rightObj);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) => Object.hasOwn(rightObj, key) && sameJsonValue(leftObj[key], rightObj[key]),
    )
  );
}

function managementKeyReference(config: UsageLimitSourceConfig): SecretReference | undefined {
  return config.kind !== "ollama" && typeof config.managementKey !== "string"
    ? config.managementKey
    : undefined;
}

// fork: Virtual snapshot ID for opt-in read-only local claude-swap cache accounts.
const CLAUDE_SWAP_SOURCE_ID = UsageLimitSourceId.make("claude-swap-local");

const decodeOmpSettings = Schema.decodeUnknownOption(OmpSettings);

interface OmpInstanceSource {
  readonly id: UsageLimitSourceId;
  readonly label: string;
  readonly paths: OmpInstancePaths;
}

type OmpInstanceEntry = readonly [id: string, instance: ProviderInstanceConfig];
type UsageSourceSettings = Pick<ServerSettings, "usageLimitSources" | "secretProviders"> & {
  readonly claudeSwapEnabled: boolean;
  readonly ompInstances: readonly OmpInstanceEntry[];
};

function enabledOmpInstances(
  providerInstances: ServerSettings["providerInstances"],
): readonly OmpInstanceEntry[] {
  return Object.entries(providerInstances).filter(
    ([, instance]) => instance.driver === "omp" && resolveProviderInstanceEnabled(instance),
  );
}

function sameOmpInstances(
  before: readonly OmpInstanceEntry[],
  after: readonly OmpInstanceEntry[],
): boolean {
  return (
    before.length === after.length &&
    before.every(([id, instance], index) => {
      const [nextId, next] = after[index]!;
      return (
        id === nextId &&
        instance.enabled === next.enabled &&
        instance.displayName === next.displayName &&
        sameJsonValue(instance.config, next.config) &&
        sameJsonValue(instance.environment, next.environment)
      );
    })
  );
}

function resolveOmpCacheFile(dbPath: string) {
  try {
    return { target: NodeFS.realpathSync(dbPath), missing: false };
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    return { target: NodePath.resolve(dbPath), missing: code === "ENOENT" || code === "ENOTDIR" };
  }
}

function sameUsageSourcesAndReferencedProviders(
  before: UsageSourceSettings,
  after: UsageSourceSettings,
): boolean {
  if (
    before.claudeSwapEnabled !== after.claudeSwapEnabled ||
    !sameOmpInstances(before.ompInstances, after.ompInstances)
  ) {
    return false;
  }
  const beforeEntries = Object.entries(before.usageLimitSources);
  const afterEntries = Object.entries(after.usageLimitSources);
  if (beforeEntries.length !== afterEntries.length) return false;
  const referencedProviders = new Set<string>();
  for (const [id, afterConfig] of afterEntries) {
    const beforeConfig = before.usageLimitSources[id as UsageLimitSourceId];
    if (!beforeConfig || !sameSourceConfig(beforeConfig, afterConfig)) return false;
    const reference = managementKeyReference(afterConfig);
    if (afterConfig.enabled && reference) referencedProviders.add(reference.provider);
  }
  for (const providerId of referencedProviders) {
    const beforeProvider =
      before.secretProviders[providerId as keyof ServerSettings["secretProviders"]];
    const afterProvider =
      after.secretProviders[providerId as keyof ServerSettings["secretProviders"]];
    if (!sameJsonValue(beforeProvider, afterProvider)) return false;
  }
  return true;
}

function resolveSourceEndpoint(
  config: UsageLimitSourceConfig,
  resolveOmpPath: (url: string) => string | null,
): {
  readonly webUrl: URL | null;
  readonly hubOrigin: string | undefined;
  readonly hubEndpoint: string | undefined;
  readonly target: string;
} {
  if (config.kind === "cliproxy") {
    const normalized = normalizeCliproxyHubUrl(config.url);
    const url = URL.parse(config.url);
    if (url) url.hash = "";
    return {
      webUrl: normalized ? url : null,
      hubOrigin: normalized?.origin,
      hubEndpoint: normalized?.endpoint,
      target: normalized?.endpoint ?? url?.href ?? config.url,
    };
  }
  const url = config.kind === "http" ? URL.parse(config.url) : null;
  const webUrl = url && /^https?:$/.test(url.protocol) ? url : null;
  if (url) url.hash = "";
  const target = (() => {
    switch (config.kind) {
      case "omp":
        return resolveOmpPath(config.url) ?? "";
      case "kimi":
        return kimiUsageEndpoint(config.region);
      case "zai":
        return zaiUsageOrigin(config.region);
      case "openrouter":
        return OPENROUTER_USAGE_ORIGIN;
      case "copilot":
        return COPILOT_USAGE_ENDPOINT;
      case "ollama":
        return resolveOllamaKeyPath(config.url);
      case "openaiApi":
        return OPENAI_API_COSTS_ENDPOINT;
      case "http":
        return url?.href ?? config.url;
    }
  })();
  return { webUrl, hubOrigin: undefined, hubEndpoint: undefined, target };
}

function ollamaCacheTarget(path: string, keyIdentity: string | undefined): string {
  return `${path}\0${keyIdentity ?? "unresolved"}`;
}

// Each hub read makes management calls for every account, so minute-long health checks read it less often.
const HUB_AUTOMATIC_READ_INTERVAL_MS = 5 * 60_000;

/** @public */
export const make = Effect.gen(function* () {
  const api = yield* makeCliproxyApi;
  const digest = yield* Digest.Digest;
  const http = yield* HttpClient.HttpClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settingsService = yield* Settings.ServerSettingsService;
  const secrets = yield* SecretResolver.SecretResolver;
  const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const hostEnvironment = yield* HostProcess.Environment;
  const resolveOmpPath = (url: string) => resolveOmpDbPath(url, hostEnvironment, homeDirectory);
  const resolveEndpoint = (config: UsageLimitSourceConfig) =>
    resolveSourceEndpoint(config, resolveOmpPath);

  const resolveOmpSources = Effect.fn("UsageLimitSources.resolveOmpSources")(function* (
    settings: ServerSettings,
  ) {
    const instances = enabledOmpInstances(settings.providerInstances);
    const sources: OmpInstanceSource[] = [];
    if (instances.length === 0) return sources;
    const base = ompBaseEnvironment(hostEnvironment);
    for (const [id, instance] of instances) {
      const config = decodeOmpSettings(instance.config ?? {});
      if (Option.isNone(config)) continue;
      const launch = resolveOmpLaunchArgs(config.value.launchArgs);
      if (!launch.ok) continue;
      const env = yield* mergeProviderInstanceEnvironment(instance.environment, base);
      const paths = yield* resolveOmpInstancePaths(config.value, launch.args, env).pipe(
        Effect.provideService(Path.Path, path),
      );
      if (paths === null) continue;
      sources.push({
        id: UsageLimitSourceId.make(`omp-instance:${id}`),
        label: instance.displayName?.trim() || (paths.profile ? `omp (${paths.profile})` : "omp"),
        paths,
      });
    }
    return sources;
  });

  const selectOmpSources = (settings: ServerSettings, instances: readonly OmpInstanceSource[]) => {
    const selected = new Map<UsageLimitSourceId, { target: string; label: string }>();
    if (instances.length === 0) return selected;
    const claimed = new Set<string>();
    for (const config of Object.values(settings.usageLimitSources)) {
      if (!config.enabled || config.kind !== "omp") continue;
      const dbPath = resolveOmpPath(config.url);
      if (dbPath !== null) claimed.add(resolveOmpCacheFile(dbPath).target);
    }
    for (const { id, label, paths } of instances) {
      if (settings.usageLimitSources[id]?.enabled) continue;
      const { target, missing } = resolveOmpCacheFile(paths.dbPath);
      if (missing || claimed.has(target)) continue;
      claimed.add(target);
      selected.set(id, { target, label });
    }
    return selected;
  };

  const readSecretRevision = (reference: SecretReference | undefined) =>
    reference === undefined || secrets.revision === undefined
      ? Effect.undefined
      : secrets.revision(reference);
  const readManagementKey = Effect.fn("UsageLimitSources.readManagementKey")(function* (
    config: UsageLimitSourceConfig,
  ) {
    const resolved = yield* resolveSettingsSecrets(secrets, UsageLimitSourceConfig, config);
    return settingsSecretLiteral(resolved.managementKey);
  });
  const resolveAuthIdentity = Effect.fn("UsageLimitSources.resolveAuthIdentity")(function* (
    config: UsageLimitSourceConfig,
    managementKey: string,
  ) {
    return managementKey.length > 0
      ? `key:${yield* digest
          .digest(Digest.sha256, new TextEncoder().encode(managementKey))
          .pipe(Effect.map(Hex.encode), Effect.orDie)}`
      : typeof config.managementKey === "string"
        ? "none"
        : "unresolved";
  });
  const resolveCacheTarget = Effect.fn("UsageLimitSources.resolveCacheTarget")(function* (
    config: UsageLimitSourceConfig,
  ) {
    const { target } = resolveEndpoint(config);
    if (config.kind === "omp") return target;
    if (config.kind === "ollama") {
      const keyIdentity = yield* readOllamaKeyIdentity(target).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
      );
      return ollamaCacheTarget(target, keyIdentity);
    }
    const managementKey = yield* readManagementKey(config);
    const authIdentity = yield* resolveAuthIdentity(config, managementKey);
    return `${target}\0${authIdentity}`;
  });
  const requestQuotaJson = Effect.fn("UsageLimitSources.requestQuotaJson")(function* (
    url: string,
    headers: Readonly<Record<string, string>>,
    options?: Parameters<ReadQuotaJson>[2],
  ) {
    if (!hasValidHttpHeaderValues(headers)) return undefined;
    const request = (options?.method === "POST" ? HttpClientRequest.post : HttpClientRequest.get)(
      url,
      { headers: { Accept: "application/json", ...headers } },
    );
    return yield* http.execute(request).pipe(
      Effect.flatMap((response) =>
        response.status >= 200 && response.status < 300
          ? readQuotaBody(response).pipe(Effect.map((body) => ({ status: response.status, body })))
          : Effect.succeed({ status: response.status, body: undefined }),
      ),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.timeout("10 seconds"),
      // Suppress raw HTTP child spans so transport exceptions cannot export secret-bearing causes.
      Effect.withTracerEnabled(false),
      Effect.orElseSucceed(() => undefined),
    );
  });
  let state: {
    readonly readings: readonly SourceReading[];
    readonly snapshots: readonly UsageLimitSourceSnapshot[];
  } = { readings: [], snapshots: [] };
  const changes = yield* Effect.acquireRelease(
    PubSub.unbounded<ReadonlyArray<UsageLimitSourceSnapshot>>(),
    PubSub.shutdown,
  );

  const readSource = Effect.fn("UsageLimitSources.readSource")(function* (
    id: UsageLimitSourceId,
    config: UsageLimitSourceConfig,
  ) {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const { webUrl, hubOrigin, hubEndpoint, target } = resolveEndpoint(config);
    const base = {
      id,
      kind: config.kind,
      label: sourceLabel(id, config),
      ...(hubOrigin !== undefined && hubEndpoint !== undefined
        ? { origin: hubOrigin, endpoint: hubEndpoint }
        : {}),
      // A token or query can scope the dataset, and neither may reach clients, so only an
      // anonymous bare URL names a source that environments share. Its path is kept as is.
      ...(config.kind === "http" && webUrl && !webUrl.search && config.managementKey === ""
        ? { endpoint: `${webUrl.origin}${webUrl.pathname}` }
        : {}),
      checkedAt,
    } as const;
    const finish = (
      result: Pick<
        UsageLimitSourceSnapshot,
        "accounts" | "quotaAccounts" | "unreadProviders" | "error"
      >,
      cacheTarget = target,
      scope?: string,
    ): SourceReading => ({
      target: cacheTarget,
      ...(scope === undefined ? {} : { scope }),
      snapshot: { ...base, ...result },
    });
    if (config.kind === "omp") {
      return finish(
        target ? yield* readOmpUsage(target) : { accounts: [], error: "Invalid OMP profile name." },
      );
    }
    if (config.kind === "ollama") {
      const { keyIdentity, result } = yield* readOllamaUsage(target, requestQuotaJson).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
      );
      return finish(result, ollamaCacheTarget(target, keyIdentity));
    }
    const managementKey = yield* readManagementKey(config);
    const authIdentity = yield* resolveAuthIdentity(config, managementKey);
    const credentialedTarget = `${target}\0${authIdentity}`;
    if (config.kind === "http") {
      if (!webUrl || webUrl.username || webUrl.password) {
        return finish(
          { accounts: [], error: "Invalid HTTP quota source URL." },
          credentialedTarget,
        );
      }
      if (typeof config.managementKey !== "string" && !managementKey) {
        return finish(
          { accounts: [], error: "Could not resolve the quota source token." },
          credentialedTarget,
        );
      }
      const result = yield* requestQuotaJson(
        target,
        managementKey ? { Authorization: `Bearer ${managementKey}` } : {},
      ).pipe(
        Effect.flatMap((response) => decodeHttpQuota(response?.body)),
        Effect.result,
      );
      return finish(
        result._tag === "Success"
          ? { accounts: [], quotaAccounts: result.success.accounts }
          : { accounts: [], error: "Could not read the HTTP quota source." },
        credentialedTarget,
      );
    }
    if (managementKey.length === 0) {
      return finish({ accounts: [], error: missingManagementKey(config) }, credentialedTarget);
    }
    switch (config.kind) {
      case "kimi":
        return finish(
          yield* readKimiUsage(target, managementKey, requestQuotaJson),
          credentialedTarget,
        );
      case "zai":
        return finish(
          yield* readZaiUsage(target, managementKey, requestQuotaJson),
          credentialedTarget,
        );
      case "openrouter":
        return finish(
          yield* readOpenRouterUsage(managementKey, requestQuotaJson),
          credentialedTarget,
        );
      case "copilot": {
        const { seatScope, result } = yield* readCopilotUsage(managementKey, requestQuotaJson);
        return finish(result, credentialedTarget, seatScope);
      }
      case "openaiApi":
        return finish(
          yield* readOpenAiApiUsage(managementKey, requestQuotaJson),
          credentialedTarget,
        );
      case "cliproxy": {
        const accounts = yield* api
          .readAccounts({ url: config.url, managementKey })
          .pipe(Effect.result);
        if (accounts._tag === "Failure") {
          yield* Effect.logDebug("usage limit source read failed", { id, cause: accounts.failure });
          return finish({ accounts: [], error: accounts.failure.detail }, credentialedTarget);
        }
        const { unreadProviders } = accounts.success;
        return finish(
          {
            accounts: accounts.success.accounts,
            ...(unreadProviders.length > 0 ? { unreadProviders } : {}),
          },
          credentialedTarget,
        );
      }
    }
  });

  const commitState = (
    snapshots: readonly UsageLimitSourceSnapshot[],
    retained: readonly SourceReading[],
  ): readonly UsageLimitSourceSnapshot[] | undefined => {
    const changed = !samePlainValue(state.snapshots, snapshots);
    state = { readings: retained, snapshots };
    return changed ? snapshots : undefined;
  };

  // Serialize refreshes so slow old-settings reads cannot resurrect removed sources after newer refreshes.
  const refreshLock = yield* Semaphore.make(1);
  const refreshSources = Effect.fn("UsageLimitSources.refresh")(
    function* (automatic: boolean) {
      const settings = yield* settingsService.getSettings.pipe(
        Effect.orElseSucceed((): ServerSettings | null => null),
      );
      const entries = Object.entries(settings?.usageLimitSources ?? {}).filter(
        ([, config]) => config.enabled,
      );
      const ompSources = settings === null ? [] : yield* resolveOmpSources(settings);
      const ompReadings = yield* Effect.forEach(
        settings === null ? [] : selectOmpSources(settings, ompSources),
        ([id, { target, label }]) =>
          Effect.gen(function* () {
            const checkedAt = DateTime.formatIso(yield* DateTime.now);
            const reading = yield* readOmpUsage(target);
            return {
              target,
              snapshot: { id, kind: "omp", label, checkedAt, ...reading },
            } satisfies SourceReading;
          }),
      );
      const previousReadings = state.readings;
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const results = yield* Effect.forEach(
        entries,
        ([id, config]) =>
          Effect.gen(function* () {
            const sourceId = id as UsageLimitSourceId;
            if (automatic && config.kind === "cliproxy") {
              const currentTarget = yield* resolveCacheTarget(config);
              const last = previousReadings.find(
                (entry) => entry.snapshot.id === sourceId && entry.target === currentTarget,
              );
              if (
                last !== undefined &&
                nowMs - Date.parse(last.snapshot.checkedAt) < HUB_AUTOMATIC_READ_INTERVAL_MS
              ) {
                return { id, config, reading: last };
              }
            }
            const reading = yield* readSource(sourceId, config);
            return { id, config, reading };
          }),
        { concurrency: "unbounded" },
      );
      // fork: Only read local claude-swap backup cache when explicitly opted in via server settings.
      let claudeSwapReading: SourceReading | undefined;
      if (settings?.usageLocalHistorySources.claudeSwap === true) {
        const now = yield* DateTime.now;
        const claudeSwapNowMs = DateTime.toEpochMillis(now);
        const accounts = yield* Effect.tryPromise({
          try: () => readClaudeSwapUsage({ home: homeDirectory, nowMs: claudeSwapNowMs }),
          catch: () => undefined,
        }).pipe(Effect.orElseSucceed(() => [] as const));
        if (accounts.length > 0) {
          claudeSwapReading = {
            target: `claudeSwap:${homeDirectory}`,
            snapshot: {
              id: CLAUDE_SWAP_SOURCE_ID,
              kind: "claudeSwap",
              label: "claude-swap",
              checkedAt: DateTime.formatIso(now),
              accounts,
            },
          };
        }
      }
      // Resolve latest effective auth identity outside the settings write lock so vault lookups
      // never block settings writes, then revalidate configs/provider bindings and publish atomically.
      const latest = yield* settingsService.getSettings.pipe(
        Effect.orElseSucceed((): ServerSettings | null => null),
      );
      if (latest === null) return;
      const candidates = (yield* Effect.forEach(results, ({ id, reading }) =>
        Effect.gen(function* () {
          const sourceId = id as UsageLimitSourceId;
          const checkedConfig = latest.usageLimitSources[sourceId];
          if (
            !checkedConfig ||
            !checkedConfig.enabled ||
            checkedConfig.kind !== reading.snapshot.kind
          ) {
            return undefined;
          }
          const checkedReference = managementKeyReference(checkedConfig);
          const checkedProvider =
            checkedReference === undefined
              ? undefined
              : latest.secretProviders[checkedReference.provider];
          let checkedOllamaPath: string | undefined;
          let checkedOllamaGeneration: string | undefined;
          let checkedRevision: string | undefined;
          let afterRevision: string | undefined;
          if (checkedConfig.kind === "ollama") {
            checkedOllamaPath = resolveEndpoint(checkedConfig).target;
            const generationBefore = readOllamaKeyGenerationSync(checkedOllamaPath);
            const latestTarget = yield* resolveCacheTarget(checkedConfig);
            const generationAfter = readOllamaKeyGenerationSync(checkedOllamaPath);
            if (generationBefore !== generationAfter || latestTarget !== reading.target) {
              return undefined;
            }
            checkedOllamaGeneration = generationAfter;
          } else {
            checkedRevision = yield* readSecretRevision(checkedReference);
            let latestTarget = yield* resolveCacheTarget(checkedConfig);
            afterRevision = yield* readSecretRevision(checkedReference);
            // A same-key refill after invalidate bumps the cache revision once; recheck on the warm
            // cache so checkedRevision pairs with the resolved target without dropping last-good data.
            if (afterRevision !== checkedRevision && latestTarget === reading.target) {
              checkedRevision = afterRevision;
              latestTarget = yield* resolveCacheTarget(checkedConfig);
              afterRevision = yield* readSecretRevision(checkedReference);
            }
            if (latestTarget !== reading.target) {
              return undefined;
            }
          }
          return {
            id: sourceId,
            checkedConfig,
            checkedProvider,
            checkedRevision,
            checkedOllamaPath,
            checkedOllamaGeneration,
            revisionStable: afterRevision === checkedRevision,
            reading,
          };
        }),
      )).filter((candidate) => candidate !== undefined);

      yield* settingsService
        .withSettingsSnapshot((committed) =>
          Effect.gen(function* () {
            const currentOmpSources =
              ompReadings.length === 0
                ? []
                : settings?.providerInstances === committed.providerInstances
                  ? ompSources
                  : yield* resolveOmpSources(committed);
            // Only custom test stubs without revisionSync need an Effect-level revision lookup;
            // real SecretResolver instances expose revisionSync so final validation + commit run in one Effect.sync.
            let fallbackRevisions: Map<string, string | undefined> | undefined;
            if (secrets.revisionSync === undefined && secrets.revision !== undefined) {
              fallbackRevisions = new Map();
              for (const candidate of candidates) {
                const current = committed.usageLimitSources[candidate.id];
                const ref = current ? managementKeyReference(current) : undefined;
                if (!ref) continue;
                const key = `${ref.provider}\u0000${ref.reference}`;
                if (!fallbackRevisions.has(key)) {
                  fallbackRevisions.set(key, yield* readSecretRevision(ref));
                }
              }
            }
            // Run final validation and state commit in ONE synchronous section with zero Effect
            // yields so Effect's fiber scheduler cannot preempt between early candidates and commit.
            const nextToPublish = yield* Effect.sync(() => {
              const previous = state.readings;
              const visible: SourceReading[] = [];
              const visibleIds = new Set<UsageLimitSourceId>();
              const unverifiedSecretIds = new Set<UsageLimitSourceId>();
              for (const candidate of candidates) {
                const current = committed.usageLimitSources[candidate.id];
                if (!current || !current.enabled) continue;
                if (
                  candidate.checkedConfig.kind !== current.kind ||
                  resolveEndpoint(candidate.checkedConfig).target !==
                    resolveEndpoint(current).target ||
                  !sameSecretField(candidate.checkedConfig.managementKey, current.managementKey)
                ) {
                  continue;
                }
                if (current.kind === "ollama") {
                  if (
                    candidate.checkedOllamaPath === undefined ||
                    readOllamaKeyGenerationSync(candidate.checkedOllamaPath) !==
                      candidate.checkedOllamaGeneration
                  ) {
                    continue;
                  }
                }
                const committedReference = managementKeyReference(current);
                if (committedReference) {
                  const committedProvider = committed.secretProviders[committedReference.provider];
                  if (!sameJsonValue(committedProvider, candidate.checkedProvider)) continue;
                  const committedRevision =
                    secrets.revisionSync !== undefined
                      ? secrets.revisionSync(committedReference)
                      : fallbackRevisions?.get(
                          `${committedReference.provider}\u0000${committedReference.reference}`,
                        );
                  if (
                    !candidate.revisionStable ||
                    committedRevision !== candidate.checkedRevision
                  ) {
                    // Keep publication fail-closed, but keep the prior reading keyed by target+digest
                    // so a subsequent refresh can restore last-good only if it proves the same key.
                    unverifiedSecretIds.add(candidate.id);
                    continue;
                  }
                }
                const latestLabel = sourceLabel(candidate.id, current);
                visibleIds.add(candidate.id);
                visible.push(
                  latestLabel === candidate.reading.snapshot.label
                    ? candidate.reading
                    : {
                        ...candidate.reading,
                        snapshot: { ...candidate.reading.snapshot, label: latestLabel },
                      },
                );
              }
              const selectedOmpSources = selectOmpSources(committed, currentOmpSources);
              for (const reading of ompReadings) {
                const { id, label } = reading.snapshot;
                const current = selectedOmpSources.get(id);
                if (current?.target !== reading.target) continue;
                visibleIds.add(id);
                visible.push(
                  current.label === label
                    ? reading
                    : { ...reading, snapshot: { ...reading.snapshot, label: current.label } },
                );
              }
              // fork: Include opt-in claude-swap snapshot only if still enabled in committed settings.
              if (
                claudeSwapReading !== undefined &&
                committed.usageLocalHistorySources.claudeSwap === true &&
                !(CLAUDE_SWAP_SOURCE_ID in committed.usageLimitSources)
              ) {
                visibleIds.add(CLAUDE_SWAP_SOURCE_ID);
                visible.push(claudeSwapReading);
              }
              const nextVisible = keepLastGoodReadings(previous, visible);
              const retained = [
                ...nextVisible,
                ...previous.filter(
                  (entry) =>
                    !visibleIds.has(entry.snapshot.id) &&
                    unverifiedSecretIds.has(entry.snapshot.id),
                ),
              ];
              return commitState(
                nextVisible.map((reading) => reading.snapshot),
                retained,
              );
            });
            if (nextToPublish !== undefined) {
              yield* PubSub.publish(changes, nextToPublish);
            }
          }),
        )
        .pipe(Effect.ignoreCause({ log: true }));
    },
    refreshLock.withPermits(1),
    Effect.ignoreCause({ log: true }),
  );
  const refresh = refreshSources(false);
  const automaticRefresh = refreshSources(true);

  // Shares the refresh lock so a stale in-flight read cannot overwrite a redemption.
  const consumeResetCredit = Effect.fn("UsageLimitSources.consumeResetCredit")(function* (
    input: UsageLimitSourceConsumeResetCreditInput,
  ) {
    const settings = yield* settingsService.getSettings.pipe(
      // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; clients show only this detail
      Effect.mapError(() => new UsageLimitSourceError({ detail: "Could not read hub settings." })),
    );
    const config = settings.usageLimitSources[input.sourceId];
    if (!config?.enabled || config.kind !== "cliproxy") {
      return yield* new UsageLimitSourceError({
        detail: "The usage limit source is missing or disabled.",
      });
    }
    const managementKey = yield* readManagementKey(config);
    if (managementKey.length === 0) {
      return yield* new UsageLimitSourceError({ detail: missingManagementKey(config) });
    }
    const result = yield* api.consume(
      { url: config.url, managementKey },
      input.accountId,
      input.creditId,
    );
    // A redemption changes the reading, so a refused re-read must not bring back the one before it.
    // Update visible snapshots and retained cache independently so hidden fenced sources stay hidden.
    const reading = yield* readSource(input.sourceId, config);
    const nextToPublish = yield* Effect.sync(() =>
      commitState(
        state.snapshots.map((snapshot) =>
          snapshot.id === input.sourceId ? reading.snapshot : snapshot,
        ),
        state.readings.map((entry) => (entry.snapshot.id === input.sourceId ? reading : entry)),
      ),
    );
    if (nextToPublish !== undefined) {
      yield* PubSub.publish(changes, nextToPublish);
    }
    return result;
  }, refreshLock.withPermits(1));

  const toUsageSourceSettings = (settings: ServerSettings): UsageSourceSettings => ({
    usageLimitSources: settings.usageLimitSources,
    secretProviders: settings.secretProviders,
    claudeSwapEnabled: settings.usageLocalHistorySources.claudeSwap,
    ompInstances: enabledOmpInstances(settings.providerInstances),
  });
  const emptyWatchedSettings: UsageSourceSettings = {
    usageLimitSources: {},
    secretProviders: {},
    claudeSwapEnabled: false,
    ompInstances: [],
  };
  const intervalOf = (settings: ServerSettings) =>
    Duration.toMillis(
      resolveServerBackgroundActivitySettings(settings).providerHealthRefreshInterval,
    );
  const intervalChanges = yield* Queue.sliding<void>(1);
  const lastInterval = yield* Ref.make<number | undefined>(undefined);
  const settingsChanges = (yield* settingsService.subscribeChanges).pipe(
    Stream.tap((settings) =>
      Ref.getAndSet(lastInterval, intervalOf(settings)).pipe(
        Effect.flatMap((previous) =>
          previous === intervalOf(settings)
            ? Effect.void
            : Queue.offer(intervalChanges, undefined).pipe(Effect.asVoid),
        ),
      ),
    ),
  );
  yield* Stream.concat(
    Stream.fromEffect(
      settingsService.getSettings.pipe(
        Effect.map(toUsageSourceSettings),
        Effect.orElseSucceed(() => emptyWatchedSettings),
      ),
    ),
    settingsChanges.pipe(Stream.map(toUsageSourceSettings)),
  ).pipe(
    Stream.changesWith(sameUsageSourcesAndReferencedProviders),
    Stream.drop(1),
    Stream.runForEach(() => refresh),
    Effect.forkScoped,
  );

  const interval = settingsService.getSettings.pipe(
    Effect.map(
      (settings) => resolveServerBackgroundActivitySettings(settings).providerHealthRefreshInterval,
    ),
    Effect.orElseSucceed(() => DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL),
  );
  yield* Effect.forever(
    interval.pipe(
      Effect.tap((wait) => Ref.set(lastInterval, Duration.toMillis(wait))),
      Effect.flatMap((wait) =>
        // oxlint-disable-next-line effecttsgo/race-first-with-sleep-to-timeout -- races the interval against a settings-change signal, not a timeout
        Effect.raceFirst(
          Effect.sleep(Duration.isPositive(wait) ? wait : "60 seconds").pipe(Effect.as(true)),
          Queue.take(intervalChanges).pipe(Effect.as(false)),
        ),
      ),
      Effect.flatMap((elapsed) => (elapsed ? interval : Effect.succeed(Duration.zero))),
      Effect.flatMap((current) =>
        Duration.isPositive(current)
          ? backgroundPolicy.shouldRunScopeWork({ type: "provider-status" })
          : Effect.succeed(false),
      ),
      Effect.flatMap((shouldRun) => (shouldRun ? automaticRefresh : Effect.void)),
      Effect.ignoreCause({ log: true }),
    ),
  ).pipe(Effect.forkScoped);

  yield* refresh.pipe(Effect.forkScoped);

  return {
    current: Effect.sync(() => state.snapshots),
    consumeResetCredit,
    refresh,
    get streamChanges() {
      return Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          const { snapshots: snapshot } = yield* Effect.sync(() => state);
          return Stream.concat(Stream.make(snapshot), Stream.fromSubscription(subscription)).pipe(
            Stream.changesWith((previous, next) => samePlainValue(previous, next)),
          );
        }),
      );
    },
  } satisfies UsageLimitSources["Service"];
});

export const layer = Layer.effect(UsageLimitSources, make).pipe(
  Layer.provide(SecretResolverLayer.layer),
);

/** A hub returns a usage limit only when every account it routes the model to is spent. */
export function hubPoolResetAt(
  sources: ReadonlyArray<UsageLimitSourceSnapshot>,
  driver: ProviderDriverKind,
  model: string | null,
  now: number,
): string | null {
  let earliest: number | null = null;
  const routes = hubRoutes(sources, driver, model);
  for (const account of sources.flatMap((source) => source.accounts).filter(routes)) {
    // An unread account may be the one still blocked, so its refill is unknown.
    if (account.usageLimits.unavailable) return null;
    const spent = account.usageLimits.windows.filter(
      (window) => window.usedPercent >= 100 && windowLimitsModel(window, model),
    );
    if (spent.length === 0) return null;
    const resets = spent.map((window) => Date.parse(window.resetsAt ?? ""));
    if (resets.some((reset) => !Number.isFinite(reset))) return null;
    const recoversAt = Math.max(...resets);
    if (recoversAt <= now) return null;
    earliest = earliest === null ? recoversAt : Math.min(earliest, recoversAt);
  }
  return earliest === null ? null : DateTime.formatIso(DateTime.makeUnsafe(earliest));
}

export class UsageLimitResetFallback extends Context.Reference<{
  readonly resetAt: (
    driver: ProviderDriverKind,
    endpoint: string,
    model: string | null,
  ) => Effect.Effect<string | null>;
}>("t3/usage/UsageLimitResetFallback", {
  defaultValue: () => ({ resetAt: () => Effect.succeed(null) }),
}) {}

export const layerResetFallback = Layer.effect(
  UsageLimitResetFallback,
  Effect.gen(function* () {
    const sources = yield* UsageLimitSources;
    return {
      resetAt: Effect.fn("UsageLimitResetFallback.resetAt")(function* (driver, endpoint, model) {
        // Only the hub at the instance's endpoint serves its turns.
        const atEndpoint = Effect.map(sources.current, (current) =>
          current.filter((source) => source.origin === endpoint),
        );
        if ((yield* atEndpoint).length === 0) return null;
        // The pool usually ran out after the last poll, so the cached accounts still show room.
        yield* sources.refresh.pipe(Effect.timeout("5 seconds"), Effect.ignore);
        return hubPoolResetAt(
          yield* atEndpoint,
          driver,
          model,
          DateTime.toEpochMillis(yield* DateTime.now),
        );
      }),
    };
  }),
);
