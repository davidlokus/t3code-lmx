import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { OmpSettings } from "../settings.ts";
import {
  OMP_DIALECT,
  ompConfiguredServiceTier,
  ompInventoryLaunchArgs,
  resolveOmpSettingsLaunchArgs,
} from "./dialect.ts";
import { ompModelCapabilities } from "./modelCapabilities.ts";

const { buildLaunch: buildOmpRpcLaunch, resolveLaunchArgs: resolveOmpLaunchArgs } = OMP_DIALECT;
const decodeSettings = Schema.decodeUnknownSync(OmpSettings);

const launch = (input: Partial<Parameters<typeof buildOmpRpcLaunch>[0]> = {}) =>
  buildOmpRpcLaunch({
    launchArgs: [],
    environment: { HOME: "/home/user" },
    mcpSession: undefined,
    extensionPath: undefined,
    ...input,
  });

describe("omp launch arguments", () => {
  it("accepts ordinary flags, with or without = for flags that take a value", () => {
    expect(resolveOmpLaunchArgs("--model=opus --thinking high --no-lsp")).toEqual({
      ok: true,
      args: ["--model", "opus", "--thinking", "high", "--no-lsp"],
    });
    expect(resolveOmpLaunchArgs("")).toEqual({ ok: true, args: [] });
  });

  it.each([
    ["--mode text", "--mode"],
    ["--resume abc", "--resume"],
    ["-c", "-c"],
    ["--yolo", "--yolo"],
    ["--auto-approve", "--auto-approve"],
    ["--approval-mode=yolo", "--approval-mode"],
    ["--no-session", "--no-session"],
    // T3 starts the fork of a session itself, so a second --fork would race its own.
    ["--fork /other.jsonl", "--fork"],
    ["--fork=/other.jsonl", "--fork"],
    ["--session=/other.jsonl", "--session"],
    ["--from-claude", "--from-claude"],
    ["--from-codex", "--from-codex"],
    ["--cwd /other", "--cwd"],
    ["--goal 'start work'", "--goal"],
    ["--plan-yolo", "--plan-yolo"],
    ["--plan-yolo-into opus", "--plan-yolo-into"],
    ["--restore=other", "--restore"],
    ["--alias shortcut", "--alias"],
    ["--no-ui", "--no-ui"],
  ])("keeps T3's own flag %s out of the settings", (launchArgs, flag) => {
    expect(resolveOmpLaunchArgs(launchArgs)).toEqual({
      ok: false,
      message: `omp launch argument '${flag}' is controlled by T3 Code and cannot be overridden.`,
    });
  });

  it.each([
    ["-r=/tmp/x", "-r"],
    ["-c=foo", "-c"],
    ["-cr", "-c"],
    ["-rabc", "-r"],
    ["-xp", "-p"],
    ["--no-lsp -ve", "-v"],
    ["-er", "-r"],
    ["--print=1", "--print"],
  ])("sees T3's own flag through the short forms of %s", (launchArgs, flag) => {
    expect(resolveOmpLaunchArgs(launchArgs)).toEqual({
      ok: false,
      message: `omp launch argument '${flag}' is controlled by T3 Code and cannot be overridden.`,
    });
  });

  it("accepts native -e values but rejects attached short arguments OMP does not parse", () => {
    expect(resolveOmpLaunchArgs("-e /ext/a.ts -e=/ext/b.ts")).toEqual({
      ok: true,
      args: ["-e", "/ext/a.ts", "-e", "/ext/b.ts"],
    });
    expect(resolveOmpLaunchArgs("-e/ext/x.ts").ok).toBe(false);
    expect(resolveOmpLaunchArgs("--plan opus --profile team")).toEqual({
      ok: true,
      args: ["--plan=opus", "--profile", "team"],
    });
  });

  it("rejects a stray prompt, which omp would otherwise send as the first message", () => {
    expect(resolveOmpLaunchArgs("--no-lsp list the files")).toEqual({
      ok: false,
      message: "omp launch arguments cannot include positional prompt 'list'.",
    });
    expect(resolveOmpLaunchArgs("--model")).toEqual({
      ok: false,
      message: "omp launch argument '--model' requires a non-flag value.",
    });
    for (const args of ["--plan --yolo", "--model=--resume", "--model --", "--=end", "-"]) {
      expect(resolveOmpLaunchArgs(args).ok).toBe(false);
    }
  });

  it.effect("passes only the profile and cwd-independent config overlays to static discovery", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const resolved = resolveOmpLaunchArgs(
        "--profile team --config /config/extra.yml --config relative.yml --model=opus --hook /hook.ts",
      );
      if (!resolved.ok) throw new Error(resolved.message);
      expect(ompInventoryLaunchArgs(resolved.args, path.isAbsolute)).toEqual([
        "--profile",
        "team",
        "--config",
        "/config/extra.yml",
      ]);
    }).pipe(Effect.provide(Path.layer)),
  );

  it.effect("keeps legacy settings and launch flags valid without adding role flags", () =>
    Effect.gen(function* () {
      const legacy = {
        enabled: true,
        binaryPath: "/tools/omp",
        launchArgs: "--profile shared --smol demo/lite",
        customModels: [],
      };
      const settings = decodeSettings(legacy);
      expect(settings).toEqual({
        ...legacy,
        profile: "",
        agentDir: "",
        serviceTier: "",
        smolModel: "",
        slowModel: "",
        planModel: "",
        advisor: false,
        warnCostUsd: "",
        maxCostUsd: "",
        maxTime: "",
      });
      const resolved = yield* resolveOmpSettingsLaunchArgs(settings, {});
      expect(resolved).toMatchObject({
        ok: true,
        args: ["--profile", "shared", "--smol", "demo/lite"],
      });
    }).pipe(Effect.provide(Path.layer)),
  );

  it.effect("forwards session settings using omp's native CLI forms", () =>
    Effect.gen(function* () {
      const settings = decodeSettings({
        launchArgs: "--no-lsp",
        profile: "shared",
        serviceTier: "priority",
        smolModel: "openai/gpt-5-mini",
        slowModel: "anthropic/claude-opus-4-6",
        planModel: "anthropic/claude-sonnet-4-6",
        advisor: true,
        warnCostUsd: " 2.50 ",
        maxCostUsd: "10",
        maxTime: "30m",
      });
      const resolved = yield* resolveOmpSettingsLaunchArgs(settings, {});
      expect(resolved).toMatchObject({
        ok: true,
        args: [
          "--no-lsp",
          "--profile",
          "shared",
          "--service-tier",
          "priority",
          "--smol",
          "openai/gpt-5-mini",
          "--slow",
          "anthropic/claude-opus-4-6",
          "--plan=anthropic/claude-sonnet-4-6",
          "--advisor",
          "--warn-cost",
          "2.50",
          "--max-cost",
          "10",
          "--max-time",
          "30m",
        ],
      });
    }).pipe(Effect.provide(Path.layer)),
  );

  it.effect.each([
    { key: "profile", value: "shared", args: "--profile=other" },
    { key: "serviceTier", value: "priority", args: "--service-tier flex" },
    { key: "smolModel", value: "demo/lite", args: "--smol=demo/other" },
    { key: "slowModel", value: "demo/slow", args: "--slow demo/other" },
    { key: "planModel", value: "demo/plan", args: "--plan demo/other" },
    { key: "advisor", value: true, args: "--advisor" },
    { key: "warnCostUsd", value: "1", args: "--warn-cost=2" },
    { key: "maxCostUsd", value: "10", args: "--max-cost 20" },
    { key: "maxTime", value: "30m", args: "--max-time=45m" },
  ])("rejects setting $key alongside its manual launch flag", ({ key, value, args }) =>
    Effect.gen(function* () {
      const resolved = yield* resolveOmpSettingsLaunchArgs(
        decodeSettings({ [key]: value, launchArgs: args }),
        {},
      );
      expect(resolved).toMatchObject({
        ok: false,
        message: expect.stringContaining(`'${key}' conflicts`),
      });
    }).pipe(Effect.provide(Path.layer)),
  );

  it.effect.each([
    { key: "warnCostUsd", flag: "--warn-cost", value: "0" },
    { key: "warnCostUsd", flag: "--warn-cost", value: "+1" },
    { key: "warnCostUsd", flag: "--warn-cost", value: "0x10" },
    { key: "maxCostUsd", flag: "--max-cost", value: "-1" },
    { key: "maxCostUsd", flag: "--max-cost", value: "NaN" },
    { key: "maxCostUsd", flag: "--max-cost", value: "Infinity" },
    { key: "maxCostUsd", flag: "--max-cost", value: "unlimited" },
    { key: "maxTime", flag: "--max-time", value: "0" },
    { key: "maxTime", flag: "--max-time", value: "0s" },
    { key: "maxTime", flag: "--max-time", value: "-5m" },
    { key: "maxTime", flag: "--max-time", value: "1d" },
    { key: "maxTime", flag: "--max-time", value: `${"9".repeat(307)}h` },
  ])("rejects $key=$value at launch, not at settings decode", ({ key, flag, value }) =>
    Effect.gen(function* () {
      const resolved = yield* resolveOmpSettingsLaunchArgs(decodeSettings({ [key]: value }), {});
      expect(resolved).toMatchObject({ ok: false, message: expect.stringContaining(flag) });
      for (const args of [`${flag}=${value}`, `${flag} ${value}`]) {
        expect(resolveOmpLaunchArgs(args)).toMatchObject({
          ok: false,
          message: expect.stringContaining(flag),
        });
      }
    }).pipe(Effect.provide(Path.layer)),
  );

  it("accepts manual budgets and both duration forms", () => {
    expect(resolveOmpLaunchArgs("--warn-cost=.5 --max-cost 3.25 --max-time=1.5h")).toEqual({
      ok: true,
      args: ["--warn-cost", ".5", "--max-cost", "3.25", "--max-time", "1.5h"],
    });
    expect(resolveOmpLaunchArgs("--max-time .5")).toEqual({
      ok: true,
      args: ["--max-time", ".5"],
    });
  });
});

describe("omp launch command line", () => {
  it("binds the session by file and maps each runtime mode to omp's own approval mode", () => {
    expect(launch({ sessionPath: "/s/a.jsonl", runtimeMode: "approval-required" }).args).toEqual([
      "--mode",
      "rpc",
      "--resume",
      "/s/a.jsonl",
      "--approval-mode",
      "always-ask",
    ]);
    const modeOf = (runtimeMode: "auto" | "auto-accept-edits" | "full-access") =>
      launch({ runtimeMode }).args.at(-1);
    expect(modeOf("auto")).toBe("always-ask");
    expect(modeOf("auto-accept-edits")).toBe("write");
    expect(modeOf("full-access")).toBe("yolo");
  });

  it("puts T3's approval mode after the user's arguments", () => {
    const args = launch({ launchArgs: ["--thinking", "high"], runtimeMode: "full-access" }).args;
    expect(args.indexOf("--thinking")).toBeLessThan(args.indexOf("--approval-mode"));
  });

  it("starts probes without a session, extensions, tools or an approval mode", () => {
    expect(launch({ ephemeral: true, disableExtensions: true, disableTools: true }).args).toEqual([
      "--mode",
      "rpc",
      "--no-session",
      "--no-extensions",
      "--no-tools",
      "--no-title",
      "--no-lsp",
      "--no-skills",
      "--no-rules",
      "--no-context-files",
    ]);
  });

  it("strips session budgets, advisor, roots, hooks, and tool overrides from short-lived runs", () => {
    const launchArgs = resolveOmpLaunchArgs(
      "--profile team --extension=/e.ts -e /x.ts --trusted-extension /t.ts --hook /h.ts --plugin-dir /plugins --tools bash --add-dir /root --advisor --warn-cost 1 --max-cost=2 --max-time=10s --thinking high",
    );
    if (!launchArgs.ok) throw new Error(launchArgs.message);
    expect(
      launch({
        shortLived: true,
        disableExtensions: true,
        disableTools: true,
        extraRoots: ["/more"],
        launchArgs: launchArgs.args,
      }).args,
    ).toEqual([
      "--mode",
      "rpc",
      "--profile",
      "team",
      "--thinking",
      "high",
      "--no-extensions",
      "--no-tools",
    ]);
  });

  it("appends T3's orchestration guidance only when the thread has MCP tools", () => {
    const withoutMcp = launch().args;
    expect(withoutMcp).not.toContain("--append-system-prompt");
    const mcpSession: McpProviderSessionConfig = {
      endpoint: "http://127.0.0.1:1/mcp",
      authorizationHeader: "Bearer x",
      environmentId: EnvironmentId.make("environment"),
      threadId: ThreadId.make("thread"),
      providerSessionId: "provider-session",
      providerInstanceId: ProviderInstanceId.make("omp"),
      browserToolsAvailable: false,
    };
    const args = launch({ mcpSession }).args;
    expect(args.at(-2)).toBe("--append-system-prompt");
    expect(args.at(-1)).toContain("T3 Code orchestration");
  });

  it("passes the instance environment through untouched", () => {
    expect(launch().env).toEqual({ HOME: "/home/user" });
  });
});

describe("omp thinking catalog", () => {
  it("reads both native RPC and static CLI catalogs without inventing an active default", () => {
    const efforts = ["max", "low", "unknown", "low", "xhigh"];
    const rpc = ompModelCapabilities({ reasoning: true, thinking: { efforts } }, "xhigh");
    const cli = ompModelCapabilities({ reasoning: true, thinking: efforts }, undefined);
    expect(rpc.optionDescriptors?.[0]).toMatchObject({
      options: [
        { id: "off" },
        { id: "auto", label: "Auto" },
        { id: "low" },
        { id: "xhigh", isDefault: true },
        { id: "max" },
      ],
    });
    const cliDescriptor = cli.optionDescriptors?.[0];
    if (cliDescriptor?.type !== "select") throw new Error("Expected thinking choices");
    expect(cliDescriptor.options).toMatchObject([
      { id: "off" },
      { id: "auto", label: "Auto" },
      { id: "low" },
      { id: "xhigh" },
      { id: "max" },
    ]);
    expect(cliDescriptor.options.some((choice) => choice.isDefault === true)).toBe(false);
    expect(
      ompModelCapabilities({ reasoning: true, thinking: null }, undefined).optionDescriptors,
    ).toEqual([]);
  });

  it("exposes Standard, Fast, and Ultrafast service tiers for openai and openai-codex models only", () => {
    const codex = ompModelCapabilities(
      { provider: "openai-codex", reasoning: true, thinking: ["low", "high"] },
      undefined,
    );
    expect(codex.optionDescriptors).toEqual([
      {
        id: "thinking",
        label: "Thinking",
        type: "select",
        options: [
          { id: "off", label: "Off" },
          { id: "auto", label: "Auto" },
          { id: "low", label: "Low" },
          { id: "high", label: "High" },
        ],
      },
      {
        id: "serviceTier",
        label: "Service Tier",
        type: "select",
        options: [
          { id: "default", label: "Standard", isDefault: true },
          { id: "priority", label: "Fast" },
          { id: "ultrafast", label: "Ultrafast" },
        ],
        currentValue: "default",
      },
    ]);

    const nonReasoningOpenAi = ompModelCapabilities(
      { provider: "openai", reasoning: false },
      undefined,
      "priority",
    );
    expect(nonReasoningOpenAi.optionDescriptors).toEqual([
      {
        id: "serviceTier",
        label: "Service Tier",
        type: "select",
        options: [
          { id: "default", label: "Standard" },
          { id: "priority", label: "Fast", isDefault: true },
          { id: "ultrafast", label: "Ultrafast" },
        ],
        currentValue: "priority",
      },
    ]);

    const narrow = ompModelCapabilities(
      { provider: "openai-codex", reasoning: false, serviceTiers: ["priority"] },
      undefined,
      "ultrafast",
    );
    expect(narrow.optionDescriptors).toEqual([
      {
        id: "serviceTier",
        label: "Service Tier",
        type: "select",
        options: [
          { id: "default", label: "Standard", isDefault: true },
          { id: "priority", label: "Fast" },
        ],
        currentValue: "default",
      },
    ]);

    expect(
      ompModelCapabilities(
        { provider: "openai-codex", reasoning: false, serviceTiers: [] },
        undefined,
      ).optionDescriptors,
    ).toEqual([]);

    expect(
      ompModelCapabilities({ provider: "openai", reasoning: false }, undefined, "flex")
        .optionDescriptors?.[0],
    ).toMatchObject({ id: "serviceTier", currentValue: "default" });

    for (const provider of ["anthropic", "google", "magpie", "openrouter"]) {
      expect(
        ompModelCapabilities({ provider, reasoning: false }, undefined, "priority")
          .optionDescriptors,
      ).toEqual([]);
    }
  });

  it("extracts configured service tier from normalized omp launch arguments", () => {
    expect(ompConfiguredServiceTier(["--no-lsp", "--service-tier", "priority"])).toBe("priority");
    expect(ompConfiguredServiceTier(["--service-tier=ultrafast"])).toBe("ultrafast");
    expect(ompConfiguredServiceTier(["--service-tier", "priority", "--service-tier", "flex"])).toBe(
      "flex",
    );
    expect(ompConfiguredServiceTier(["--no-lsp"])).toBeUndefined();
  });
});
