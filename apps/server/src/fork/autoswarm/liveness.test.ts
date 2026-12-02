import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { probeRunnerAlive } from "./liveness.ts";

describe("autoswarm pure-TS cross-platform liveness probe", () => {
  it.effect(
    "checks Linux /proc/locks FLOCK inode match first, then /proc/<pid>/stat with zombie rejection",
    () =>
      Effect.gen(function* () {
        // dev_t encoding: major=8, minor=1 => (8 << 8) | 1 = 2049
        const dev = (8 << 8) | 1;
        const ino = 987654;
        const flockAlive = yield* probeRunnerAlive(
          "/tmp/call_1",
          { pid: 4242, identity: "123456", startedAt: "2026-11-28T07:18:39Z" },
          {
            platform: "linux",
            statLockFile: async () => ({ isSymbolicLink: false, isFile: true, dev, ino }),
            readFileUtf8: async (p) =>
              p === "/proc/locks" ? `1: FLOCK  ADVISORY  WRITE 4242 08:01:${ino} 0 EOF\n` : "",
          },
        );
        expect(flockAlive).toBe(true);

        // Unlocked + zombie state 'Z' in /proc/<pid>/stat -> dead
        const statFields: string[] = Array.from({ length: 22 }, (_, i) =>
          i === 19 ? "55555" : "0",
        );
        statFields[0] = "Z";
        const zombie = yield* probeRunnerAlive(
          "/tmp/call_1",
          { pid: 4242, identity: "55555", startedAt: "2026-11-28T07:18:39Z" },
          {
            platform: "linux",
            statLockFile: async () => null,
            readFileUtf8: async () => `4242 (python3 (runner)) ${statFields.join(" ")}`,
          },
        );
        expect(zombie).toBe(false);

        // Running state 'S' + matching starttime identity -> alive
        statFields[0] = "S";
        const procAlive = yield* probeRunnerAlive(
          "/tmp/call_1",
          { pid: 4242, identity: "55555", startedAt: "2026-11-28T07:18:39Z" },
          {
            platform: "linux",
            statLockFile: async () => null,
            readFileUtf8: async () => `4242 (python3) ${statFields.join(" ")}`,
          },
        );
        expect(procAlive).toBe(true);

        // PID reuse: starttime mismatch -> dead
        const pidReused = yield* probeRunnerAlive(
          "/tmp/call_1",
          { pid: 4242, identity: "99999", startedAt: "2026-11-28T07:18:39Z" },
          {
            platform: "linux",
            statLockFile: async () => null,
            readFileUtf8: async () => `4242 (python3) ${statFields.join(" ")}`,
          },
        );
        expect(pidReused).toBe(false);
      }),
  );

  it.effect(
    "checks Windows byte-0 lock violation and falls back to kill(0) when lock is absent",
    () =>
      Effect.gen(function* () {
        const locked = yield* probeRunnerAlive(
          "C:\\autoswarm\\calls\\call_1",
          { pid: 99, identity: "133800000000", startedAt: "2026-11-28T07:18:39Z" },
          {
            platform: "win32",
            probeWindowsLockByte0: async () => "locked",
          },
        );
        expect(locked).toBe(true);

        const unlocked = yield* probeRunnerAlive(
          "C:\\autoswarm\\calls\\call_1",
          { pid: 99, identity: "133800000000", startedAt: "2026-11-28T07:18:39Z" },
          {
            platform: "win32",
            probeWindowsLockByte0: async () => "unlocked",
          },
        );
        expect(unlocked).toBe(false);

        const fallbackAlive = yield* probeRunnerAlive(
          "C:\\autoswarm\\calls\\call_1",
          { pid: 99, identity: null, startedAt: "2026-11-28T07:18:39Z" },
          {
            platform: "win32",
            probeWindowsLockByte0: async () => "missing",
            signalZero: () => "alive",
          },
        );
        expect(fallbackAlive).toBe(true);
      }),
  );

  it.effect(
    "handles macOS ESRCH fast exit, zh_CN/English lstart exact match, LC_ALL=C fallback, and zombie Z",
    () =>
      Effect.gen(function* () {
        let psCalled = false;
        const esrch = yield* probeRunnerAlive(
          "/tmp/call_1",
          { pid: 7777, identity: "Mon Nov 23 07:12:24 2026", startedAt: "2026-11-23T07:12:24Z" },
          {
            platform: "darwin",
            signalZero: () => "esrch",
            execPs: async () => {
              psCalled = true;
              return null;
            },
          },
        );
        expect(esrch).toBe(false);
        expect(psCalled).toBe(false);

        // Exact zh_CN lstart match
        const zhExact = yield* probeRunnerAlive(
          "/tmp/call_1",
          { pid: 7777, identity: "六 11月/28 07:18:39 2026", startedAt: "2026-11-28T07:18:39Z" },
          {
            platform: "darwin",
            signalZero: () => "alive",
            execPs: async () => "  六 11月/28 07:18:39 2026 S+\n",
          },
        );
        expect(zhExact).toBe(true);

        // Single-digit day double space ("Dec  1") matches on first ps call without LC_ALL=C fallback
        let singleDigitPsCalls = 0;
        const singleDigitExact = yield* probeRunnerAlive(
          "/tmp/call_1",
          { pid: 7777, identity: "Tue Dec  1 09:45:12 2026", startedAt: "2026-12-01T09:45:12Z" },
          {
            platform: "darwin",
            signalZero: () => "alive",
            execPs: async () => {
              singleDigitPsCalls += 1;
              return "Tue Dec  1 09:45:12 2026 S\n";
            },
          },
        );
        expect(singleDigitExact).toBe(true);
        expect(singleDigitPsCalls).toBe(1);

        // Zombie Z is always rejected even if lstart matches
        const zombie = yield* probeRunnerAlive(
          "/tmp/call_1",
          { pid: 7777, identity: "Mon Nov 23 07:12:24 2026", startedAt: "2026-11-23T07:12:24Z" },
          {
            platform: "darwin",
            signalZero: () => "alive",
            execPs: async () => "Mon Nov 23 07:12:24 2026 Z+\n",
          },
        );
        expect(zombie).toBe(false);

        // Locale mismatch (handle stored zh_CN, server runs with en/C) -> LC_ALL=C fallback matches within ±5s
        const fallbackMs = Date.parse("Sat Nov 28 07:18:41 2026");
        const fallbackStartedIso = DateTime.formatIso(DateTime.makeUnsafe(fallbackMs - 2_000));
        const localeFallback = yield* probeRunnerAlive(
          "/tmp/call_1",
          { pid: 7777, identity: "六 11月/28 07:18:39 2026", startedAt: fallbackStartedIso },
          {
            platform: "darwin",
            signalZero: () => "alive",
            execPs: async (_args, env) =>
              env?.["LC_ALL"] === "C"
                ? "Sat Nov 28 07:18:41 2026 S /usr/bin/python3 -m autoswarm.runner\n"
                : "Sat Nov 28 07:18:41 2026 S\n",
          },
        );
        expect(localeFallback).toBe(true);

        // PID reused by unrelated process -> rejected by command check
        const unrelatedPid = yield* probeRunnerAlive(
          "/tmp/call_1",
          { pid: 7777, identity: "六 11月/28 07:18:39 2026", startedAt: fallbackStartedIso },
          {
            platform: "darwin",
            signalZero: () => "alive",
            execPs: async (_args, env) =>
              env?.["LC_ALL"] === "C"
                ? "Sat Nov 28 07:18:41 2026 S /Applications/Safari.app/Contents/MacOS/Safari\n"
                : "Sat Nov 28 07:18:41 2026 S\n",
          },
        );
        expect(unrelatedPid).toBe(false);
      }),
  );

  it.effect(
    "decodes Linux 64-bit dev_t major >= 4096 without leaking high major bits into minor",
    () =>
      Effect.gen(function* () {
        // major = 4097 (0x1001), minor = 260 (0x104):
        // major low 12 bits = 0x001 at bits 8..19, high bits = 0x1000 at bits 44..63 (shifted << 32)
        // minor low 8 bits = 0x04 at bits 0..7, high bits = 0x100 at bits 20..43 (shifted << 12)
        const major = 4097n;
        const minor = 260n;
        const dev64 = Number(
          ((major & 0xfffn) << 8n) |
            ((major & 0xfffff000n) << 32n) |
            (minor & 0xffn) |
            ((minor & 0xffffff00n) << 12n),
        );
        const ino = 424242;
        const alive = yield* probeRunnerAlive(
          "/tmp/call_hi",
          { pid: 100, identity: "1", startedAt: "2026-12-01T00:00:00Z" },
          {
            platform: "linux",
            statLockFile: async () => ({ isSymbolicLink: false, isFile: true, dev: dev64, ino }),
            readFileUtf8: async () => `1: FLOCK ADVISORY WRITE 100 1001:104:${ino} 0 EOF\n`,
          },
        );
        expect(alive).toBe(true);
      }),
  );
});
