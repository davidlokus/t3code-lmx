import * as Function from "effect/Function";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type {
  ProviderReplayEntry,
  ProviderReplayTranscript,
} from "@t3tools/contracts/orchestrationV2";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  makeRpcReplayHarness,
  makePiRecordingSpawner,
  OMP_RPC_REPLAY_PROTOCOL,
  PI_REPLAY_ANY,
  PI_RPC_REPLAY_PROTOCOL,
} from "../src/orchestration-v2/Adapters/PiAdapter.testkit.ts";
import * as PiAdapterTestkit from "../src/orchestration-v2/Adapters/PiAdapter.testkit.ts";
import { PiAdapterDriver } from "@t3tools/provider-pi/server";
import { PiDriver } from "@t3tools/provider-pi/server/driver";
import { OmpAdapterV2Driver, OmpDriver } from "@t3tools/provider-omp/server"; // fork:
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { provideDeterministicTestRuntime } from "../testkit/DeterministicRuntime.ts";
import { ORCHESTRATOR_REPLAY_FIXTURES } from "../testkit/fixtures/index.ts";
import { materializeFixtureInput } from "../testkit/fixtures/shared.ts";
import {
  enabledInstanceSettings,
  runOrchestratorV2ProviderReplayScenario,
} from "../testkit/ProviderReplayHarness.ts";
import {
  checkpointWorkspace,
  makeCheckpointWorkspace,
} from "@t3tools/provider-testing/replayWorkspace";

// Exclude user context; --approve lets the throwaway workspace's `.pi/settings.json` load.
const HERMETIC_LAUNCH_ARGS =
  "--no-extensions --no-skills --no-prompt-templates --no-context-files --approve";
// fork: OMP fixtures use an explicitly isolated profile and a loopback model.
const OMP_RECORDING_ARGS =
  "--offline --no-title --no-extensions --no-skills --no-context-files --no-rules --no-lsp";
// Pi excludes ~20k recent tokens from compaction; lower the budget for this short fixture.
const WORKSPACE_PI_SETTINGS = { compaction: { keepRecentTokens: 50 } };
const CLOCK_TICK = Duration.millis(20);

function readArgValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

const driverArg = readArgValue("--driver") ?? "pi";
if (driverArg !== "pi" && driverArg !== "omp") throw new Error("Use --driver pi or --driver omp.");
const isOmp = driverArg === "omp";
const driverSpec = isOmp ? OmpDriver : PiDriver;
const adapterDriver = isOmp ? OmpAdapterV2Driver : PiAdapterDriver;
const driver = driverSpec.driverKind;
const protocol = isOmp ? OMP_RPC_REPLAY_PROTOCOL : PI_RPC_REPLAY_PROTOCOL;
const replayHarness = makeRpcReplayHarness(driverSpec, adapterDriver, protocol, driverArg);
const ompHome = process.env.T3_OMP_REPLAY_HOME;
const ompAgentDir = process.env.T3_OMP_REPLAY_AGENT_DIR;
if (isOmp && (!ompHome || !ompAgentDir || ompHome === process.env.HOME)) {
  throw new Error("Set T3_OMP_REPLAY_HOME and T3_OMP_REPLAY_AGENT_DIR to an isolated OMP profile.");
}

const scenario = readArgValue("--scenario");
const fixture = ORCHESTRATOR_REPLAY_FIXTURES.find((entry) => entry.name === scenario);
const variant = fixture?.providers.find((provider) => provider.driver === driver);
if (fixture === undefined || variant === undefined) {
  const names = ORCHESTRATOR_REPLAY_FIXTURES.filter((entry) =>
    entry.providers.some((provider) => provider.driver === driver),
  ).map((entry) => entry.name);
  throw new Error(`Use --scenario with a ${driverArg} replay fixture: ${names.join(", ")}`);
}

const binary = isOmp ? (process.env.T3_OMP_BIN ?? "omp") : (process.env.T3_PI_BIN ?? "pi");
const [modelProvider, ...modelId] = variant.modelSelection.model.split("/");
const launchArgs = isOmp
  ? `--model ${variant.modelSelection.model} ${OMP_RECORDING_ARGS}`
  : `--provider ${modelProvider} --model ${modelId.join("/")} ${HERMETIC_LAUNCH_ARGS}`;
const home = (isOmp ? ompHome : process.env.HOME) ?? "";

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu;
const ISO_TIMESTAMP_PATTERN = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/gu;
const NORMALIZED_EPOCH_MS = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"));

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Normalize both directions consistently so echoed paths, UUIDs and times still match on replay.
function normalizeEntries(input: {
  readonly entries: ReadonlyArray<ProviderReplayEntry>;
  readonly workspace: string;
  readonly sessionDir: string;
  readonly modelSlug: string;
}): ReadonlyArray<ProviderReplayEntry> {
  const sessionFiles = new Map<string, string>();
  const uuids = new Map<string, string>();
  let timeAnchorMs: number | undefined;
  const shiftTime = (ms: number): number => {
    timeAnchorMs ??= ms;
    return NORMALIZED_EPOCH_MS + (ms - timeAnchorMs);
  };
  const sessionFilePattern = new RegExp(
    `${escapeRegExp(input.sessionDir)}/[^\\s"']+?\\.jsonl`,
    "gu",
  );
  const normalizeString = (value: string): string =>
    value
      .replace(sessionFilePattern, (file) => {
        const existing = sessionFiles.get(file);
        if (existing !== undefined) return existing;
        const next = `/pi-sessions/session-${sessionFiles.size + 1}.jsonl`;
        sessionFiles.set(file, next);
        return next;
      })
      .replaceAll(input.sessionDir, "/pi-sessions")
      .replaceAll(input.workspace, "<workspace>")
      .replaceAll(home.length > 1 ? home : "\0", "~")
      .replace(/http:\/\/127\.0\.0\.1:\d+/gu, isOmp ? "http://127.0.0.1:1" : "$&")
      .replace(ISO_TIMESTAMP_PATTERN, (iso) =>
        Function.pipe(
          DateTime.makeUnsafe(iso),
          DateTime.toEpochMillis,
          shiftTime,
          DateTime.makeUnsafe,
          DateTime.formatIso,
        ),
      )
      .replace(UUID_PATTERN, (uuid) => {
        const existing = uuids.get(uuid.toLowerCase());
        if (existing !== undefined) return existing;
        const next = `00000000-0000-4000-8000-${String(uuids.size + 1).padStart(12, "0")}`;
        uuids.set(uuid.toLowerCase(), next);
        return next;
      });
  const normalizeValue = (value: unknown): unknown => {
    if (typeof value === "string") return normalizeString(value);
    if (Array.isArray(value)) return value.map(normalizeValue);
    if (!isRecord(value)) return value;
    // Pi's unread system messages contain machine-specific context; retain only their shape.
    if (value.role === "system" && isRecord(value.sections)) {
      return {
        ...value,
        sections: Object.fromEntries(
          Object.keys(value.sections).map((key) => [key, "<system-prompt-section>"]),
        ),
      };
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        key === "thinkingSignature" || key === "textSignature"
          ? "<signature>"
          : key === "timestamp" && typeof entry === "number"
            ? shiftTime(entry)
            : normalizeValue(entry),
      ]),
    );
  };
  const normalizeFrame = (frame: unknown): unknown => {
    if (!isRecord(frame)) return normalizeValue(frame);
    const args = frame.args;
    if (frame.type === "process_start" && Array.isArray(args)) {
      return normalizeValue({
        ...frame,
        args: args.map((arg, index) => (args[index - 1] === "--extension" ? PI_REPLAY_ANY : arg)),
      });
    }
    const data = frame.data;
    if (isOmp && frame.command === "get_state" && isRecord(data)) {
      // These diagnostic dumps include local prompts and tool schemas that the adapter never reads.
      const { dumpTools: _tools, systemPrompt: _prompt, ...state } = data;
      return normalizeValue({ ...frame, data: state });
    }
    if (isOmp && frame.type === "available_commands_update" && Array.isArray(frame.commands)) {
      return normalizeValue({
        ...frame,
        commands: frame.commands.filter(
          (command) => !isRecord(command) || command.source !== "builtin",
        ),
      });
    }
    if (frame.command === "get_available_models" && isRecord(data) && Array.isArray(data.models)) {
      return normalizeValue({
        ...frame,
        data: {
          ...data,
          models: data.models.filter(
            (model) => isRecord(model) && `${model.provider}/${model.id}` === input.modelSlug,
          ),
        },
      });
    }
    return normalizeValue(frame);
  };
  return input.entries.map((entry) =>
    entry.type === "runtime_exit" ? entry : { ...entry, frame: normalizeFrame(entry.frame) },
  );
}

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

function encodeTranscriptNdjson(transcript: ProviderReplayTranscript): string {
  const { entries, ...metadata } = transcript;
  return [
    encodeJson({ type: "transcript_start", ...metadata }),
    ...entries.map((entry) => encodeJson(entry)),
    "",
  ].join("\n");
}

// Follow wall time for live Pi timers while retaining replay's TestClock steps.
const followWallClock = Effect.gen(function* () {
  while (true) {
    yield* TestClock.withLive(Effect.sleep(CLOCK_TICK));
    yield* TestClock.adjust(CLOCK_TICK);
  }
});

const readVersion = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return (yield* spawner.string(ChildProcess.make(binary, ["--version"]))).trim();
});

const record = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const version = yield* readVersion;
  const outputPath = readArgValue("--out") ?? (yield* path.fromFileUrl(variant.transcriptFile));
  const fixtureInput = fixture.buildInput();
  const workspace = yield* Effect.promise(() =>
    makeCheckpointWorkspace(`${driverArg}-rpc-record-${fixture.name}`, fixtureInput.workspaceFiles),
  );
  if (!isOmp) {
    yield* fs.makeDirectory(path.join(workspace, ".pi"));
    yield* fs.writeFileString(
      path.join(workspace, ".pi", "settings.json"),
      encodeJson(WORKSPACE_PI_SETTINGS),
    );
  }
  const sessionDir = yield* fs.makeTempDirectory({ prefix: `t3-${driverArg}-record-sessions-` });
  yield* Effect.addFinalizer(() =>
    Effect.all([
      fs.remove(workspace, { recursive: true, force: true }),
      fs.remove(sessionDir, { recursive: true, force: true }),
    ]).pipe(Effect.ignore),
  );

  const entries: Array<ProviderReplayEntry> = [];
  const placeholder: ProviderReplayTranscript = {
    provider: driver,
    protocol,
    version,
    scenario: fixture.name,
    entries: [],
  };
  const layerRecordingSpawner = Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.map(Effect.service(ChildProcessSpawner.ChildProcessSpawner), (live) =>
      makePiRecordingSpawner(live, entries),
    ),
  ).pipe(Layer.provide(NodeServices.layer));

  const materializeInput = materializeFixtureInput({
    scenario: fixture.name,
    fixtureInput,
    driver: variant.driver,
    modelSelection: variant.modelSelection,
  }).pipe(Effect.provide(IdAllocator.layer));

  yield* Effect.gen(function* () {
    yield* followWallClock.pipe(Effect.forkScoped);
    const materialized = yield* materializeInput;
    yield* runOrchestratorV2ProviderReplayScenario(
      {
        name: `${fixture.name}/${driverArg}:record`,
        transcript: placeholder,
        commands: materialized.commands,
        steps: materialized.steps,
        projectionThreadIds: materialized.projectionThreadIds,
        runtimePolicyOverride: { ...variant.runtimePolicyOverride, cwd: workspace },
      },
      {
        driver,
        decodeTranscript: Effect.succeed,
        makeProviderAdapterRegistryLayer: () =>
          PiAdapterTestkit.layer({
            scenario: fixture.name,
            adapterDriver,
            binaryPath: binary,
            launchArgs,
            environment: [
              ...(ompHome !== undefined && ompAgentDir !== undefined && isOmp
                ? [
                    { name: "HOME", value: ompHome, sensitive: false },
                    { name: "PI_CODING_AGENT_DIR", value: ompAgentDir, sensitive: false },
                    { name: "OMP_PROFILE", value: "", sensitive: false },
                  ]
                : []),
              { name: "PI_CODING_AGENT_SESSION_DIR", value: sessionDir, sensitive: false },
              { name: "PI_SKIP_VERSION_CHECK", value: "1", sensitive: false },
            ],
            spawner: layerRecordingSpawner,
          }),
      },
      { settings: enabledInstanceSettings(variant) },
    );
  }).pipe(Effect.scoped, provideDeterministicTestRuntime);

  const transcript = {
    ...placeholder,
    metadata: {
      generatedBy: `live-${driverArg}-recorder`,
      ...(isOmp ? { ompVersion: version } : { piVersion: version }),
      model: variant.modelSelection.model,
      launchArgs,
    },
    entries: normalizeEntries({
      entries,
      workspace,
      sessionDir,
      modelSlug: variant.modelSelection.model,
    }),
  } satisfies ProviderReplayTranscript;

  // Assert on normalized replay; the live projection has raw paths. Failed assertions preserve the fixture.
  yield* Effect.gen(function* () {
    const replayWorkspace = yield* checkpointWorkspace(fixture.name, fixtureInput.workspaceFiles);
    const materialized = yield* materializeInput;
    const replayResult = yield* runOrchestratorV2ProviderReplayScenario(
      {
        name: `${fixture.name}/${driverArg}:verify`,
        transcript: yield* replayHarness.decodeTranscript(transcript),
        commands: materialized.commands,
        steps: materialized.steps,
        projectionThreadIds: materialized.projectionThreadIds,
        runtimePolicyOverride: { ...variant.runtimePolicyOverride, cwd: replayWorkspace },
      },
      replayHarness,
      { settings: enabledInstanceSettings(variant) },
    );
    variant.assertOutput(replayResult, transcript);
  }).pipe(Effect.scoped, provideDeterministicTestRuntime);

  yield* fs.makeDirectory(path.dirname(outputPath), { recursive: true });
  yield* fs.writeFileString(outputPath, encodeTranscriptNdjson(transcript));
  yield* Console.log(
    `Wrote ${transcript.entries.length} ${driverArg} RPC replay entries to ${outputPath}`,
  );
});

await Effect.runPromise(
  record.pipe(
    Effect.scoped,
    Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layerSecureRandom)),
  ),
);
