import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  antigravityUsageEnvironment,
  parseAntigravityUsageOutput,
  probeAntigravityUsageLimits,
} from "./antigravityUsageLimits.ts";

const CHECKED_AT = "2026-12-03T17:21:00.000Z";
const windowsHost = HostProcess.Platform.defaultValue() === "win32";

// Captured from `agy usage --json` (agy 1.5.23); the top-level text fields are trimmed.
const REAL_OUTPUT = {
  conversation_id: "",
  status: "SUCCESS",
  response:
    "Gemini Models\tWeekly Limit Remaining\t92%\t2026-12-08T12:53:31Z\nGemini Models\tFive Hour Limit Remaining\t95%\t2026-12-03T20:51:23Z\n",
  duration_seconds: 0,
  num_turns: 0,
  command: {
    name: "usage",
    data: {
      description: "Within each group, models share a weekly limit and a 5-hour limit.",
      groups: [
        {
          name: "Gemini Models",
          description:
            "Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen, Orchestrator (Neon), Orchestrator (Carbon), Orchestrator (Argon)",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              description:
                "You have used some of your weekly limit, it will fully refresh in 4 days, 19 hours.",
              window: "weekly",
              remaining_fraction: 0.9182029962539673,
              reset_time: "2026-12-08T12:53:31Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              description:
                "You have used some of your 5-hour limit, it will fully refresh in 3 hours, 29 minutes.",
              window: "5h",
              remaining_fraction: 0.9613075256347656,
              reset_time: "2026-12-03T20:51:23Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          description: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
          ],
        },
      ],
    },
  },
};

function output(groups: ReadonlyArray<unknown>, status = "SUCCESS") {
  return JSON.stringify({ status, command: { name: "usage", data: { groups } } });
}

describe("parseAntigravityUsageOutput", () => {
  it("maps each bucket to a window keyed by its agy id", () => {
    const limits = parseAntigravityUsageOutput(JSON.stringify(REAL_OUTPUT), CHECKED_AT);
    expect(limits?.checkedAt).toBe(CHECKED_AT);
    expect(limits?.unavailable).toBeUndefined();
    // Sessions sort before weekly windows, then by id.
    expect(limits?.windows.map((window) => window.id)).toEqual([
      "3p-5h",
      "gemini-5h",
      "3p-weekly",
      "gemini-weekly",
    ]);
    const byId = new Map(limits?.windows.map((window) => [window.id, window]));
    expect(byId.get("gemini-5h")).toEqual({
      id: "gemini-5h",
      kind: "session",
      label: "Gemini 5h",
      category: "plan",
      usedPercent: expect.closeTo(3.86924, 4),
      windowDurationMins: 300,
      scopeLabel: "Gemini Models",
      resetsAt: "2026-12-03T20:51:23.000Z",
    });
    expect(byId.get("gemini-weekly")).toMatchObject({
      kind: "weekly",
      label: "Gemini weekly",
      usedPercent: expect.closeTo(8.1797, 3),
      windowDurationMins: 10080,
      resetsAt: "2026-12-08T12:53:31.000Z",
    });
    expect(byId.get("3p-5h")).toEqual({
      id: "3p-5h",
      kind: "session",
      label: "Claude/GPT 5h",
      category: "plan",
      usedPercent: 0,
      windowDurationMins: 300,
      scopeLabel: "Claude and GPT models",
    });
    expect(byId.get("3p-weekly")).toMatchObject({ label: "Claude/GPT weekly", usedPercent: 0 });
    expect(byId.get("3p-weekly")?.resetsAt).toBeUndefined();
  });

  it("omits the epoch reset of an idle bucket even when it has used some quota", () => {
    const limits = parseAntigravityUsageOutput(
      output([
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-5h",
              window: "5h",
              remaining_fraction: 0.5,
              reset_time: "1970-01-01T00:00:00Z",
            },
            {
              id: "gemini-weekly",
              window: "weekly",
              remaining_fraction: 1,
              reset_time: "2026-12-08T12:53:31Z",
            },
          ],
        },
      ]),
      CHECKED_AT,
    );
    expect(limits?.windows.map((window) => [window.id, window.resetsAt])).toEqual([
      ["gemini-5h", undefined],
      // Full and undescribed means the cycle has not started.
      ["gemini-weekly", undefined],
    ]);
  });

  it("clamps fractions and skips invalid, disabled, and duplicate buckets", () => {
    const limits = parseAntigravityUsageOutput(
      output([
        {
          name: "Gemini Models",
          buckets: [
            { id: "gemini-5h", window: "5h", remaining_fraction: -0.2 },
            { id: "gemini-5h", window: "5h", remaining_fraction: 0.9 },
            { id: "gemini-weekly", window: "weekly", remaining_fraction: 1.4 },
            { id: "", window: "5h", remaining_fraction: 0.5 },
            { id: "no-fraction", window: "5h" },
            { id: "text-fraction", window: "5h", remaining_fraction: "0.5" },
            { id: "off-5h", window: "5h", remaining_fraction: 0.5, disabled: true },
            null,
          ],
        },
        { buckets: [{ id: "nameless-5h", window: "5h", remaining_fraction: 0.5 }] },
        {
          name: "Argon Models",
          buckets: [{ id: "argon-daily", window: "daily", remaining_fraction: 0.25 }],
        },
      ]),
      CHECKED_AT,
    );
    expect(
      limits?.windows.map((window) => [window.id, window.kind, window.label, window.usedPercent]),
    ).toEqual([
      ["gemini-5h", "session", "Gemini 5h", 100],
      ["gemini-weekly", "weekly", "Gemini weekly", 0],
      ["argon-daily", "other", "Argon daily", 75],
    ]);
    expect(limits?.windows[2]?.windowDurationMins).toBeUndefined();
  });

  it("reads malformed, failed, and empty reports as no reading", () => {
    expect(parseAntigravityUsageOutput("", CHECKED_AT)).toBeUndefined();
    expect(parseAntigravityUsageOutput("Error: Please sign in", CHECKED_AT)).toBeUndefined();
    expect(parseAntigravityUsageOutput("[]", CHECKED_AT)).toBeUndefined();
    expect(
      parseAntigravityUsageOutput(
        output(
          [{ name: "Gemini", buckets: [{ id: "gemini-5h", remaining_fraction: 0.5 }] }],
          "ERROR",
        ),
        CHECKED_AT,
      ),
    ).toBeUndefined();
    expect(parseAntigravityUsageOutput(output([]), CHECKED_AT)).toBeUndefined();
    expect(
      parseAntigravityUsageOutput(JSON.stringify({ status: "SUCCESS" }), CHECKED_AT),
    ).toBeUndefined();
  });
});

describe("antigravityUsageEnvironment", () => {
  it("uses the instance profile and drops credentials from variables", () => {
    const environment = antigravityUsageEnvironment({
      baseEnv: {
        PATH: "/instance/bin",
        HOME: "/home/user",
        GEMINI_API_KEY: "secret",
        google_api_key: "secret",
        GOOGLE_APPLICATION_CREDENTIALS: "/secret.json",
        GEMINI_HOME: "/elsewhere",
      },
      geminiHome: "/profile",
      authMethod: "oauth-personal",
    });
    expect(environment).toEqual({
      PATH: "/instance/bin",
      HOME: "/home/user",
      MISE_OFFLINE: "1",
      SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
      GEMINI_HOME: "/profile",
      AGY_ACP_FORCE_FILE_STORAGE: "1",
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    });
    expect(
      antigravityUsageEnvironment({
        baseEnv: { SSH_CONNECTION: "10.0.0.1 1 10.0.0.2 22" },
        geminiHome: "/profile",
        authMethod: "oauth-business",
      }).SSH_CONNECTION,
    ).toBe("10.0.0.1 1 10.0.0.2 22");
  });
});

it.layer(NodeServices.layer)("probeAntigravityUsageLimits", (it) => {
  const makeAgy = Effect.fn("makeFakeAgy")(function* (script: ReadonlyArray<string>) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-usage-" });
    const command = path.join(root, "agy");
    yield* fs.writeFileString(command, ["#!/bin/sh", ...script, ""].join("\n"));
    yield* fs.chmod(command, 0o755);
    return { command, argsFile: path.join(root, "args") };
  });

  it.effect.skipIf(windowsHost)("runs `agy usage --json` and parses its report", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const agy = yield* makeAgy([
        `printf '%s\\n' "$*" > "$ARGS_FILE"`,
        `printf '%s' '${JSON.stringify(REAL_OUTPUT)}'`,
      ]);
      const limits = yield* probeAntigravityUsageLimits({
        command: agy.command,
        env: { ARGS_FILE: agy.argsFile },
        checkedAt: CHECKED_AT,
      });
      expect((yield* fs.readFileString(agy.argsFile)).trim()).toBe("usage --json");
      expect(limits?.windows).toHaveLength(4);
    }),
  );

  it.effect.skipIf(windowsHost)("reads a signed-out account as no reading", () =>
    Effect.gen(function* () {
      const agy = yield* makeAgy([
        "echo 'Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.' >&2",
        "exit 1",
      ]);
      expect(
        yield* probeAntigravityUsageLimits({
          command: agy.command,
          env: {},
          checkedAt: CHECKED_AT,
        }),
      ).toBeUndefined();
    }),
  );

  it.effect.skipIf(windowsHost)("reports other failures without their output", () =>
    Effect.gen(function* () {
      const failed = {
        checkedAt: CHECKED_AT,
        windows: [],
        unavailable: { reason: "probeFailed" },
      };
      const crashed = yield* makeAgy(["echo 'token=ya29.secret' >&2", "exit 2"]);
      expect(
        yield* probeAntigravityUsageLimits({
          command: crashed.command,
          env: {},
          checkedAt: CHECKED_AT,
        }),
      ).toEqual(failed);
      const garbled = yield* makeAgy(["echo '{not json'"]);
      expect(
        yield* probeAntigravityUsageLimits({
          command: garbled.command,
          env: {},
          checkedAt: CHECKED_AT,
        }),
      ).toEqual(failed);
      const missing = yield* probeAntigravityUsageLimits({
        command: "/definitely/missing/agy",
        env: {},
        checkedAt: CHECKED_AT,
      });
      expect(missing).toEqual(failed);
    }),
  );

  it.effect.skipIf(windowsHost)(
    "closes stdin so stdio-based wrappers receive immediate EOF instead of hanging",
    () =>
      Effect.gen(function* () {
        const agy = yield* makeAgy([
          "cat >/dev/null",
          `printf '%s' '${JSON.stringify(REAL_OUTPUT)}'`,
        ]);
        const limits = yield* probeAntigravityUsageLimits({
          command: agy.command,
          env: {},
          checkedAt: CHECKED_AT,
        });
        expect(limits?.windows).toHaveLength(4);
      }),
  );
});
