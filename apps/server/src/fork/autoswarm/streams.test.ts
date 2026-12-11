// oxlint-disable effecttsgo/node-builtin-import -- stream pager tests write synthetic JSONL fixtures (including >512 KiB lines) to temp dirs.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { readAutoswarmStreamPage } from "./streams.ts";

const TEST_PLATFORM = HostProcess.Platform.defaultValue();

const makeTempDir = () =>
  Effect.acquireRelease(
    Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-autoswarm-streams-"))),
    (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
  );

describe("autoswarm backward UTF-8 byte-offset stream pager", () => {
  it.effect("returns available:false when neither events.jsonl nor active live.jsonl exists", () =>
    Effect.gen(function* () {
      const root = yield* makeTempDir();
      const canonicalHome = yield* Effect.promise(() => NodeFSP.realpath(root));
      const callDir = NodePath.join(canonicalHome, "calls", "call_11111111");
      yield* Effect.promise(() => NodeFSP.mkdir(callDir, { recursive: true }));

      // Leftover live.jsonl must be ignored once result.json exists (hasResult: true).
      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          NodePath.join(callDir, "live.jsonl"),
          `${JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "hi" } })}\n`,
        ),
      );

      const completed = yield* readAutoswarmStreamPage({
        callDir,
        callId: "call_11111111",
        canonicalHome,
        platform: TEST_PLATFORM,
        provider: "omp",
        nativeSessionId: null,
        hasResult: true,
        includeRaw: false,
      });
      expect(completed.page.available).toBe(false);
      expect(completed.page.source).toBe("none");

      const active = yield* readAutoswarmStreamPage({
        callDir,
        callId: "call_11111111",
        canonicalHome,
        platform: TEST_PLATFORM,
        provider: "omp",
        nativeSessionId: null,
        hasResult: false,
        includeRaw: false,
      });
      expect(active.page.available).toBe(true);
      expect(active.page.source).toBe("live");
      expect(active.page.events).toMatchObject([{ kind: "message", text: "hi" }]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "pages backward across UTF-8 multibyte lines, trims trailing incomplete line, and enforces prompt replay cutoff",
    () =>
      Effect.gen(function* () {
        const root = yield* makeTempDir();
        const canonicalHome = yield* Effect.promise(() => NodeFSP.realpath(root));
        const callDir = NodePath.join(canonicalHome, "calls", "call_22222222");
        yield* Effect.promise(() => NodeFSP.mkdir(callDir, { recursive: true }));

        const lines = [
          JSON.stringify({
            type: "message_update",
            assistantMessageEvent: { type: "text_delta", delta: "回放前消息" },
          }),
          JSON.stringify({ autoswarm: "prompt" }),
          JSON.stringify({
            type: "message_update",
            assistantMessageEvent: { type: "text_delta", delta: "你好 🚀 1" },
          }),
          JSON.stringify({
            type: "message_update",
            assistantMessageEvent: { type: "text_delta", delta: "你好 🚀 2" },
          }),
          JSON.stringify({
            type: "message_update",
            assistantMessageEvent: { type: "text_delta", delta: "你好 🚀 3" },
          }),
        ];
        // Append an incomplete partial UTF-8 JSON line without trailing newline.
        const payload = `${lines.join("\n")}\n{"type":"message_update","partial":`;
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(callDir, "events.jsonl"), payload, "utf8"),
        );

        // Page 1: last 2 complete lines (trailing partial trimmed safely)
        const page1 = yield* readAutoswarmStreamPage({
          callDir,
          callId: "call_22222222",
          canonicalHome,
          platform: TEST_PLATFORM,
          provider: "pi",
          nativeSessionId: null,
          hasResult: true,
          maxLines: 2,
          includeRaw: false,
        });
        expect(page1.page.events.map((e) => e.text)).toEqual(["你好 🚀 2", "你好 🚀 3"]);
        expect(page1.page.before).toBeGreaterThan(0);

        // Page 2: load older events using page1.before -> hits {"autoswarm":"prompt"}, discards pre-prompt replay, sets before=0
        const page2 = yield* readAutoswarmStreamPage({
          callDir,
          callId: "call_22222222",
          canonicalHome,
          platform: TEST_PLATFORM,
          provider: "pi",
          nativeSessionId: null,
          hasResult: true,
          before: page1.page.before,
          maxLines: 10,
          includeRaw: false,
        });
        expect(page2.page.replayedBoundaryHit).toBe(true);
        expect(page2.page.before).toBe(0);
        expect(page2.page.events.map((e) => e.text)).toEqual(["你好 🚀 1"]);
      }).pipe(Effect.scoped),
  );

  it.effect("skips a 556 KiB single omp line without stalling and reports capture_truncated", () =>
    Effect.gen(function* () {
      const root = yield* makeTempDir();
      const canonicalHome = yield* Effect.promise(() => NodeFSP.realpath(root));
      const callDir = NodePath.join(canonicalHome, "calls", "call_746cac67");
      yield* Effect.promise(() => NodeFSP.mkdir(callDir, { recursive: true }));

      const beforeGiant = JSON.stringify({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "before-giant" },
      });
      const giantLine = JSON.stringify({
        type: "agent_end",
        blob: "a".repeat(560_000),
      });
      const afterGiant = JSON.stringify({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "after-giant" },
      });
      const truncatedMarker = JSON.stringify({
        autoswarm: "capture_truncated",
        limit_bytes: 67_108_864,
      });

      const content = `${beforeGiant}\n${giantLine}\n${afterGiant}\n${truncatedMarker}\n`;
      yield* Effect.promise(() =>
        NodeFSP.writeFile(NodePath.join(callDir, "events.jsonl"), content, "utf8"),
      );

      // Page 1: gets afterGiant + capture_truncated notice, before lands right after giantLine
      const page1 = yield* readAutoswarmStreamPage({
        callDir,
        callId: "call_746cac67",
        canonicalHome,
        platform: TEST_PLATFORM,
        provider: "omp",
        nativeSessionId: null,
        hasResult: true,
        includeRaw: false,
      });
      expect(page1.page.captureTruncated).toBe(true);
      expect(page1.page.events.some((e) => e.text === "after-giant")).toBe(true);
      expect(
        page1.page.events.some((e) => e.truncated === true && e.limitBytes === 67_108_864),
      ).toBe(true);
      expect(page1.page.before).toBeGreaterThan(0);

      // Page 2: crosses the 560 KiB single line -> emits oversized_line_skipped notice and makes strict progress
      const page2 = yield* readAutoswarmStreamPage({
        callDir,
        callId: "call_746cac67",
        canonicalHome,
        platform: TEST_PLATFORM,
        provider: "omp",
        nativeSessionId: null,
        hasResult: true,
        before: page1.page.before,
        includeRaw: false,
      });
      expect(page2.page.oversizedLinesSkipped).toBe(1);
      expect(page2.page.before).toBeLessThan(page1.page.before);
      expect(page2.warnings.some((w) => w.code === "oversized_line_skipped")).toBe(true);

      // Page 3: loads beforeGiant cleanly and reaches offset 0
      const page3 = yield* readAutoswarmStreamPage({
        callDir,
        callId: "call_746cac67",
        canonicalHome,
        platform: TEST_PLATFORM,
        provider: "omp",
        nativeSessionId: null,
        hasResult: true,
        before: page2.page.before,
        includeRaw: false,
      });
      expect(page3.page.before).toBe(0);
      expect(page3.page.events.map((e) => e.text)).toEqual(["before-giant"]);
    }).pipe(Effect.scoped),
  );
});
