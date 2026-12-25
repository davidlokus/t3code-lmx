import { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  detectOpenVikingCall,
  formatShortVikingUri,
  maskPrivacyTokensForMarkdown,
  openVikingArg,
  openVikingReadUris,
  openVikingRememberEntries,
  parseOpenVikingOutput,
  splitPrivacyTokens,
} from "./openvikingPayloads";

const base = {
  id: TurnItemId.make("item"),
  threadId: ThreadId.make("thread"),
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed" as const,
  title: null,
  startedAt: null,
  completedAt: null,
  updatedAt: DateTime.makeUnsafe("2026-12-06T00:00:00Z"),
};

const dynamicTool = (
  toolName: string,
  input: unknown,
  output?: unknown,
  extra: Partial<Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>> = {},
): OrchestrationV2TurnItem => ({
  ...base,
  type: "dynamic_tool",
  toolName,
  input,
  output,
  ...extra,
});

const command = (input: string, extra: { exitCode?: number } = {}): OrchestrationV2TurnItem => ({
  ...base,
  type: "command_execution",
  input,
  ...extra,
});

const READ_URI = "viking://user/u/memories/preferences/u/omp-hud layout grouping.md";
const URI_GUARD = [
  "[OpenViking memory plugin] URI guard: this shell command contains the viking:// URI viking://~/memories/experiences.",
  "viking:// URIs are OpenViking virtual paths, not local files, so cat, ls, grep and other file commands cannot open them.",
  "If you meant to read or search OpenViking content, use openviking_read or openviking_search instead.",
  'Example: openviking_read(uris=["viking://~/memories/experiences"])',
  "If the URI is intentional data (an ov CLI argument, an HTTP payload, a search pattern), ignore this notice.",
].join("\n");

describe("detectOpenVikingCall", () => {
  it("reads OMP-projected ops from structured output", () => {
    const ops = [
      { tool: "openviking_read", mode: "execute", exitCode: 0, args: { uris: [READ_URI] } },
    ];
    const call = detectOpenVikingCall(
      dynamicTool(
        "openviking_read",
        { command: `openviking_read --uris '${READ_URI}'`, ops },
        { content: [{ type: "text", text: "x" }], structuredContent: { openviking: { ops } } },
      ),
    );
    expect(call).toMatchObject({ source: "omp", kind: "read", failed: false, exitCode: 0 });
    expect(openVikingReadUris(call!)).toEqual([READ_URI]);
  });

  it("marks a batch, a help-only call and a failed op", () => {
    const batch = detectOpenVikingCall(
      dynamicTool("openviking_batch", {
        ops: [
          { tool: "openviking_find", mode: "execute", exitCode: 0, args: { query: "hud" } },
          { tool: "openviking_read", mode: "execute", exitCode: 2 },
        ],
      }),
    );
    expect(batch).toMatchObject({ kind: "batch", exitCode: 2, failed: true });
    expect(openVikingArg(batch!, "query")).toBe("hud");
    const help = detectOpenVikingCall(
      dynamicTool("openviking_batch", {
        ops: [
          { tool: "openviking_find", mode: "help", exitCode: 0 },
          { tool: "openviking_read", mode: "help", exitCode: 0 },
        ],
      }),
    );
    expect(help?.kind).toBe("help");
  });

  it("recognizes MCP calls by server source or qualified tool name", () => {
    const codex = detectOpenVikingCall(
      dynamicTool(
        "find",
        { query: "deploy notes", target_uri: "viking://~/memories/experiences", limit: 5 },
        undefined,
        { toolSource: { key: "mcp:openviking-memory", name: "OpenViking", kind: "integration" } },
      ),
    );
    expect(codex).toMatchObject({ source: "mcp", kind: "search" });
    expect(openVikingArg(codex!, "target_uri")).toBe("viking://~/memories/experiences");
    expect(detectOpenVikingCall(dynamicTool("mcp__openviking__rule_search", {}))?.kind).toBe(
      "rule_search",
    );
    expect(
      detectOpenVikingCall(dynamicTool("mcp__openviking-memory__remember", { messages: [] }))?.kind,
    ).toBe("remember");
    expect(detectOpenVikingCall(dynamicTool("openviking_grep", { uri: "viking://x" }))?.kind).toBe(
      "generic",
    );
    expect(detectOpenVikingCall(dynamicTool("find", { query: "x" }))).toBeNull();
    expect(detectOpenVikingCall(dynamicTool("mcp__context7__query_docs", {}))).toBeNull();
  });

  it("parses historical bridge commands and rejects mixed shell", () => {
    const read = detectOpenVikingCall(
      command(`openviking_read --uris '${READ_URI}' 'viking://b.md'`),
    );
    expect(read).toMatchObject({ source: "shell", kind: "read" });
    expect(openVikingReadUris(read!)).toEqual([READ_URI, "viking://b.md"]);

    const find = detectOpenVikingCall(
      command(
        "openviking_find 'hud prefs' --target-uri viking://~/memories/experiences --limit 3 --context-type memory",
      ),
    );
    expect(find?.ops[0]?.args).toEqual({
      query: "hud prefs",
      target_uri: "viking://~/memories/experiences",
      limit: "3",
      context_type: "memory",
    });

    const remember = detectOpenVikingCall(
      command(
        `openviking_remember -j '{"messages":[{"role":"assistant","content":"Ship notes."}]}'`,
        { exitCode: 0 },
      ),
    );
    expect(openVikingRememberEntries(remember!)).toEqual([
      { role: "assistant", content: "Ship notes." },
    ]);

    const rules = detectOpenVikingCall(command("openviking_rule_search 'read-only analysis'"));
    expect(openVikingArg(rules!, "task_context")).toBe("read-only analysis");

    expect(
      detectOpenVikingCall(command("openviking_find --help; openviking_read --help"))?.kind,
    ).toBe("help");
    expect(detectOpenVikingCall(command("openviking_find q", { exitCode: 1 }))?.failed).toBe(true);
    expect(detectOpenVikingCall(command("openviking_find q && git status"))).toBeNull();
    expect(detectOpenVikingCall(command("ls"))).toBeNull();
    expect(detectOpenVikingCall(null)).toBeNull();
  });
});

describe("parseOpenVikingOutput", () => {
  it("splits read documents and moves the URI guard into a notice", () => {
    const output = parseOpenVikingOutput(
      `=== ${READ_URI} ===\n- Keep semantic grouping.\n\n=== viking://user/u/memories/events/2026/12/06/.overview.md ===\n# 06\n\n${URI_GUARD}`,
    );
    expect(output.uriGuardNotice).toBe(URI_GUARD);
    expect(output.sections).toEqual([
      {
        kind: "read",
        documents: [
          {
            fullUri: READ_URI,
            shortTitle: "omp-hud layout grouping",
            category: "preferences",
            markdown: "- Keep semantic grouping.",
          },
          {
            fullUri: "viking://user/u/memories/events/2026/12/06/.overview.md",
            shortTitle: "06",
            category: "events",
            markdown: "# 06",
          },
        ],
      },
    ]);
  });

  it("parses find hits with scores above 100%, tags, unindented snippets and trailing notes", () => {
    const output = parseOpenVikingOutput(
      [
        "Found 2 item(s):",
        "",
        '- [memory 91%] viking://user/u/memories/entities/tools/omp_hud.md tags=["memory_type=entities"]',
        "    # omp-hud",
        "User's HUD plugin.",
        "- [skill 340%] viking://user/u/skills/a b/SKILL.md tags=[]",
        "    Skill body",
        "[OpenViking] Output truncated. Request fewer items or use a narrower URI, offset or limit.",
        "",
        "",
        "[Some lines truncated to 768 bytes. Use local://0.log:raw:50-50 to read line 50 whole]",
      ].join("\n"),
    );
    expect(output.notes).toEqual([
      "[OpenViking] Output truncated. Request fewer items or use a narrower URI, offset or limit.",
      "[Some lines truncated to 768 bytes. Use local://0.log:raw:50-50 to read line 50 whole]",
    ]);
    expect(output.sections).toEqual([
      {
        kind: "search",
        totalCount: 2,
        hits: [
          {
            fullUri: "viking://user/u/memories/entities/tools/omp_hud.md",
            shortTitle: "omp_hud",
            category: "entities",
            score: "91%",
            contextType: "memory",
            tags: ["memory_type=entities"],
            snippet: "# omp-hud\nUser's HUD plugin.",
          },
          {
            fullUri: "viking://user/u/skills/a b/SKILL.md",
            shortTitle: "SKILL",
            category: "a b",
            score: "340%",
            contextType: "skill",
            tags: [],
            snippet: "Skill body",
          },
        ],
      },
    ]);
  });

  it("separates batch output into empty search, rules and remember sections", () => {
    const output = parseOpenVikingOutput(
      [
        "No matching context found.",
        "# Applicable OpenViking Rules",
        "",
        "These Rules are behavioral constraints.",
        "",
        "Application protocol:",
        "1. Evaluate every Rule independently.",
        "",
        "Matched 0 active Rule(s).",
        "",
        "No active compiled Rule met the current retrieval thresholds.",
        "Submitted 1 message(s) for memory extraction (session mcp-store-1, task_id=5fbc18a7). Extraction runs in the background.",
        "*OpenViking · 3 sources · 1 skill*",
      ].join("\n"),
    );
    expect(output.sourceFooter).toBe("OpenViking · 3 sources · 1 skill");
    expect(output.sections).toEqual([
      { kind: "search", totalCount: 0, hits: [] },
      {
        kind: "rule_search",
        protocolText:
          "These Rules are behavioral constraints.\n\nApplication protocol:\n1. Evaluate every Rule independently.",
        rulesBody:
          "Matched 0 active Rule(s).\n\nNo active compiled Rule met the current retrieval thresholds.",
        ruleCount: 0,
      },
      {
        kind: "remember",
        receipt:
          "Submitted 1 message(s) for memory extraction (session mcp-store-1, task_id=5fbc18a7). Extraction runs in the background.",
        taskId: "5fbc18a7",
      },
    ]);
  });

  it("parses context-mode memory blocks and help text, and keeps unknown text", () => {
    const output = parseOpenVikingOutput(
      [
        "openviking_read: unexpected argument `x`",
        '<memory uri="viking://user/u/memories/events/2026/11/08/trials.md" type="events" score="0.84" detail="overview">',
        "Poster trials.",
        "</memory>",
        '<memory uri="viking://user/u/memories/events/b.md" type="events" score="0.5">',
        "Second.",
        "</memory>",
        "openviking_grep — Search content in viking:// files.",
        "",
        "Usage:",
        "  openviking_grep <uri>",
      ].join("\n"),
    );
    expect(output.sections.map((section) => section.kind)).toEqual(["text", "search", "help"]);
    const search = output.sections[1];
    expect(
      search?.kind === "search" ? search.hits.map((hit) => [hit.score, hit.snippet]) : null,
    ).toEqual([
      ["84%", "Poster trials."],
      ["50%", "Second."],
    ]);
    expect(output.sections[2]).toMatchObject({ kind: "help", tool: "openviking_grep" });
  });

  it("never throws on empty or malformed output", () => {
    expect(parseOpenVikingOutput(undefined)).toEqual({
      sections: [],
      uriGuardNotice: null,
      sourceFooter: null,
      notes: [],
    });
    expect(parseOpenVikingOutput("Found 3 item(s):\nnot a hit").sections).toEqual([
      { kind: "text", text: "Found 3 item(s):\nnot a hit" },
    ]);
  });
});

describe("viking URI and privacy helpers", () => {
  it("shortens URIs to a title and category", () => {
    expect(
      formatShortVikingUri("viking://user/u/memories/experiences/仓库只读项目全景报告.md"),
    ).toEqual({
      fullUri: "viking://user/u/memories/experiences/仓库只读项目全景报告.md",
      shortTitle: "仓库只读项目全景报告",
      category: "experiences",
    });
    expect(formatShortVikingUri("viking://~/memories/experiences")).toMatchObject({
      shortTitle: "experiences",
      category: "memories",
    });
    expect(formatShortVikingUri("viking://")).toMatchObject({ shortTitle: "viking://" });
  });

  it("splits privacy tokens losslessly and masks them for Markdown", () => {
    const text = "as of {{ov_privacy:u:viking://~/privacy/session/p#/values/hS}} ok";
    const segments = splitPrivacyTokens(text);
    expect(segments).toEqual([
      { kind: "text", text: "as of " },
      { kind: "privacy", raw: "{{ov_privacy:u:viking://~/privacy/session/p#/values/hS}}" },
      { kind: "text", text: " ok" },
    ]);
    expect(
      segments.map((segment) => (segment.kind === "text" ? segment.text : segment.raw)).join(""),
    ).toBe(text);
    expect(maskPrivacyTokensForMarkdown(text, "Redacted")).toBe("as of `Redacted` ok");
  });
});
