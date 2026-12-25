// oxlint-disable effecttsgo/node-builtin-import -- lstat, realpath.native, and Windows EBUSY retries require node:fs/promises.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { AutoswarmWarningCode } from "@t3tools/contracts/autoswarm";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

class FsOpError extends Schema.TaggedError<FsOpError>()("FsOpError", {
  code: Schema.optionalKey(Schema.String),
  message: Schema.String,
}) {}

const decodeUnknownJsonExit = Schema.decodeUnknownExit(Schema.fromJsonString(Schema.Unknown));

function toFsOpError(error: unknown): FsOpError {
  const code = errnoCode(error);
  const message = error instanceof Error ? error.message : String(error);
  return new FsOpError(code === undefined ? { message } : { code, message });
}

const MAX_ANCESTOR_COMPONENTS = 128;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const WINDOWS_RETRY_ATTEMPTS = 3;
const WINDOWS_RETRY_DELAY_MS = 10;

const CALL_ID_RE = /^call_[a-f0-9]{1,64}$/;
const AGENT_ID_RE = /^(?:call|main)_[a-f0-9]{1,64}$/;
const APPROVAL_ID_RE = /^approval_[a-f0-9]{1,64}$/;
const MESSAGE_ID_RE = /^msg_[a-f0-9]{1,64}$/;

const DARWIN_TCC_HOME_SUBDIRS = [
  "Desktop",
  "Documents",
  "Downloads",
  "Movies",
  "Music",
  "Pictures",
  NodePath.join("Library", "Mail"),
  NodePath.join("Library", "Messages"),
  NodePath.join("Library", "Safari"),
  NodePath.join("Library", "Calendars"),
  NodePath.join("Library", "Contacts"),
  NodePath.join("Library", "Reminders"),
  NodePath.join("Library", "Photos"),
  NodePath.join("Library", "CloudStorage"),
  NodePath.join("Library", "Mobile Documents"),
] as const;

export function isValidCallId(value: string): boolean {
  return CALL_ID_RE.test(value);
}

export function isValidAgentId(value: string): boolean {
  return AGENT_ID_RE.test(value);
}

export function isValidApprovalId(value: string): boolean {
  return APPROVAL_ID_RE.test(value);
}

export function isValidMessageId(value: string): boolean {
  return MESSAGE_ID_RE.test(value);
}

export type AutoswarmHomeResolution =
  | {
      readonly status: "ready";
      readonly homePath: string;
      readonly canonicalHome: string;
    }
  | {
      readonly status: "missing";
      readonly homePath: string;
    }
  | {
      readonly status: "rejected";
      readonly homePath: string;
      readonly code: Extract<
        AutoswarmWarningCode,
        "home_rejected_tcc" | "home_rejected_forbidden" | "home_unreadable"
      >;
      readonly message: string;
    };

export type SafeJsonReadResult =
  | { readonly status: "ok"; readonly value: Record<string, unknown> }
  | { readonly status: "missing" }
  | { readonly status: "symlink" }
  | { readonly status: "corrupt"; readonly message: string };

export type SafeRegularFileCheck =
  | { readonly status: "ok"; readonly canonicalPath: string; readonly size: number }
  | { readonly status: "missing" }
  | { readonly status: "symlink" }
  | { readonly status: "unreadable"; readonly message: string };

export type SafeRegularDirectoryCheck =
  | { readonly status: "ok"; readonly canonicalPath: string }
  | { readonly status: "missing" }
  | { readonly status: "symlink" }
  | { readonly status: "unreadable"; readonly message: string };

function normalizeForComparison(candidate: string, platform: NodeJS.Platform): string {
  const pathApi = platform === "win32" ? NodePath.win32 : NodePath.posix;
  let normalized = pathApi.normalize(candidate);
  if (platform === "darwin") {
    normalized = normalized.replace(/^\/System\/Volumes\/Data(?=\/|$)/i, "") || "/";
  }
  if (normalized.length > 1 && (normalized.endsWith("/") || normalized.endsWith("\\"))) {
    normalized = normalized.slice(0, -1);
  }
  return platform === "darwin" || platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isWithinRoot(candidate: string, root: string, platform: NodeJS.Platform): boolean {
  const sep = platform === "win32" ? "\\" : "/";
  const normCandidate = normalizeForComparison(candidate, platform);
  const normRoot = normalizeForComparison(root, platform);
  if (normCandidate === normRoot) return true;
  const prefix = normRoot.endsWith(sep) ? normRoot : `${normRoot}${sep}`;
  return normCandidate.startsWith(prefix);
}

function expandDarwinRootAliases(root: string, platform: NodeJS.Platform): ReadonlyArray<string> {
  if (platform !== "darwin") return [root];
  const variants = new Set<string>([root]);
  const normalized = root.replace(/^\/System\/Volumes\/Data(?=\/|$)/i, "") || "/";
  variants.add(normalized);
  for (const [linkPrefix, privatePrefix] of [
    ["/var", "/private/var"],
    ["/tmp", "/private/tmp"],
  ] as const) {
    if (normalized === linkPrefix || normalized.startsWith(`${linkPrefix}/`)) {
      variants.add(`${privatePrefix}${normalized.slice(linkPrefix.length)}`);
    } else if (normalized === privatePrefix || normalized.startsWith(`${privatePrefix}/`)) {
      variants.add(`${linkPrefix}${normalized.slice(privatePrefix.length)}`);
    }
  }
  return [...variants];
}

// Resolve canonical target for a forbidden root (or its nearest existing ancestor) without failing on missing dirs.
const canonicalizeRootBestEffort = Effect.fn("AutoswarmObserver.canonicalizeRootBestEffort")(
  function* (root: string, platform: NodeJS.Platform): Effect.fn.Return<string | undefined> {
    const pathApi = platform === "win32" ? NodePath.win32 : NodePath.posix;
    const tail: string[] = [];
    let cursor = pathApi.resolve(root);
    for (let depth = 0; depth < MAX_ANCESTOR_COMPONENTS; depth += 1) {
      const real = yield* Effect.tryPromise({
        try: () => NodeFSP.realpath(cursor),
        catch: toFsOpError,
      }).pipe(Effect.result);
      if (real._tag === "Success") {
        return tail.length === 0 ? real.success : pathApi.join(real.success, ...tail.toReversed());
      }
      const parent = pathApi.dirname(cursor);
      if (parent === cursor) break;
      tail.push(pathApi.basename(cursor));
      cursor = parent;
    }
    return undefined;
  },
);

// Walk every path component strictly beneath canonicalHome outermost-first via lstat so symlinks are never traversed.
const verifyNoSymlinkSegmentsBelowRoot = Effect.fn(
  "AutoswarmObserver.verifyNoSymlinkSegmentsBelowRoot",
)(function* (
  targetPath: string,
  canonicalHome: string,
  platform: NodeJS.Platform,
  expectFinalDirectory: boolean,
): Effect.fn.Return<
  | { readonly status: "ok"; readonly finalStat: NodeFSStats }
  | { readonly status: "missing" }
  | { readonly status: "symlink" }
  | { readonly status: "unreadable"; readonly message: string }
> {
  const pathApi = platform === "win32" ? NodePath.win32 : NodePath.posix;
  if (!isWithinRoot(targetPath, canonicalHome, platform)) {
    return { status: "symlink" };
  }
  const rel = pathApi.relative(canonicalHome, targetPath);
  if (rel.startsWith("..") || pathApi.isAbsolute(rel)) {
    return { status: "symlink" };
  }
  const segments = rel.split(/[\\/]+/).filter((segment) => segment.length > 0 && segment !== ".");
  if (segments.length === 0) {
    const rootStat = yield* Effect.tryPromise({
      try: () => NodeFSP.lstat(canonicalHome),
      catch: toFsOpError,
    }).pipe(Effect.result);
    if (rootStat._tag === "Failure") {
      const code = rootStat.failure.code;
      return code === "ENOENT" || code === "ENOTDIR"
        ? { status: "missing" }
        : { status: "unreadable", message: `Failed to stat directory (${code ?? "error"}).` };
    }
    if (rootStat.success.isSymbolicLink()) return { status: "symlink" };
    return rootStat.success.isDirectory()
      ? { status: "ok", finalStat: rootStat.success }
      : { status: "missing" };
  }

  let cursor = canonicalHome;
  for (let i = 0; i < segments.length; i += 1) {
    cursor = pathApi.join(cursor, segments[i]!);
    const statResult = yield* Effect.tryPromise({
      try: () => NodeFSP.lstat(cursor),
      catch: toFsOpError,
    }).pipe(Effect.result);
    if (statResult._tag === "Failure") {
      const code = statResult.failure.code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        return { status: "missing" };
      }
      return { status: "unreadable", message: `Failed to stat path (${code ?? "error"}).` };
    }
    const stat = statResult.success;
    if (stat.isSymbolicLink()) {
      return { status: "symlink" };
    }
    const isLast = i === segments.length - 1;
    if (!isLast) {
      if (!stat.isDirectory()) return { status: "missing" };
    } else {
      if (expectFinalDirectory ? !stat.isDirectory() : !stat.isFile()) {
        return { status: "missing" };
      }
      return { status: "ok", finalStat: stat };
    }
  }
  return { status: "missing" };
});

type NodeFSStats = Awaited<ReturnType<typeof NodeFSP.lstat>>;

function expandTilde(raw: string, home: string, platform: NodeJS.Platform): string {
  const pathApi = platform === "win32" ? NodePath.win32 : NodePath.posix;
  if (raw === "~") return home;
  if (raw.startsWith("~/") || (platform === "win32" && raw.startsWith("~\\"))) {
    return pathApi.join(home, raw.slice(2));
  }
  return raw;
}

function resolveCandidateHomePath(input: {
  readonly configuredHomePath: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  readonly platform: NodeJS.Platform;
}): { readonly ok: true; readonly path: string } | { readonly ok: false; readonly raw: string } {
  const pathApi = input.platform === "win32" ? NodePath.win32 : NodePath.posix;
  const configured = input.configuredHomePath.trim();
  const envHome = input.env["AUTOSWARM_HOME"]?.trim() ?? "";

  let raw: string;
  if (configured.length > 0) {
    raw = configured;
  } else if (envHome.length > 0) {
    raw = envHome;
  } else if (input.platform === "darwin") {
    raw = pathApi.join(input.home, "Library", "Application Support", "autoswarm");
  } else if (input.platform === "win32") {
    const localAppData =
      input.env["LOCALAPPDATA"]?.trim() || pathApi.join(input.home, "AppData", "Local");
    raw = pathApi.join(localAppData, "autoswarm");
  } else {
    const xdgState =
      input.env["XDG_STATE_HOME"]?.trim() || pathApi.join(input.home, ".local", "state");
    raw = pathApi.join(xdgState, "autoswarm");
  }

  if (raw.includes("\0")) {
    return { ok: false, raw };
  }
  const expanded = expandTilde(raw, input.home, input.platform);
  if (!pathApi.isAbsolute(expanded)) {
    return { ok: false, raw: expanded };
  }
  return { ok: true, path: pathApi.resolve(expanded) };
}

function isBenignDarwinRootLink(candidate: string, linkTarget: string): boolean {
  return (
    (candidate === "/var" && (linkTarget === "private/var" || linkTarget === "/private/var")) ||
    (candidate === "/tmp" && (linkTarget === "private/tmp" || linkTarget === "/private/tmp"))
  );
}

function errnoCode(error: unknown): string | undefined {
  if (error !== null && typeof error === "object" && "code" in error) {
    const code = (error as { readonly code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

export const resolveAndValidateAutoswarmHome = Effect.fn("AutoswarmObserver.resolveHome")(
  function* (input: {
    readonly configuredHomePath: string;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly home: string;
    readonly platform: NodeJS.Platform;
    readonly stateDir: string;
    readonly fileSystem: FileSystem.FileSystem;
  }): Effect.fn.Return<AutoswarmHomeResolution> {
    const pathApi = input.platform === "win32" ? NodePath.win32 : NodePath.posix;
    const candidateResult = resolveCandidateHomePath(input);
    if (!candidateResult.ok) {
      return {
        status: "rejected",
        homePath: candidateResult.raw,
        code: "home_rejected_forbidden",
        message: "AutoSwarm home path must be an absolute path without NUL bytes.",
      };
    }

    const resolved = candidateResult.path;
    const normalizedHome = pathApi.resolve(input.home);
    const rawForbiddenRoots = [
      pathApi.join(normalizedHome, ".t3", "userdata"),
      pathApi.resolve(input.stateDir),
    ];
    const forbiddenRootSet = new Set<string>();
    for (const root of rawForbiddenRoots) {
      for (const alias of expandDarwinRootAliases(root, input.platform)) {
        forbiddenRootSet.add(alias);
      }
      const canonicalRoot = yield* canonicalizeRootBestEffort(root, input.platform);
      if (canonicalRoot !== undefined) {
        for (const alias of expandDarwinRootAliases(canonicalRoot, input.platform)) {
          forbiddenRootSet.add(alias);
        }
      }
    }
    const forbiddenRoots = [...forbiddenRootSet];
    const protectedDarwinRoots =
      input.platform === "darwin"
        ? [...DARWIN_TCC_HOME_SUBDIRS.map((sub) => pathApi.join(normalizedHome, sub)), "/Volumes"]
        : [];

    const isForbidden = (target: string): boolean =>
      forbiddenRoots.some((root) => isWithinRoot(target, root, input.platform));
    const isDarwinProtected = (target: string): boolean =>
      protectedDarwinRoots.some((root) => isWithinRoot(target, root, "darwin"));

    if (isForbidden(resolved)) {
      return {
        status: "rejected",
        homePath: resolved,
        code: "home_rejected_forbidden",
        message: "AutoSwarm home path cannot target T3 userdata or server state directories.",
      };
    }

    if (input.platform === "darwin") {
      // Vet the full ancestor chain outermost-first with readLink before any stat/readdir call.
      const chain: string[] = [];
      let cursor = resolved;
      for (let depth = 0; depth < MAX_ANCESTOR_COMPONENTS; depth += 1) {
        if (isDarwinProtected(cursor)) {
          return {
            status: "rejected",
            homePath: resolved,
            code: "home_rejected_tcc",
            message: "AutoSwarm home path targets a macOS TCC-protected directory.",
          };
        }
        const parent = pathApi.dirname(cursor);
        if (parent === cursor) break;
        chain.push(cursor);
        cursor = parent;
      }
      if (pathApi.dirname(cursor) !== cursor) {
        return {
          status: "rejected",
          homePath: resolved,
          code: "home_rejected_tcc",
          message: "AutoSwarm home path exceeds maximum ancestor depth for macOS TCC verification.",
        };
      }

      // Per-scan cache only so replaced symlinks are always re-checked on the next scan.
      const readLinkCache = new Map<string, Option.Option<string>>();
      for (const segment of chain.toReversed()) {
        if (isDarwinProtected(segment)) {
          return {
            status: "rejected",
            homePath: resolved,
            code: "home_rejected_tcc",
            message: "AutoSwarm home path targets a macOS TCC-protected directory.",
          };
        }
        let linkTarget = readLinkCache.get(segment);
        if (linkTarget === undefined) {
          linkTarget = yield* input.fileSystem.readLink(segment).pipe(Effect.option);
          readLinkCache.set(segment, linkTarget);
        }
        if (Option.isSome(linkTarget) && !isBenignDarwinRootLink(segment, linkTarget.value)) {
          const syntacticTarget = pathApi.resolve(pathApi.dirname(segment), linkTarget.value);
          if (isForbidden(syntacticTarget)) {
            return {
              status: "rejected",
              homePath: resolved,
              code: "home_rejected_forbidden",
              message: "AutoSwarm home path symlink targets a forbidden T3 state directory.",
            };
          }
          return {
            status: "rejected",
            homePath: resolved,
            code: "home_rejected_tcc",
            message:
              "AutoSwarm home path contains a non-benign symlink rejected by the macOS TCC guard.",
          };
        }
      }
    }

    const statResult = yield* Effect.tryPromise({
      try: () => NodeFSP.lstat(resolved),
      catch: toFsOpError,
    }).pipe(Effect.result);

    if (statResult._tag === "Failure") {
      const code = statResult.failure.code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        return { status: "missing", homePath: resolved };
      }
      return {
        status: "rejected",
        homePath: resolved,
        code: "home_unreadable",
        message: `AutoSwarm home directory is unreadable (${code ?? "error"}).`,
      };
    }

    const stat = statResult.success;
    if (stat.isSymbolicLink()) {
      const linkTarget = yield* input.fileSystem.readLink(resolved).pipe(Effect.option);
      const syntacticTarget = Option.isSome(linkTarget)
        ? pathApi.resolve(pathApi.dirname(resolved), linkTarget.value)
        : undefined;
      if (syntacticTarget !== undefined && isForbidden(syntacticTarget)) {
        return {
          status: "rejected",
          homePath: resolved,
          code: "home_rejected_forbidden",
          message: "AutoSwarm home path symlink targets a forbidden T3 state directory.",
        };
      }
      return {
        status: "rejected",
        homePath: resolved,
        code: input.platform === "darwin" ? "home_rejected_tcc" : "home_rejected_forbidden",
        message: "AutoSwarm home path cannot be a symbolic link.",
      };
    }

    if (!stat.isDirectory()) {
      return {
        status: "rejected",
        homePath: resolved,
        code: "home_unreadable",
        message: "AutoSwarm home path is not a directory.",
      };
    }

    const realResult = yield* Effect.tryPromise({
      try: () => NodeFSP.realpath(resolved),
      catch: toFsOpError,
    }).pipe(Effect.result);
    if (realResult._tag === "Failure") {
      return {
        status: "rejected",
        homePath: resolved,
        code: "home_unreadable",
        message: "Failed to resolve canonical AutoSwarm home directory.",
      };
    }

    const canonicalHome = realResult.success;
    if (isForbidden(canonicalHome)) {
      return {
        status: "rejected",
        homePath: resolved,
        code: "home_rejected_forbidden",
        message: "Canonical AutoSwarm home path resolves into a forbidden T3 directory.",
      };
    }
    if (input.platform === "darwin" && isDarwinProtected(canonicalHome)) {
      return {
        status: "rejected",
        homePath: resolved,
        code: "home_rejected_tcc",
        message: "Canonical AutoSwarm home path resolves into a macOS TCC-protected directory.",
      };
    }

    return { status: "ready", homePath: resolved, canonicalHome };
  },
);

export const checkRegularDirectorySafe = Effect.fn("AutoswarmObserver.checkRegularDirectorySafe")(
  function* (
    dirPath: string,
    canonicalHome: string,
    platform: NodeJS.Platform,
  ): Effect.fn.Return<SafeRegularDirectoryCheck> {
    const walked = yield* verifyNoSymlinkSegmentsBelowRoot(dirPath, canonicalHome, platform, true);
    if (walked.status !== "ok") return walked;

    const realResult = yield* Effect.tryPromise({
      try: () => NodeFSP.realpath(dirPath),
      catch: toFsOpError,
    }).pipe(Effect.result);
    if (realResult._tag === "Failure") {
      const code = realResult.failure.code;
      if (code === "ENOENT") return { status: "missing" };
      return {
        status: "unreadable",
        message: `Failed to resolve directory path (${code ?? "error"}).`,
      };
    }

    if (!isWithinRoot(realResult.success, canonicalHome, platform)) {
      return { status: "symlink" };
    }

    return { status: "ok", canonicalPath: realResult.success };
  },
);

export const checkRegularFileSafe = Effect.fn("AutoswarmObserver.checkRegularFileSafe")(function* (
  filePath: string,
  canonicalHome: string,
  platform: NodeJS.Platform,
): Effect.fn.Return<SafeRegularFileCheck> {
  const walked = yield* verifyNoSymlinkSegmentsBelowRoot(filePath, canonicalHome, platform, false);
  if (walked.status !== "ok") return walked;

  const realResult = yield* Effect.tryPromise({
    try: () => NodeFSP.realpath(filePath),
    catch: toFsOpError,
  }).pipe(Effect.result);
  if (realResult._tag === "Failure") {
    const code = realResult.failure.code;
    if (code === "ENOENT") return { status: "missing" };
    return { status: "unreadable", message: `Failed to resolve file path (${code ?? "error"}).` };
  }

  if (!isWithinRoot(realResult.success, canonicalHome, platform)) {
    return { status: "symlink" };
  }

  return { status: "ok", canonicalPath: realResult.success, size: Number(walked.finalStat.size) };
});

export const readJsonObjectSafe = Effect.fn("AutoswarmObserver.readJsonObjectSafe")(function* (
  filePath: string,
  canonicalHome: string,
  platform: NodeJS.Platform,
): Effect.fn.Return<SafeJsonReadResult> {
  const checked = yield* checkRegularFileSafe(filePath, canonicalHome, platform);
  if (checked.status === "missing") return { status: "missing" };
  if (checked.status === "symlink") return { status: "symlink" };
  if (checked.status === "unreadable") {
    return { status: "corrupt", message: checked.message };
  }
  if (checked.size > MAX_JSON_BYTES) {
    return {
      status: "corrupt",
      message: `JSON file exceeds ${MAX_JSON_BYTES} byte safety limit.`,
    };
  }

  const attempts = platform === "win32" ? WINDOWS_RETRY_ATTEMPTS : 1;
  let text: string | undefined;
  let lastError: FsOpError | undefined;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const readResult = yield* Effect.tryPromise({
      try: () => NodeFSP.readFile(checked.canonicalPath, "utf8"),
      catch: toFsOpError,
    }).pipe(Effect.result);
    if (readResult._tag === "Success") {
      text = readResult.success;
      break;
    }
    const code = readResult.failure.code;
    if (code === "ENOENT") return { status: "missing" };
    lastError = readResult.failure;
    if (attempt + 1 < attempts && (code === "EBUSY" || code === "EACCES" || code === "EPERM")) {
      yield* Effect.sleep(`${WINDOWS_RETRY_DELAY_MS} millis`);
      continue;
    }
    break;
  }

  if (text === undefined) {
    return {
      status: "corrupt",
      message: `Failed to read JSON file (${lastError?.code ?? "error"}).`,
    };
  }

  const parsedExit = decodeUnknownJsonExit(text);
  if (Exit.isFailure(parsedExit)) {
    return {
      status: "corrupt",
      message: "Invalid JSON payload.",
    };
  }
  const parsed = parsedExit.value;
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { status: "corrupt", message: "JSON payload is not a plain object." };
  }
  return { status: "ok", value: parsed as Record<string, unknown> };
});

export const listSubdirectoryNamesSafe = Effect.fn("AutoswarmObserver.listSubdirectoryNamesSafe")(
  function* (input: {
    readonly dirPath: string;
    readonly canonicalHome: string;
    readonly platform: NodeJS.Platform;
    readonly matchName: (name: string) => boolean;
  }): Effect.fn.Return<{
    readonly names: ReadonlyArray<string>;
    readonly skippedSymlinks: ReadonlyArray<string>;
  }> {
    const dirCheck = yield* checkRegularDirectorySafe(
      input.dirPath,
      input.canonicalHome,
      input.platform,
    );
    if (dirCheck.status === "symlink") {
      return { names: [], skippedSymlinks: [input.dirPath] };
    }
    if (dirCheck.status !== "ok") {
      return { names: [], skippedSymlinks: [] };
    }

    const entriesResult = yield* Effect.tryPromise({
      try: () => NodeFSP.readdir(dirCheck.canonicalPath, { withFileTypes: true }),
      catch: toFsOpError,
    }).pipe(Effect.result);

    if (entriesResult._tag === "Failure") {
      return { names: [], skippedSymlinks: [] };
    }

    const names: string[] = [];
    const skippedSymlinks: string[] = [];
    for (const entry of entriesResult.success) {
      if (entry.isSymbolicLink()) {
        skippedSymlinks.push(NodePath.join(input.dirPath, entry.name));
        continue;
      }
      if (!entry.isDirectory()) continue;
      if (!input.matchName(entry.name)) continue;
      const entryPath = NodePath.join(input.dirPath, entry.name);
      const realEntry = yield* Effect.tryPromise({
        try: () => NodeFSP.realpath(entryPath),
        catch: toFsOpError,
      }).pipe(Effect.result);
      if (
        realEntry._tag === "Failure" ||
        !isWithinRoot(realEntry.success, input.canonicalHome, input.platform)
      ) {
        skippedSymlinks.push(entryPath);
        continue;
      }
      names.push(entry.name);
    }

    names.sort();
    return { names, skippedSymlinks };
  },
);
