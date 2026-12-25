import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { AntigravitySessionTelemetryResult } from "@t3tools/contracts/antigravityTelemetry";
import { ProviderThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { resolveAntigravityInstanceDirectories } from "../antigravityAuthSupport.ts";
import {
  apportionCounts,
  readAntigravitySessionTelemetry,
  readAntigravityThreadTelemetry,
  resolveRequestSpeed,
  robustPeakTps,
  summarizeTtftValues,
} from "./AntigravitySessionTelemetry.ts";

const SESSION_ID = "047c62f6-607b-44db-bfbe-f83b67e9e8b1";
const T0 = Date.UTC(2026, 11, 3, 10, 0, 0);
const isoAt = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const decodeResult = Schema.decodeUnknownSync(AntigravitySessionTelemetryResult);

type Part = ReadonlyArray<number>;
const varint = (value: number): Array<number> => {
  const bytes: Array<number> = [];
  let rest = value;
  while (rest >= 0x80) {
    bytes.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  return [...bytes, rest];
};
const num = (field: number, value: number): Part => [...varint(field * 8), ...varint(value)];
const bytes = (field: number, value: string | Uint8Array): Part => {
  const encoded = typeof value === "string" ? new TextEncoder().encode(value) : value;
  return [...varint(field * 8 + 2), ...varint(encoded.length), ...encoded];
};
const msg = (...parts: ReadonlyArray<Part>) => Uint8Array.from(parts.flat());
const sub = (field: number, ...parts: ReadonlyArray<Part>) => bytes(field, msg(...parts));
const time = (field: number, ms: number) =>
  sub(field, num(1, Math.floor(ms / 1000)), num(2, Math.round((ms % 1000) * 1e6)));

interface GenerationFixture {
  readonly steps: ReadonlyArray<number>;
  readonly model?: string;
  readonly modelEnum?: number;
  readonly executionModelEnum?: number;
  readonly input?: number;
  readonly cache?: number;
  readonly output?: number;
  readonly thinking?: number;
  readonly ttftMs?: number;
  readonly streamingMs?: number;
  readonly retries?: number;
  readonly retryErrors?: ReadonlyArray<string>;
  readonly requestId?: string;
  readonly executionId?: string;
  readonly error?: string;
  readonly context?: {
    readonly used: number;
    readonly max: number;
    readonly groups: ReadonlyArray<{
      readonly label: string;
      readonly tokens: number;
      readonly children?: ReadonlyArray<{ readonly label: string; readonly tokens: number }>;
    }>;
  };
}

const encodeGeneration = (fixture: GenerationFixture) =>
  msg(
    sub(
      1,
      fixture.modelEnum === undefined ? [] : num(3, fixture.modelEnum),
      fixture.model === undefined ? [] : bytes(21, fixture.model),
      sub(
        4,
        num(2, fixture.input ?? 0),
        num(3, fixture.output ?? 0),
        num(5, fixture.cache ?? 0),
        num(9, fixture.thinking ?? 0),
      ),
      fixture.context === undefined
        ? []
        : sub(
            9,
            sub(
              10,
              num(1, fixture.context.used),
              num(4, fixture.context.max),
              sub(
                3,
                ...fixture.context.groups.map((group) =>
                  sub(
                    1,
                    bytes(1, group.label),
                    num(4, group.tokens),
                    ...(group.children ?? []).map((child) =>
                      sub(5, bytes(1, child.label), num(3, child.tokens)),
                    ),
                  ),
                ),
              ),
            ),
          ),
      fixture.ttftMs === undefined ? [] : time(11, fixture.ttftMs),
      fixture.streamingMs === undefined ? [] : time(12, fixture.streamingMs),
      num(14, fixture.retries ?? 0),
      ...(fixture.retryErrors ?? []).map((error) => sub(17, bytes(3, error))),
      fixture.requestId === undefined
        ? []
        : sub(20, bytes(1, "request_id"), bytes(2, fixture.requestId)),
    ),
    ...fixture.steps.map((step) => num(2, step)),
    fixture.executionModelEnum === undefined
      ? []
      : sub(3, sub(60, num(1, fixture.executionModelEnum))),
    bytes(4, fixture.executionId ?? "exec-1"),
    fixture.error === undefined ? [] : bytes(5, fixture.error),
  );

interface StepFixture {
  readonly idx: number;
  readonly stepType?: number;
  readonly status?: number;
  readonly createdMs?: number;
  readonly viewableMs?: number;
  readonly finishedMs?: number;
  readonly completedMs?: number;
  readonly usage?: { readonly input: number; readonly output: number; readonly cache?: number };
  readonly payload?: Uint8Array;
}

const encodeStepMetadata = (step: StepFixture) =>
  msg(
    step.createdMs === undefined ? [] : time(1, step.createdMs),
    step.viewableMs === undefined ? [] : time(6, step.viewableMs),
    step.finishedMs === undefined ? [] : time(7, step.finishedMs),
    step.completedMs === undefined ? [] : time(8, step.completedMs),
    step.usage === undefined
      ? []
      : sub(9, num(2, step.usage.input), num(3, step.usage.output), num(5, step.usage.cache ?? 0)),
  );

const transcriptLine = (step: Record<string, unknown>) => JSON.stringify(step);

const writeSession = Effect.fn("writeSession")(function* (input: {
  readonly profileDirectory: string;
  readonly sessionId?: string;
  readonly generations: ReadonlyArray<GenerationFixture>;
  readonly steps?: ReadonlyArray<StepFixture>;
  readonly transcript?: ReadonlyArray<Record<string, unknown>>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sessionId = input.sessionId ?? SESSION_ID;
  const conversations = path.join(input.profileDirectory, "antigravity-acp", "conversations");
  const logs = path.join(
    input.profileDirectory,
    "antigravity-acp",
    "brain",
    sessionId,
    ".system_generated",
    "logs",
  );
  yield* fs.makeDirectory(conversations, { recursive: true });
  yield* fs.makeDirectory(logs, { recursive: true });
  const databasePath = path.join(conversations, `${sessionId}.db`);
  yield* fs.remove(databasePath, { force: true });
  const database = new NodeSqlite.DatabaseSync(databasePath);
  try {
    database.exec(
      "CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);" +
        "CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL DEFAULT 0, " +
        "status INTEGER NOT NULL DEFAULT 0, metadata BLOB, step_payload BLOB);",
    );
    const insertGeneration = database.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)");
    for (const [index, generation] of input.generations.entries()) {
      insertGeneration.run(index, encodeGeneration(generation));
    }
    const insertStep = database.prepare(
      "INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)",
    );
    for (const step of input.steps ?? []) {
      insertStep.run(
        step.idx,
        step.stepType ?? 15,
        step.status ?? 3,
        encodeStepMetadata(step),
        step.payload ?? null,
      );
    }
  } finally {
    database.close();
  }
  yield* fs.writeFileString(
    path.join(logs, "transcript.jsonl"),
    (input.transcript ?? []).map(transcriptLine).join("\n"),
  );
  return databasePath;
});

const makeProfile = Effect.fn("makeProfile")(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-telemetry-" });
});

const read = (profileDirectory: string, sessionId = SESSION_ID) =>
  readAntigravitySessionTelemetry({ profileDirectory, sessionId }).pipe(Effect.map(decodeResult));

const sumTokens = (items: ReadonlyArray<{ readonly tokens: number }>) =>
  items.reduce((sum, item) => sum + item.tokens, 0);

describe("Antigravity telemetry algorithms", () => {
  it("apportions weights with the largest remainder so the total is exact", () => {
    expect(apportionCounts([1, 1, 1], 10)).toEqual([4, 3, 3]);
    expect(sumTokens(apportionCounts([3179, 147, 598], 4100).map((tokens) => ({ tokens })))).toBe(
      4100,
    );
    expect(apportionCounts([0, 0], 10)).toEqual([0, 0]);
  });

  it("times a buffered tail flush over the whole request instead of the stream", () => {
    expect(resolveRequestSpeed({ outputTokens: 800, ttftMs: 1000, streamingMs: 4000 })).toEqual({
      durationMs: 5000,
      tpsDurationMs: 4000,
      tps: 200,
      wholeTps: 160,
      tpsMode: "stream",
    });
    expect(resolveRequestSpeed({ outputTokens: 2000, ttftMs: 60000, streamingMs: 1000 })).toEqual({
      durationMs: 61000,
      tpsDurationMs: 61000,
      tps: 32.8,
      wholeTps: 32.8,
      tpsMode: "whole",
    });
  });

  it("fences an outlier stream speed out of the peak", () => {
    const row = (tps: number, wholeTps: number) => ({
      kind: "generation" as const,
      outputTokens: 1000,
      ttftMs: 1000,
      streamingMs: 5000,
      durationMs: 6000,
      tpsDurationMs: 5000,
      tps,
      wholeTps,
      tpsMode: "stream" as const,
    });
    const rows = [row(100, 80), row(110, 90), row(120, 95), row(105, 85), row(115, 90)];
    expect(robustPeakTps([...rows, row(2000, 50)])).toBe(120);
    expect(robustPeakTps(rows)).toBe(120);
    expect(robustPeakTps([])).toBeNull();
  });

  it("prefers genuine TTFT samples over buffered ones", () => {
    expect(summarizeTtftValues([1000, 3000, 2000], [90000])).toEqual({
      avgTtftMs: 2000,
      p50TtftMs: 2000,
      p90TtftMs: 2800,
      lastTtftMs: 2000,
    });
    expect(summarizeTtftValues([], [90000]).avgTtftMs).toBe(90000);
  });
});

it.layer(NodeServices.layer)("readAntigravitySessionTelemetry", (it) => {
  it.effect("reads context, requests and session stats from the native files", () =>
    Effect.gen(function* () {
      const profileDirectory = yield* makeProfile();
      yield* writeSession({
        profileDirectory,
        generations: [
          {
            steps: [1, 2],
            model: "Gemini 4 Neon (High)",
            input: 1000,
            cache: 9000,
            output: 600,
            thinking: 100,
            ttftMs: 2000,
            streamingMs: 3000,
            requestId: "req-0",
            context: {
              used: 9500,
              max: 100_000,
              groups: [{ label: "Chat Messages", tokens: 9500 }],
            },
          },
          {
            steps: [3, 4],
            model: "Gemini 4 Neon (High)",
            input: 500,
            cache: 19_500,
            output: 800,
            thinking: 50,
            ttftMs: 1000,
            streamingMs: 4000,
            requestId: "req-1",
            context: {
              used: 19_800,
              max: 100_000,
              groups: [
                {
                  label: "System Prompt",
                  tokens: 1000,
                  children: [
                    { label: "identity", tokens: 400 },
                    { label: "rules", tokens: 200 },
                    { label: "skills", tokens: 400 },
                  ],
                },
                {
                  label: "Mcp Tools",
                  tokens: 300,
                  children: [{ label: "Mcp Tools", tokens: 300 }],
                },
                {
                  label: "Tools",
                  tokens: 500,
                  children: [
                    { label: "run_command", tokens: 300 },
                    { label: "read_file", tokens: 200 },
                  ],
                },
                { label: "Chat Messages", tokens: 18_000 },
              ],
            },
          },
        ],
        steps: [
          { idx: 1, createdMs: T0 },
          { idx: 2, createdMs: T0 + 1000 },
          { idx: 3, createdMs: T0 + 20_000 },
          { idx: 4, createdMs: T0 + 21_000 },
        ],
        transcript: [
          { step_index: 0, type: "USER_INPUT", content: "<USER_REQUEST>hi</USER_REQUEST>" },
          {
            step_index: 1,
            type: "PLANNER_RESPONSE",
            model: "gemini-4-neon-high",
            input_tokens: 1000,
            cache_read_tokens: 9000,
            output_tokens: 600,
            tool_calls: [{ name: "run_command" }, { name: "read_file" }],
          },
          {
            step_index: 2,
            type: "GENERIC",
            content: `Created At: ${isoAt(T0)}\nCompleted At: ${isoAt(T0 + 10_000)}\nok`,
          },
          {
            step_index: 3,
            type: "GENERIC",
            content: `Created At: ${isoAt(T0 + 5000)}\nCompleted At: ${isoAt(T0 + 15_000)}\nok`,
          },
          {
            step_index: 4,
            type: "PLANNER_RESPONSE",
            content: "done",
            input_tokens: 500,
            cache_read_tokens: 19_500,
            output_tokens: 800,
          },
        ],
      });

      const result = yield* read(profileDirectory);
      expect(result.available).toBe(true);
      expect(result.conversationId).toBe(SESSION_ID);
      expect(result.modelName).toBe("Gemini 4 Neon (High)");

      const context = result.context!;
      // Provider usage (input + cache read) wins over the client's 19,800 estimate.
      expect(context.usedTokens).toBe(20_000);
      expect(context.maxTokens).toBe(100_000);
      expect(context.usedPercent).toBe(20);
      expect(context.freePercent).toBe(80);
      expect(context.compactedPending).toBe(false);
      expect(context.categories.map((category) => [category.key, category.label])).toEqual([
        ["system-prompt", "System Prompt"],
        ["skills", "Skills"],
        ["mcp-tools", "MCP Tools"],
        ["tools", "Tools"],
        ["chat-messages", "Chat Messages"],
        ["free", "Free space"],
      ]);
      const active = context.categories.filter((category) => category.tone === "active");
      expect(sumTokens(active)).toBe(context.usedTokens);
      for (const category of active) {
        if (category.children.length > 0)
          expect(sumTokens(category.children)).toBe(category.tokens);
      }
      const systemPrompt = active[0]!;
      expect(systemPrompt.reportedTokens).toBe(600);
      expect(systemPrompt.children.map((child) => child.label)).toEqual(["identity", "rules"]);
      // A lone child named like its parent adds nothing.
      expect(active[2]!.children).toEqual([]);
      expect(context.categories.at(-1)).toMatchObject({ tokens: 80_000, tone: "free" });
      expect(context.models).toEqual([
        {
          key: ":neon",
          role: "",
          shortName: "Neon",
          fullName: "Gemini 4 Neon (High)",
          usedTokens: 20_000,
          maxTokens: 100_000,
          usedPercent: 20,
          compactions: 0,
          isCurrent: true,
        },
      ]);

      expect(result.stats).toMatchObject({
        turnCount: 1,
        stepCount: 5,
        totalTokens: 31_400,
        inputTokens: 1500,
        cacheReadTokens: 28_500,
        outputTokens: 1400,
        thinkingTokens: 150,
        cacheHitPercent: 95,
        tps: 200,
        latestTps: 200,
        avgTtftMs: 1500,
        lastTtftMs: 1000,
        modelTimeMs: 10_000,
        // Two overlapping tool calls, 0-10s and 5-15s, merge to 15s.
        toolTimeMs: 15_000,
        requestCount: 2,
        errorCount: 0,
        toolCount: 2,
      });
      expect(result.recentRequests.map((request) => [request.id, request.index])).toEqual([
        ["req-0", 0],
        ["req-1", 1],
      ]);
      expect(result.recentRequests[1]).toMatchObject({
        kind: "generation",
        timestampMs: T0 + 20_000,
        tps: 200,
        wholeTps: 160,
        tpsMode: "stream",
      });
    }),
  );

  it.effect("estimates the context after a compaction the model has not seen yet", () =>
    Effect.gen(function* () {
      const profileDirectory = yield* makeProfile();
      const summary = "x".repeat(3800); // ~1,000 estimated tokens
      yield* writeSession({
        profileDirectory,
        generations: [
          {
            steps: [1, 2],
            model: "Gemini 4 Neon (High)",
            input: 5000,
            cache: 45_000,
            output: 500,
            context: {
              used: 50_000,
              max: 100_000,
              groups: [
                { label: "System Prompt", tokens: 5000 },
                { label: "Chat Messages", tokens: 45_000 },
              ],
            },
          },
        ],
        steps: [
          { idx: 1, createdMs: T0 },
          {
            idx: 5,
            stepType: 23,
            status: 3,
            createdMs: T0 + 60_000,
            completedMs: T0 + 70_000,
            usage: { input: 40_000, output: 1000 },
            payload: msg(sub(30, bytes(5, summary))),
          },
        ],
      });

      const result = yield* read(profileDirectory);
      const context = result.context!;
      expect(context.compactedPending).toBe(true);
      expect(context.preCompactUsedTokens).toBe(50_000);
      expect(context.preCompactPercent).toBe(50);
      expect(context.usedTokens).toBe(6000);
      expect(context.compactions).toBe(1);
      expect(context.models[0]).toMatchObject({ usedTokens: 6000, usedPercent: 6, compactions: 1 });
      expect(context.categories.map((category) => [category.key, category.tokens])).toEqual([
        ["system-prompt", 5000],
        ["chat-messages", 1000],
        ["free", 94_000],
      ]);
      expect(result.recentRequests.map((request) => [request.kind, request.model])).toEqual([
        ["generation", "Gemini 4 Neon (High)"],
        ["compaction", "Gemini 4 Neon (High)"],
      ]);
      expect(result.recentRequests[1]).toMatchObject({ durationMs: 10_000, inputTokens: 40_000 });
      expect(result.stats?.requestCount).toBe(2);
    }),
  );

  it.effect("labels Orchestrator planner and execution models", () =>
    Effect.gen(function* () {
      const profileDirectory = yield* makeProfile();
      const groups = [{ label: "Chat Messages", tokens: 1000 }];
      yield* writeSession({
        profileDirectory,
        generations: [
          {
            steps: [1],
            modelEnum: 1537,
            executionModelEnum: 1532,
            input: 1000,
            output: 100,
            context: { used: 1000, max: 200_000, groups },
          },
          {
            steps: [2],
            modelEnum: 1532,
            executionModelEnum: 1532,
            input: 3000,
            output: 100,
            context: { used: 3000, max: 100_000, groups },
          },
        ],
      });
      const context = (yield* read(profileDirectory)).context!;
      expect(context.hasOrchestrator).toBe(true);
      expect(context.models.map((model) => [model.role, model.shortName, model.isCurrent])).toEqual(
        [
          ["planner", "Orchestrator", false],
          ["execution", "Neon", true],
        ],
      );
    }),
  );

  it.effect("counts a failed request and its error step once and keeps the payload bounded", () =>
    Effect.gen(function* () {
      const profileDirectory = yield* makeProfile();
      const longError = "e".repeat(500);
      const children = Array.from({ length: 40 }, (_, index) => ({
        label: `message-${index}`,
        tokens: 100 + index,
      }));
      yield* writeSession({
        profileDirectory,
        generations: [
          ...Array.from({ length: 70 }, (_, index): GenerationFixture => ({
            steps: [index + 1],
            model: "Gemini 4 Neon (High)",
            input: 100,
            output: 10,
            requestId: `req-${index}`,
          })),
          {
            steps: [71],
            model: "Gemini 4 Neon (High)",
            input: 100,
            error: "boom",
            retries: 8,
            retryErrors: Array.from({ length: 8 }, () => longError),
            context: {
              used: sumTokens(children),
              max: 100_000,
              groups: [{ label: "Chat Messages", tokens: sumTokens(children), children }],
            },
          },
        ],
        transcript: [
          { step_index: 0, type: "USER_INPUT", content: "go" },
          { step_index: 71, type: "ERROR_MESSAGE", content: "Error: boom" },
          { step_index: 72, type: "ERROR_MESSAGE", content: "Error: another" },
        ],
      });
      const result = yield* read(profileDirectory);
      expect(result.stats?.requestCount).toBe(71);
      expect(result.stats?.errorCount).toBe(2);
      expect(result.stats?.retryCount).toBe(8);
      expect(result.recentRequests).toHaveLength(64);
      expect(result.recentRequests[0]?.index).toBe(7);
      const failed = result.recentRequests.at(-1)!;
      expect(failed.error).toBe("boom");
      expect(failed.retryErrors).toHaveLength(5);
      expect(failed.retryErrors.every((error) => error.length <= 200)).toBe(true);
      const messages = result.context!.categories[0]!;
      expect(messages.children).toHaveLength(32);
      expect(messages.children.at(-1)?.label).toBe("Other");
      expect(sumTokens(messages.children)).toBe(messages.tokens);
    }),
  );

  it.effect("answers unavailable for a missing, linked or invalid session without throwing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const profileDirectory = yield* makeProfile();
      expect((yield* read(profileDirectory)).available).toBe(false);
      expect((yield* read(profileDirectory, "../escape")).available).toBe(false);
      expect((yield* read(path.join(profileDirectory, "missing"))).available).toBe(false);
      if (!symlinksSupported) return;
      const elsewhere = yield* makeProfile();
      const target = yield* writeSession({ profileDirectory: elsewhere, generations: [] });
      const conversations = path.join(profileDirectory, "antigravity-acp", "conversations");
      yield* fs.makeDirectory(conversations, { recursive: true });
      yield* fs.symlink(target, path.join(conversations, `${SESSION_ID}.db`));
      expect((yield* read(profileDirectory)).available).toBe(false);
    }),
  );

  it.effect("reuses the decoded session until a file changes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const profileDirectory = yield* makeProfile();
      yield* writeSession({
        profileDirectory,
        generations: [{ steps: [1], model: "Gemini 4 Neon (High)", input: 10, output: 1 }],
        transcript: [{ step_index: 0, type: "USER_INPUT", content: "go" }],
      });
      const first = yield* readAntigravitySessionTelemetry({
        profileDirectory,
        sessionId: SESSION_ID,
      });
      const second = yield* readAntigravitySessionTelemetry({
        profileDirectory,
        sessionId: SESSION_ID,
      });
      expect(second).toBe(first);
      expect(first.stats?.turnCount).toBe(1);
      yield* fs.writeFileString(
        path.join(
          profileDirectory,
          "antigravity-acp",
          "brain",
          SESSION_ID,
          ".system_generated",
          "logs",
          "transcript.jsonl",
        ),
        [
          { step_index: 0, type: "USER_INPUT", content: "go" },
          { step_index: 2, type: "USER_INPUT", content: "again" },
        ]
          .map(transcriptLine)
          .join("\n"),
      );
      const third = yield* readAntigravitySessionTelemetry({
        profileDirectory,
        sessionId: SESSION_ID,
      });
      expect(third.stats?.turnCount).toBe(2);
    }),
  );
});

it.layer(NodeServices.layer)("readAntigravityThreadTelemetry", (it) => {
  const providerThreadId = ProviderThreadId.make("provider-thread-1");
  const instanceId = ProviderInstanceId.make("antigravity");
  const providerThread = (driver: string) => ({
    id: providerThreadId,
    driver: ProviderDriverKind.make(driver),
    providerInstanceId: instanceId,
    nativeThreadRef: {
      driver: ProviderDriverKind.make(driver),
      nativeId: SESSION_ID,
      strength: "strong" as const,
    },
  });

  it.effect("reads the active Antigravity provider thread's session", () =>
    Effect.gen(function* () {
      const stateDir = yield* makeProfile();
      const { profile } = yield* resolveAntigravityInstanceDirectories(stateDir, instanceId).pipe(
        Effect.provide(Digest.layerWebCrypto),
      );
      yield* writeSession({
        profileDirectory: profile,
        generations: [{ steps: [1], model: "Gemini 4 Neon (High)", input: 10, output: 1 }],
      });
      const result = yield* readAntigravityThreadTelemetry({
        stateDir,
        records: Effect.succeed({
          thread: { activeProviderThreadId: providerThreadId },
          providerThreads: [providerThread("antigravity")],
        }),
      });
      expect(result).toMatchObject({ available: true, conversationId: SESSION_ID });
    }),
  );

  it.effect("answers unavailable for another driver or unreadable thread records", () =>
    Effect.gen(function* () {
      const stateDir = yield* makeProfile();
      const otherDriver = yield* readAntigravityThreadTelemetry({
        stateDir,
        records: Effect.succeed({
          thread: { activeProviderThreadId: providerThreadId },
          providerThreads: [providerThread("codex")],
        }),
      });
      expect(otherDriver).toMatchObject({ available: false, context: null, recentRequests: [] });
      const missingThread = yield* readAntigravityThreadTelemetry({
        stateDir,
        records: Effect.fail("thread not found"),
      });
      expect(missingThread.available).toBe(false);
    }),
  );
});
