import { describe, expect, it } from "@effect/vitest";

import type { PiRpcRecord } from "@t3tools/provider-pi/server/rpc";

import { OmpToolProjector } from "./toolProjection.ts";

const start = (toolName: string, args: unknown, toolCallId = "call-1"): PiRpcRecord => ({
  type: "tool_execution_start",
  toolCallId,
  toolName,
  args,
});

const end = (
  toolName: string,
  result: unknown,
  options: {
    readonly isError?: boolean;
    readonly args?: unknown;
    readonly toolCallId?: string;
  } = {},
): PiRpcRecord => ({
  type: "tool_execution_end",
  toolCallId: options.toolCallId ?? "call-1",
  toolName,
  ...(options.args === undefined ? {} : { args: options.args }),
  ...(options.isError === true ? { isError: true } : {}),
  result,
});

const itemOf = (frame: PiRpcRecord): PiRpcRecord => frame["item"] as PiRpcRecord;

describe("OmpToolProjector edit", () => {
  it("projects a hashline single-file edit to file_change with diff stats", () => {
    const projector = new OmpToolProjector();
    projector.onToolStart(start("edit", { input: "*** Update File: src/a.ts", i: "patch a" }));
    const { frames, suppressRaw } = projector.onToolEnd(
      end("edit", {
        content: [{ type: "text", text: "ok" }],
        details: {
          path: "src/a.ts",
          diff: " 736|const a = 1\n+737|const a = 2\n-2|const a = 0",
        },
      }),
    );
    expect(suppressRaw).toBe(true);
    expect(frames).toHaveLength(1);
    const item = itemOf(frames[0]!);
    expect(item["kind"]).toBe("file_change");
    expect(item["fileName"]).toBe("src/a.ts");
    expect(item["title"]).toBe("patch a");
    expect(item["additions"]).toBe(1);
    expect(item["deletions"]).toBe(1);
  });

  it("lists every file of a multi-file edit and sums the stats", () => {
    const projector = new OmpToolProjector();
    const { frames } = projector.onToolEnd(
      end("edit", {
        details: {
          perFileResults: [
            { path: "src/a.ts", diff: "+one\n+two" },
            { path: "src/b.ts", diff: "-gone" },
          ],
        },
      }),
    );
    const item = itemOf(frames[0]!);
    expect(item["fileName"]).toBe("src/a.ts");
    expect(item["changes"]).toEqual([
      { operation: "update", path: "src/a.ts" },
      { operation: "update", path: "src/b.ts" },
    ]);
    expect(item["additions"]).toBe(2);
    expect(item["deletions"]).toBe(1);
  });

  it("keeps a failed edit visible with its error text", () => {
    const projector = new OmpToolProjector();
    const { frames } = projector.onToolEnd(
      end("edit", { content: [{ type: "text", text: "patch does not apply" }] }, { isError: true }),
    );
    const item = itemOf(frames[0]!);
    expect(item["kind"]).toBe("file_change");
    expect(item["diffStr"]).toBe("patch does not apply");
    expect(frames[0]!["isError"]).toBe(true);
  });

  it("falls back to the patch header path and then to a placeholder", () => {
    const projector = new OmpToolProjector();
    const fromPatch = projector.onToolEnd(
      end("edit", { details: {} }, { args: { input: "+++ b/src/c.ts" } }),
    );
    expect(itemOf(fromPatch.frames[0]!)["fileName"]).toBe("src/c.ts");
    const placeholder = projector.onToolEnd(
      end("edit", { details: {} }, { args: { input: "no header" } }),
    );
    expect(itemOf(placeholder.frames[0]!)["fileName"]).toBe("file");
  });
});

describe("OmpToolProjector search", () => {
  it("projects grep content lines into bounded structured results", () => {
    const projector = new OmpToolProjector();
    const { frames } = projector.onToolEnd(
      end(
        "grep",
        {
          content: [{ type: "text", text: "src/a.ts:12:const a\nsrc/b.ts:3:const b" }],
          details: { matchCount: 2, fileMatches: [{ path: "src/a.ts", count: 1 }] },
        },
        { args: { pattern: "const", i: "find const" } },
      ),
    );
    const item = itemOf(frames[0]!);
    expect(item["kind"]).toBe("file_search");
    expect(item["pattern"]).toBe("const");
    expect(item["results"]).toEqual([
      { fileName: "src/a.ts", line: 12, preview: "const a" },
      { fileName: "src/b.ts", line: 3, preview: "const b" },
    ]);
  });

  it("falls back to fileMatches and bounds glob results at 200", () => {
    const projector = new OmpToolProjector();
    const grep = projector.onToolEnd(
      end("grep", { details: { fileMatches: [{ path: "src/a.ts" }] } }, { args: { pattern: "x" } }),
    );
    expect(itemOf(grep.frames[0]!)["results"]).toEqual([{ fileName: "src/a.ts" }]);
    const files = Array.from({ length: 500 }, (_, index) => `src/f${index}.ts`);
    const glob = projector.onToolEnd(
      end("glob", { details: { files } }, { args: { pattern: "**/*.ts" } }),
    );
    expect((itemOf(glob.frames[0]!)["results"] as ReadonlyArray<unknown>).length).toBe(200);
  });

  it("maps find hits to positive lines and truncated previews", () => {
    const projector = new OmpToolProjector();
    const { frames } = projector.onToolEnd(
      end(
        "find",
        {
          details: {
            hits: [
              { rel: "src/a.ts", ranges: [{ start: 0, snippet: "x".repeat(1_000) }] },
              { rel: "src/b.ts" },
            ],
          },
        },
        { args: { query: "needle" } },
      ),
    );
    const item = itemOf(frames[0]!);
    expect(item["pattern"]).toBe("needle");
    const results = item["results"] as ReadonlyArray<PiRpcRecord>;
    expect(results[0]!["line"]).toBe(1);
    expect((results[0]!["preview"] as string).length).toBe(300);
    expect(results[1]).toEqual({ fileName: "src/b.ts" });
  });

  it("projects web_search sources and drops entries without a url", () => {
    const projector = new OmpToolProjector();
    const { frames } = projector.onToolEnd(
      end(
        "web_search",
        {
          details: {
            response: {
              sources: [
                { title: "A", url: "https://a.example", snippet: "y".repeat(1_000) },
                { title: "no url", snippet: "skip" },
                { url: "  " },
              ],
            },
          },
        },
        { args: { query: "omp projection" } },
      ),
    );
    const item = itemOf(frames[0]!);
    expect(item["kind"]).toBe("web_search");
    expect(item["patterns"]).toEqual(["omp projection"]);
    const results = item["results"] as ReadonlyArray<PiRpcRecord>;
    expect(results).toHaveLength(1);
    expect(results[0]!["url"]).toBe("https://a.example");
    expect((results[0]!["snippet"] as string).length).toBe(400);
  });
});

describe("OmpToolProjector plan documents", () => {
  it("emits a proposed plan update for local://PLAN.md", () => {
    const projector = new OmpToolProjector();
    const { frames } = projector.onToolEnd(
      end(
        "write",
        { details: {} },
        { args: { path: "local://PLAN.md", content: "# Plan\n- step" } },
      ),
    );
    const plan = frames.find((frame) => frame["type"] === "t3.proposed_plan_update");
    expect(plan?.["markdown"]).toBe("# Plan\n- step");
    expect(plan?.["sourcePath"]).toBe("local://PLAN.md");
  });

  it("accepts the *_PLAN.md and *-plan.md variants case-insensitively", () => {
    const projector = new OmpToolProjector();
    for (const path of ["local://MY_PLAN.md", "local://my-plan.md", "LOCAL://plan.md"]) {
      const { frames } = projector.onToolEnd(
        end("write", { details: {} }, { args: { path, content: "body" } }),
      );
      expect(frames.some((frame) => frame["type"] === "t3.proposed_plan_update")).toBe(true);
    }
  });

  it("does not emit a plan for other paths or empty markdown", () => {
    const projector = new OmpToolProjector();
    const other = projector.onToolEnd(
      end("write", { details: {} }, { args: { path: "src/plan.md", content: "body" } }),
    );
    expect(other.frames.some((frame) => frame["type"] === "t3.proposed_plan_update")).toBe(false);
    const empty = projector.onToolEnd(
      end("write", { details: {} }, { args: { path: "local://PLAN.md", content: "   " } }),
    );
    expect(empty.frames.some((frame) => frame["type"] === "t3.proposed_plan_update")).toBe(false);
  });
});

describe("OmpToolProjector metadata", () => {
  it("keeps bash intent, async monitor and exit code", () => {
    const projector = new OmpToolProjector();
    const { frames } = projector.onToolEnd(
      end(
        "bash",
        { content: [{ type: "text", text: "done" }], details: { exitCode: 3, wallTimeMs: 12 } },
        {
          args: { command: "ls", i: "list files", async: true },
        },
      ),
    );
    const item = itemOf(frames[0]!);
    expect(item["kind"]).toBe("command_execution");
    expect(item["title"]).toBe("list files");
    expect(item["input"]).toBe("ls");
    expect(item["output"]).toBe("done");
    expect(item["exitCode"]).toBe(3);
    expect(item["monitor"]).toBe(true);
  });

  it("leaves a bare bash call untouched and keeps its streaming updates", () => {
    const projector = new OmpToolProjector();
    expect(projector.onToolStart(start("bash", { command: "ls" }))).toEqual({
      frames: [],
      suppressRaw: false,
    });
    expect(
      projector.onToolUpdate({
        type: "tool_execution_update",
        toolCallId: "call-1",
        toolName: "bash",
        partialResult: { content: "x" },
      }),
    ).toEqual({ frames: [], suppressRaw: false });
  });

  it("carries read, eval, wait and skill metadata", () => {
    const projector = new OmpToolProjector();
    const read = projector.onToolEnd(
      end(
        "read",
        {
          content: [{ type: "text", text: "body" }],
          details: { isDirectory: true, totalLines: 4 },
        },
        {
          args: { path: "skill://demo", i: "read skill" },
        },
      ),
    );
    const readItem = itemOf(read.frames[0]!);
    expect(readItem["kind"]).toBe("dynamic_tool");
    expect(readItem["title"]).toBe("read skill");
    const readStructured = (readItem["output"] as PiRpcRecord)["structuredContent"] as PiRpcRecord;
    expect(readStructured["ompRead"]).toEqual({
      path: "skill://demo",
      isDirectory: true,
      totalLines: 4,
    });

    const evalResult = projector.onToolEnd(
      end(
        "eval",
        { details: { language: "python", cells: [{ index: 0, output: "hi", exitCode: 0 }] } },
        {
          args: { title: "cell" },
        },
      ),
    );
    const evalStructured = (itemOf(evalResult.frames[0]!)["output"] as PiRpcRecord)[
      "structuredContent"
    ] as PiRpcRecord;
    expect(evalStructured["ompEval"]).toEqual({
      language: "python",
      title: "cell",
      cells: [{ index: 0, output: "hi", exitCode: 0 }],
    });

    const wait = projector.onToolEnd(
      end("wait", {
        details: { waited: true, jobs: [{ id: "j1", type: "task", status: "completed" }] },
      }),
    );
    const waitStructured = (itemOf(wait.frames[0]!)["output"] as PiRpcRecord)[
      "structuredContent"
    ] as PiRpcRecord;
    expect(waitStructured["ompWait"]).toEqual({
      waited: true,
      jobs: [{ id: "j1", type: "task", status: "completed" }],
    });

    const learn = projector.onToolEnd(
      end("learn", { details: {} }, { args: { action: "add", name: "demo" } }),
    );
    const learnStructured = (itemOf(learn.frames[0]!)["output"] as PiRpcRecord)[
      "structuredContent"
    ] as PiRpcRecord;
    expect(learnStructured["ompSkillMeta"]).toEqual({ action: "add", name: "demo" });

    const imageRead = projector.onToolEnd(
      end(
        "read",
        {
          content: [
            { type: "text", text: "image metadata" },
            { type: "image", data: "Zm9v", mimeType: "image/png" },
          ],
          details: {},
        },
        { args: { path: "shot.png" } },
      ),
    );
    expect((itemOf(imageRead.frames[0]!)["output"] as PiRpcRecord)["content"]).toEqual([
      { type: "text", text: "image metadata" },
      { type: "image", data: "Zm9v", mimeType: "image/png" },
    ]);
  });

  it("adds an lsp_diagnostics companion only for non-empty messages", () => {
    const projector = new OmpToolProjector();
    const withDiagnostics = projector.onToolEnd(
      end(
        "write",
        { details: { diagnostics: { server: "ts", messages: ["type error"] } } },
        {
          args: { path: "src/a.ts", content: "x" },
        },
      ),
    );
    const companion = withDiagnostics.frames[1]!;
    expect(companion["toolName"]).toBe("lsp_diagnostics");
    expect(itemOf(companion)["title"]).toBe("LSP: 1 diagnostic(s)");
    const none = projector.onToolEnd(
      end(
        "write",
        { details: { diagnostics: { server: "ts", messages: [] } } },
        {
          args: { path: "src/a.ts", content: "x" },
        },
      ),
    );
    expect(none.frames).toHaveLength(1);
  });
});

describe("OmpToolProjector OpenViking bash bridge", () => {
  const readOp = {
    tool: "openviking_read",
    mode: "execute",
    exitCode: 0,
    args: { uris: ["viking://user/u/memories/preferences/a.md"] },
    tier: "exec",
    inner: { tool: "read", truncated: false },
  };
  const findOp = {
    tool: "openviking_find",
    mode: "execute",
    exitCode: 0,
    args: { query: "hud prefs", target_uri: "viking://~/memories/experiences", limit: 3 },
    tier: "exec",
    inner: { tool: "find", truncated: false },
  };
  const bashResult = (text: string, toolCommands: unknown) => ({
    content: [{ type: "text", text }],
    details: { wallTimeMs: 12, timeoutSeconds: 15, toolCommands, trace: { v: 1 } },
  });

  it("projects a pure OpenViking read as a structured dynamic tool", () => {
    const command = "openviking_read --uris 'viking://user/u/memories/preferences/a.md'";
    const projector = new OmpToolProjector();
    const projection = projector.onToolEnd(
      end(
        "bash",
        bashResult("=== viking://user/u/memories/preferences/a.md ===\n- pref", [readOp]),
        {
          args: { command, i: "Recall preferences", timeout: 15 },
        },
      ),
    );
    expect(projection.suppressRaw).toBe(true);
    const item = itemOf(projection.frames[0]!);
    expect(item).toEqual({
      kind: "dynamic_tool",
      title: "Recall preferences",
      toolName: "openviking_read",
      input: {
        command,
        i: "Recall preferences",
        ops: [
          {
            tool: "openviking_read",
            mode: "execute",
            exitCode: 0,
            args: { uris: ["viking://user/u/memories/preferences/a.md"] },
          },
        ],
      },
      output: {
        content: [
          { type: "text", text: "=== viking://user/u/memories/preferences/a.md ===\n- pref" },
        ],
        structuredContent: {
          openviking: {
            ops: [
              {
                tool: "openviking_read",
                mode: "execute",
                exitCode: 0,
                args: { uris: ["viking://user/u/memories/preferences/a.md"] },
              },
            ],
          },
        },
      },
    });
  });

  it("names a multi-tool call openviking_batch and keeps help ops without args", () => {
    const projector = new OmpToolProjector();
    const { frames } = projector.onToolEnd(
      end(
        "bash",
        bashResult("No matching context found.\nopenviking_read — Read viking:// files.", [
          findOp,
          { tool: "openviking_read", mode: "help", exitCode: 0 },
        ]),
        { args: { command: "openviking_find 'hud prefs' --limit 3; openviking_read --help" } },
      ),
    );
    const item = itemOf(frames[0]!);
    expect(item["toolName"]).toBe("openviking_batch");
    expect(item["title"]).toBe("openviking_batch");
    const ops = (item["input"] as PiRpcRecord)["ops"] as ReadonlyArray<PiRpcRecord>;
    expect(ops.map((op) => [op["tool"], op["mode"], op["args"] !== undefined])).toEqual([
      ["openviking_find", "execute", true],
      ["openviking_read", "help", false],
    ]);
  });

  it.each([
    {
      name: "plain shell beside a bridge call",
      command: "command -v vp; openviking_session_history --help",
      toolCommands: [{ tool: "openviking_session_history", mode: "help", exitCode: 0 }],
    },
    {
      name: "a chained git command",
      command: "openviking_find q && git status",
      toolCommands: [findOp],
    },
    {
      name: "a non-OpenViking bridged tool",
      command: "openviking_find q; mcp__context7_query_docs x",
      toolCommands: [findOp, { tool: "mcp__context7_query_docs", mode: "execute", exitCode: 0 }],
    },
    { name: "no bridged tool commands", command: "openviking_find q", toolCommands: [] },
    { name: "missing tool commands", command: "openviking_find q", toolCommands: undefined },
  ])("keeps $name on the existing bash path", ({ command, toolCommands }) => {
    const projector = new OmpToolProjector();
    expect(
      projector.onToolEnd(end("bash", bashResult("out", toolCommands), { args: { command } })),
    ).toEqual({ frames: [], suppressRaw: false });
    const intentFrames = projector.onToolEnd(
      end("bash", bashResult("out", toolCommands), { args: { command, i: "look" } }),
    ).frames;
    expect(itemOf(intentFrames[0]!)["kind"]).toBe("command_execution");
  });

  it("keeps the command_execution start frame and bounds long op arguments", () => {
    const projector = new OmpToolProjector();
    const command = "openviking_remember -j '{}'";
    const start0 = projector.onToolStart(start("bash", { command, i: "Save lesson" }));
    expect(itemOf(start0.frames[0]!)["kind"]).toBe("command_execution");
    const { frames } = projector.onToolEnd(
      end(
        "bash",
        bashResult("Submitted 1 message(s) for memory extraction (session s, task_id=t).", [
          {
            tool: "openviking_remember",
            mode: "execute",
            exitCode: 0,
            args: { messages: [{ role: "assistant", content: "x".repeat(5_000) }] },
          },
        ]),
        { args: { command, i: "Save lesson" } },
      ),
    );
    const op = ((itemOf(frames[0]!)["input"] as PiRpcRecord)["ops"] as PiRpcRecord[])[0]!;
    const message = ((op["args"] as PiRpcRecord)["messages"] as PiRpcRecord[])[0]!;
    expect((message["content"] as string).length).toBe(4_000);
  });
});

describe("OmpToolProjector redundant shell suppression", () => {
  it("defers todo starts and keeps task and ask starts", () => {
    const projector = new OmpToolProjector();
    expect(projector.onToolStart(start("todo", { op: "init" }))).toEqual({
      frames: [],
      suppressRaw: true,
    });
    // The adapter tracks a task's native progress row and an ask's dialog row, so both stay.
    expect(projector.onToolStart(start("task", { task: "x" }))).toEqual({
      frames: [],
      suppressRaw: false,
    });
    expect(projector.onToolStart(start("ask", { questions: [] }))).toEqual({
      frames: [],
      suppressRaw: false,
    });
    expect(projector.onToolStart(start("todo", { op: "view" }))).toEqual({
      frames: [],
      suppressRaw: false,
    });
  });

  it("settles a shown task or ask row without its redundant payload", () => {
    const projector = new OmpToolProjector();
    projector.onToolStart(start("task", { task: "x", i: "spawn scouts" }, "task-1"));
    const settled = projector.onToolEnd(
      end(
        "task",
        { content: [{ type: "text", text: "Spawned 2 agents" }], details: { results: [] } },
        { toolCallId: "task-1" },
      ),
      { projectedTodo: false, projectedSubagent: true, resolvedAskDialog: false },
    );
    expect(settled.suppressRaw).toBe(true);
    expect(settled.frames).toEqual([
      {
        type: "t3.tool_item_projection",
        phase: "end",
        toolCallId: "task-1",
        toolName: "task",
        isError: false,
        item: {
          kind: "dynamic_tool",
          title: "spawn scouts",
          toolName: "task",
          input: { task: "x", i: "spawn scouts" },
        },
      },
    ]);

    const ask = new OmpToolProjector();
    ask.onToolStart(start("ask", { questions: [] }, "ask-1"));
    const askSettled = ask.onToolEnd(end("ask", { details: {} }, { toolCallId: "ask-1" }), {
      projectedTodo: false,
      projectedSubagent: false,
      resolvedAskDialog: true,
    });
    expect(askSettled.suppressRaw).toBe(true);
    expect(itemOf(askSettled.frames[0]!)["title"]).toBe("ask");

    // Nothing was ever shown for this call, so there is no row left spinning to settle.
    const unseen = projector.onToolEnd(
      end("task", { details: { async: true } }, { toolCallId: "task-2" }),
      { projectedTodo: false, projectedSubagent: false, resolvedAskDialog: false },
    );
    expect(unseen).toEqual({ frames: [], suppressRaw: true });
  });

  it("suppresses an end only when a structured replacement exists", () => {
    const projector = new OmpToolProjector();
    const none = { projectedTodo: false, projectedSubagent: false, resolvedAskDialog: false };
    expect(
      projector.onToolEnd(end("todo", { details: { phases: [] } }, { args: { op: "init" } }), {
        ...none,
        projectedTodo: true,
      }).suppressRaw,
    ).toBe(true);
    expect(
      projector.onToolEnd(end("todo", { details: {} }, { args: { op: "init" } }), none).suppressRaw,
    ).toBe(false);
    expect(
      projector.onToolEnd(end("todo", { details: {} }, { args: { op: "view" } }), {
        ...none,
        projectedTodo: true,
      }).suppressRaw,
    ).toBe(false);
    expect(
      projector.onToolEnd(end("task", { details: {} }), { ...none, projectedSubagent: true })
        .suppressRaw,
    ).toBe(true);
    expect(projector.onToolEnd(end("task", { details: { async: true } }), none).suppressRaw).toBe(
      true,
    );
    expect(
      projector.onToolEnd(
        end("task", { details: { async: { jobId: "bg-1", type: "task", state: "running" } } }),
        none,
      ).suppressRaw,
    ).toBe(true);
    expect(projector.onToolEnd(end("task", { details: {} }), none).suppressRaw).toBe(false);
    expect(
      projector.onToolEnd(end("ask", { details: {} }), { ...none, resolvedAskDialog: true })
        .suppressRaw,
    ).toBe(true);
    expect(projector.onToolEnd(end("ask", { details: {} }), none).suppressRaw).toBe(false);
  });

  it("never suppresses a failed todo, task or ask", () => {
    const projector = new OmpToolProjector();
    const all = { projectedTodo: true, projectedSubagent: true, resolvedAskDialog: true };
    for (const toolName of ["todo", "task", "ask"]) {
      const projection = projector.onToolEnd(
        end(toolName, { details: {} }, { isError: true }),
        all,
      );
      expect(projection.suppressRaw).toBe(false);
    }
  });
});
