// oxlint-disable effecttsgo/node-builtin-import -- cross-platform zero-sidecar liveness probes need node:fs/promises and node:child_process.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";

export interface RunnerLivenessHandle {
  readonly pid: number;
  readonly identity: string | null;
  readonly startedAt: string;
}

export interface RunnerLivenessProbeDeps {
  readonly platform: NodeJS.Platform;
  readonly readFileUtf8?: (filePath: string) => Promise<string>;
  readonly statLockFile?: (filePath: string) => Promise<{
    readonly isSymbolicLink: boolean;
    readonly isFile: boolean;
    readonly dev: number;
    readonly ino: number;
  } | null>;
  readonly probeWindowsLockByte0?: (filePath: string) => Promise<"locked" | "unlocked" | "missing">;
  readonly signalZero?: (pid: number) => "alive" | "eperm" | "esrch";
  readonly execPs?: (
    args: ReadonlyArray<string>,
    env?: NodeJS.ProcessEnv,
  ) => Promise<string | null>;
}

const PS_TIMEOUT_MS = 500;
const DARWIN_LSTART_TOLERANCE_MS = 5_000;

function errnoCode(error: unknown): string | undefined {
  if (error !== null && typeof error === "object" && "code" in error) {
    const code = (error as { readonly code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

const defaultReadFileUtf8 = (filePath: string) => NodeFSP.readFile(filePath, "utf8");

const defaultStatLockFile = async (filePath: string) => {
  try {
    const info = await NodeFSP.lstat(filePath);
    return {
      isSymbolicLink: info.isSymbolicLink(),
      isFile: info.isFile(),
      dev: info.dev,
      ino: info.ino,
    };
  } catch {
    return null;
  }
};

const defaultProbeWindowsLockByte0 = async (
  filePath: string,
): Promise<"locked" | "unlocked" | "missing"> => {
  let handle: NodeFSP.FileHandle | undefined;
  try {
    const info = await NodeFSP.lstat(filePath);
    if (info.isSymbolicLink() || !info.isFile()) return "missing";
    handle = await NodeFSP.open(filePath, "r");
    const buffer = Buffer.alloc(1);
    await handle.read(buffer, 0, 1, 0);
    return "unlocked";
  } catch (error) {
    const code = errnoCode(error);
    if (code === "EBUSY" || code === "EACCES") return "locked";
    if (code === "ENOENT") return "missing";
    return "unlocked";
  } finally {
    await handle?.close().catch(() => undefined);
  }
};

const defaultSignalZero = (pid: number): "alive" | "eperm" | "esrch" => {
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (error) {
    const code = errnoCode(error);
    if (code === "EPERM") return "eperm";
    return "esrch";
  }
};

const defaultExecPs = (
  args: ReadonlyArray<string>,
  env?: NodeJS.ProcessEnv,
): Promise<string | null> =>
  new Promise((resolve) => {
    NodeChildProcess.execFile(
      "ps",
      [...args],
      {
        timeout: PS_TIMEOUT_MS,
        encoding: "utf8",
        ...(env === undefined ? {} : { env }),
      },
      (error, stdout) => {
        if (error !== null) {
          resolve(null);
          return;
        }
        resolve(stdout);
      },
    );
  });

function linuxDevMajorMinor(dev: number): { readonly major: number; readonly minor: number } {
  // Linux 64-bit dev_t encoding (glibc sys/sysmacros.h gnu_dev_major/gnu_dev_minor).
  const big = BigInt(dev);
  const major = Number(((big >> 8n) & 0xfffn) | ((big >> 32n) & 0xfffff000n));
  const minor = Number((big & 0xffn) | ((big >> 12n) & 0xffffff00n));
  return { major, minor };
}

function matchesProcLocksInode(procLocks: string, dev: number, ino: number): boolean {
  const { major, minor } = linuxDevMajorMinor(dev);
  const target = `${major.toString(16)}:${minor.toString(16)}:${ino}`;
  const targetPadded = `${major.toString(16).padStart(2, "0")}:${minor.toString(16).padStart(2, "0")}:${ino}`;
  for (const rawLine of procLocks.split(/\r?\n/)) {
    const parts = rawLine.trim().split(/\s+/);
    if (parts.length < 6) continue;
    // Format: <idx>: FLOCK ADVISORY WRITE <pid> <major>:<minor>:<ino> <start> <end>
    if (parts[1] !== "FLOCK") continue;
    const lockTarget = parts[5];
    if (lockTarget === target || lockTarget === targetPadded) {
      return true;
    }
  }
  return false;
}

function checkLinuxProcStatAlive(procStat: string, expectedIdentity: string | null): boolean {
  const closeParen = procStat.lastIndexOf(")");
  if (closeParen < 0) return false;
  const tail = procStat.slice(closeParen + 2).trim();
  if (tail.length === 0) return false;
  const fields = tail.split(/\s+/);
  // fields[0] = state (Z = zombie), fields[19] = starttime (field 22 overall, 0-based after ') ').
  if (fields[0] === "Z") return false;
  if (expectedIdentity === null || expectedIdentity.length === 0) return true;
  return fields[19] === expectedIdentity;
}

function parsePsLstartAndStat(
  stdout: string,
): { readonly lstart: string; readonly stat: string } | null {
  const line = stdout.trim();
  if (line.length === 0) return null;
  const tokens = line.split(/\s+/);
  if (tokens.length < 2) return null;
  const stat = tokens[tokens.length - 1] ?? "";
  const lstart = tokens.slice(0, -1).join(" ");
  return { lstart, stat };
}

function parseDarwinLocaleFallbackLine(
  stdout: string,
): { readonly lstart: string; readonly stat: string; readonly command: string } | null {
  const line = stdout.trim();
  if (line.length === 0) return null;
  const tokens = line.split(/\s+/);
  // LC_ALL=C lstart is always 5 tokens (e.g. "Mon Nov 23 07:12:24 2026"), followed by stat and command.
  if (tokens.length < 7) return null;
  const lstart = tokens.slice(0, 5).join(" ");
  const stat = tokens[5] ?? "";
  const command = tokens.slice(6).join(" ");
  return { lstart, stat, command };
}

async function probeRunnerAliveAsync(
  callDir: string,
  handle: RunnerLivenessHandle | null,
  deps: RunnerLivenessProbeDeps,
): Promise<boolean> {
  const readFileUtf8 = deps.readFileUtf8 ?? defaultReadFileUtf8;
  const statLockFile = deps.statLockFile ?? defaultStatLockFile;
  const probeWindowsLockByte0 = deps.probeWindowsLockByte0 ?? defaultProbeWindowsLockByte0;
  const signalZero = deps.signalZero ?? defaultSignalZero;
  const execPs = deps.execPs ?? defaultExecPs;

  const lockPath = NodePath.join(callDir, "runner.lock");

  if (deps.platform === "linux") {
    const lockStat = await statLockFile(lockPath);
    if (lockStat !== null && !lockStat.isSymbolicLink && lockStat.isFile) {
      try {
        const procLocks = await readFileUtf8("/proc/locks");
        if (matchesProcLocksInode(procLocks, lockStat.dev, lockStat.ino)) {
          return true;
        }
      } catch {
        // Fall through to /proc/<pid>/stat check if /proc/locks is unavailable.
      }
    }
    if (handle === null || !Number.isInteger(handle.pid) || handle.pid <= 0) {
      return false;
    }
    try {
      const procStat = await readFileUtf8(`/proc/${handle.pid}/stat`);
      return checkLinuxProcStatAlive(procStat, handle.identity);
    } catch {
      return false;
    }
  }

  if (deps.platform === "win32") {
    const lockState = await probeWindowsLockByte0(lockPath);
    if (lockState === "locked") return true;
    if (lockState === "unlocked") return false;
    if (handle === null || !Number.isInteger(handle.pid) || handle.pid <= 0) {
      return false;
    }
    const signal = signalZero(handle.pid);
    return signal === "alive" || signal === "eperm";
  }

  // macOS (darwin) and other BSD/POSIX hosts: fast kill(0) pre-check + shell-free ps verification.
  if (handle === null || !Number.isInteger(handle.pid) || handle.pid <= 0) {
    return false;
  }
  const signal = signalZero(handle.pid);
  if (signal === "esrch") return false;

  const pidArg = String(handle.pid);
  const rawPs = await execPs(["-p", pidArg, "-o", "lstart=", "-o", "stat="]);
  if (rawPs !== null) {
    const parsed = parsePsLstartAndStat(rawPs);
    if (parsed !== null) {
      if (parsed.stat.startsWith("Z")) return false;
      if (
        handle.identity !== null &&
        handle.identity.length > 0 &&
        parsed.lstart === handle.identity.trim().replace(/\s+/g, " ")
      ) {
        return true;
      }
    }
  }

  // Fallback for macOS LC_TIME locale mismatch (e.g. zh_CN vs English lstart in handle.identity).
  const fallbackPs = await execPs(
    ["-p", pidArg, "-o", "lstart=", "-o", "stat=", "-o", "command="],
    { ...process.env, LC_ALL: "C" },
  );
  if (fallbackPs === null) return false;
  const fallback = parseDarwinLocaleFallbackLine(fallbackPs);
  if (fallback === null || fallback.stat.startsWith("Z")) return false;

  const startedAtMs = Date.parse(handle.startedAt);
  const lstartMs = Date.parse(fallback.lstart);
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(lstartMs)) {
    return false;
  }
  if (Math.abs(lstartMs - startedAtMs) > DARWIN_LSTART_TOLERANCE_MS) {
    return false;
  }
  return /\b(?:autoswarm|python\d*(?:\.\d+)?)\b/i.test(fallback.command);
}

export const probeRunnerAlive = Effect.fn("AutoswarmObserver.probeRunnerAlive")(function* (
  callDir: string,
  handle: RunnerLivenessHandle | null,
  deps: RunnerLivenessProbeDeps,
): Effect.fn.Return<boolean> {
  return yield* Effect.promise(() => probeRunnerAliveAsync(callDir, handle, deps));
});
