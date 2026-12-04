# Design: omp-rich-projection

## 1. 真实载荷真值表（Payload Truth Table，采样自 100 条本机 `~/.omp/agent/sessions/*/*.jsonl` 与 `omp 19.4.3` 源码）

| Provider / 工具               | 真实观测载荷（已脱敏字段与类型）                                                                                                                                                                                                                                                                                                                                                                      | 空值 / 报错 / 边界态行为                                                                                                                                                                                                                                                                        |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `omp` `edit`（188 次）        | `args`: `{ input: string, i?: string }`（注意：**通常不含 `path`/`file_path`**）；`result.details`: `{ path?: string, diff?: string, op?: string, firstChangedLine?: number, oldText?: string, newText?: string, perFileResults?: Array<{ path: string, diff?: string }>, errorKind?: string }`；`diff` 行格式为行号前缀型（如 ` 736\|...`、`+737\|...`、`-2\|...`）或标准 unified diff（`+`/`-` 行） | `isError: true` 时可能无 `diff` 仅文本错误；多文件批量修改走 `perFileResults[]` 且顶层 `path` 可能缺失；启动态 `args.input` 可能仅含 patch 文本，需尝试提取首文件路径或回落 `fileName: "file"` 待 `end` 覆写                                                                                    |
| `omp` `write`（338 次）       | `args`: `{ path: string, content: string, i?: string }`；`result.details`: `{ resolvedPath?: string, diagnostics?: { server?: string, messages?: string[], summary?: string }, touchesNoFiles?: boolean, madeExecutable?: boolean }`                                                                                                                                                                  | 写入 `local://PLAN.md`（或 `local://*_PLAN.md` / `local://*-plan.md`）时 `args.content` 即完整 Markdown 计划正文；`diagnostics` 仅在有 LSP 诊断时出现                                                                                                                                           |
| `omp` `grep`（704 次）        | `args`: `{ pattern: string, path?: string, i?: string, case?: boolean, gitignore?: boolean }`；`result.details`: `{ matchCount?: number, fileCount?: number, fileMatches?: Array<{ path: string, count?: number }>, files?: string[], scopePath?: string, truncated?: boolean }`；`result.content` 文本含逐行匹配内容（如 `path:line:text` 或分组块）                                                 | 无匹配时 `matchCount: 0`、`fileMatches: []`；`args.path` 可能为 `; ` 分隔的多路径；错误时 `isError: true` 保留错误文本到 `results` 失败预览或 `dynamic_tool`                                                                                                                                    |
| `omp` `glob`（158 次）        | `args`: `{ pattern: string, path?: string, i?: string }`；`result.details`: `{ fileCount?: number, files?: string[], scopePath?: string, truncated?: boolean, timedOut?: boolean }`                                                                                                                                                                                                                   | 0 命中时 `files: []`；结果上限截断至安全条数（≤ 200 条）防 WebSocket 膨胀                                                                                                                                                                                                                       |
| `omp` `find`（115 次）        | `args`: `{ query: string, i?: string, path?: string \| null, grep_keywords?: string[] }`；`result.details`: `{ hits?: Array<{ rel: string, nameScore?: number, contentScore?: number, ranges?: Array<{ start: number, end: number, p?: number, snippet?: string }> }>, scopePath?: string, elapsedMs?: number }`                                                                                      | 0 命中时 `hits: []`；每条 hit 映射首段/多段 `ranges` 为 `OrchestrationV2FileSearchResult`（`fileName: rel`, `line: start`, `preview: snippet`），`line` 须为正整数 `>= 1`                                                                                                                       |
| `omp` `web_search`（92 次）   | `args`: `{ query: string, limit?: number, recency?: string \| null }`；`result.details`: `{ response?: { provider?: string, sources?: Array<{ title?: string, url?: string, snippet?: string }>, requestId?: string }, failures?: unknown }`                                                                                                                                                          | `sources` 中单条 `snippet` 可能长达数 KB，须裁剪至 ≤ 400 字符；空 `url` 省略字段以满足 `TrimmedNonEmptyString`                                                                                                                                                                                  |
| `omp` `bash`（3,716 次）      | `args`: `{ command: string, i?: string, async?: boolean, name?: string \| null, cwd?: string, timeout?: number, pty?: boolean }`；`result.details`: `{ exitCode?: number, async?: boolean, wallTimeMs?: number, timeoutSeconds?: number }`                                                                                                                                                            | 3,423/3,716 带 `args.i`；`async: true` 时应保留流式 `command_execution` 通道并把 `args.i` 写入 `title`（保留完整 `input: command`），`wallTimeMs` 与 `async` 不破坏既有 `CommandOutputHub`                                                                                                      |
| `omp` `eval`（934 次）        | `args`: `{ language?: string, code?: string, title?: string, i?: string, timeout?: number, reset?: boolean }`；`result.details`: `{ language?: string, languages?: string[], isError?: boolean, cells?: Array<{ index: number, title?: string, code?: string, language?: string, output?: string, status?: string, exitCode?: number, durationMs?: number }> }`                                       | `output` 可能含多模态 image block 或长 traceback；通过 `structuredContent` 有界透传裁剪后的 `ompEval` 摘要（含 `language`、`cells` 概要、`durationMs`、`exitCode`），严守 `MAX_STRUCTURED_TOOL_OUTPUT_BYTES`                                                                                    |
| `omp` `wait`（357 次）        | `args`: `{ i?: string, ids?: string[], timeout?: number }`；`result.details`: `{ jobs?: Array<{ id?: string, jobId?: string, type?: string, label?: string, status?: string, durationMs?: number, error?: string, errorText?: string }>, waited?: boolean, interrupted?: boolean }`                                                                                                                   | `jobs` 可混合 `bash` 与 `task`；对 `task` 仍交给 `OmpSubagentTracker.fromWaitResult` 回填，同时通过有界 `structuredContent.ompWait` 透传所有等待 job 摘要                                                                                                                                       |
| `omp` `read`（4,778 次）      | `args`: `{ path: string, offset?: number, limit?: number, i?: string }`；`result.details`: `{ isDirectory?: boolean, finalUrl?: string, url?: string, contentType?: string, totalLines?: number, fileSize?: number, truncated?: boolean, resolvedPath?: string, displayTarget?: string }`                                                                                                             | `path` 含 14+ 虚拟 URI Scheme（`skill://` 686、`https://` 611、`artifact://` 130、`local://` 74、`xd://` 42、`help://` 29、`proc://` 24 等）；保持 `dynamic_tool(toolName: "read")` 并通过有界 `structuredContent.ompRead` 透传 `isDirectory`/`finalUrl`/`contentType`/`totalLines`/`truncated` |
| `omp` `todo` / `task` / `ask` | `todo`（1,085 次，`op`: `init/start/done/rm/drop/append/view`）；`task`（23 次，`async: true` 或同步 `results[]`）；`ask`（45 次，触发 `extension_ui_request(method: "ask" \| "form")`）                                                                                                                                                                                                              | 成功投影后若再放行裸 `dynamic_tool` 会在工具组中产生多余的「其他操作」；仅抑制成功且确已生成结构化替代项的调用，失败态或 `todo(op: "view")` 原样保留                                                                                                                                            |
| 上游对照组 `pi`（Pi CLI）     | `bash`/`edit`/`write`/`read`/`subagent` 均走传统 `{ path, oldText, newText }`，不发 `t3.tool_item_projection` 或 `t3.proposed_plan_update`                                                                                                                                                                                                                                                            | 零影响，`PiReplayFixtures` 与 `adapter.test.ts` 原有断言保持 100% 绿灯                                                                                                                                                                                                                          |

## 2. 四象限防御矩阵（4-Quadrant Defense Matrix）

| 象限                               | 威胁 / 边界场景                                                                                                                                    | 设计与测试断言                                                                                                                                                                                                                                                                                                  |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. 旧服 / 旧版 OMP 缺可选字段**  | 旧版 OMP 或测试替身不返回 `details.fileMatches` / `details.response.sources` / `args.i` / `details.diagnostics`                                    | 所有扩展字段均为可选探测；缺失时安全退回 `args` 与纯文本摘要，不抛异常、不伪造 0 行或空 URL（满足 `TrimmedNonEmptyString` 与 `PositiveInt` 校验）                                                                                                                                                               |
| **2. 失败态 / 迟到更新保真**       | `edit`/`grep`/`web_search`/`todo`/`task`/`ask` 返回 `isError: true`；或异步 `task`/`bash` 在 `tool_execution_end` 后发迟到 `tool_execution_update` | 任何 `isError: true` 的 `todo`/`task`/`ask` 绝不静默抑制，必发射可见失败项；延续 `endedToolCalls` 有限容量 FIFO 墓碑（`LESSONS.md #16a`），迟到 update 绝不把已完成项回退成 `running`                                                                                                                           |
| **3. 多实例 / 跨方言隔离与防双计** | 同一服务端同时运行 `pi` 与 `omp` 实例；多轮长会话中多次调用 `edit`/`todo`/`local://PLAN.md`                                                        | 所有 OMP 工具解析逻辑 100% 留在 `packages/provider-omp/src/server/toolProjection.ts`；`provider-pi` 仅消费通用 `t3.*` 帧；`toolArgsByCallId` 按 FIFO 上限（4,096）淘汰防内存泄漏；重复写入同一 `local://PLAN.md` 复用当轮 `proposedPlanId` 不刷多张重复计划卡                                                   |
| **4. 载荷体积与回放契约保护**      | `web_search` 大段 snippet、`grep`/`glob` 数千命中、`eval` 大段 stdout 膨胀 WebSocket 帧；`OmpReplayFixtures` / `PiReplayFixtures` 孪生回归         | 对 `file_search.results`（≤ 200 条、单条 preview ≤ 300 字符）、`web_search.results`（≤ 20 条、snippet ≤ 400 字符）、`proposed_plan.markdown`（≤ 100,000 字符）、`structuredContent`（遵循 64KB 有界守卫）做严格裁剪；修改 `protocol.ts` 与 `adapter.ts` 后必跑 `node fork/scripts/run-twins.mjs origin/lmx-lab` |

## 3. 架构与接口设计

### 3.1 `packages/provider-omp/src/server/toolProjection.ts`

对外导出（仅保留真实消费者用到的符号，确保 `vp run knip:check` 零未用导出）：

- `OmpToolProjector`（类，实例化于 `makeOmpTranslator()` 内，维护有界 `toolCalls` map、已成功抑制追踪与活跃 `ask` 弹窗关联）：
  - `onToolStart(frame: PiRpcRecord): OmpToolProjectionResult`
  - `onToolUpdate(frame: PiRpcRecord): OmpToolProjectionResult`
  - `onToolEnd(frame: PiRpcRecord, context: { readonly projectedTodo: boolean; readonly projectedSubagent: boolean; readonly resolvedAskDialog: boolean }): OmpToolProjectionResult`
- `extractOmpPlanUpdate(frame: PiRpcRecord, args: unknown): PiRpcRecord | undefined`（或由 `OmpToolProjector.onToolEnd` 直接一并返回 `extraFrames`）
- `countOmpDiffStats(diff: string): { readonly additions: number; readonly deletions: number }`（若仅内部使用则不导出！）

**导出纪律**：`countOmpDiffStats`、`parseGrepResults`、`parseFindResults`、`isOmpPlanPath`、`truncateString` 等模块内部 helper **不导出**，单测通过 `OmpToolProjector` 公共 API 覆盖全部路径。

### 3.2 通用协议帧契约（`OmpTranslator` → `PiAdapterV2`）

1. **`t3.tool_item_projection`**（通用、方言无关）：

   ```ts
   {
     type: "t3.tool_item_projection",
     phase: "start" | "update" | "end",
     toolCallId: string,
     parentToolCallId?: string,
     toolName: string,
     isError: boolean,
     item:
       | {
           kind: "file_change";
           title: string;
           fileName: string;
           additions?: number;
           deletions?: number;
           diffStr?: string;
           oldStr?: string;
           newStr?: string;
           changes?: ReadonlyArray<{ operation: string; path: string; oldPath?: string }>;
           diagnosticsSummary?: string;
         }
       | {
           kind: "file_search";
           title: string;
           pattern?: string;
           results?: ReadonlyArray<{ fileName: string; line?: number; column?: number; preview?: string }>;
         }
       | {
           kind: "web_search";
           title: string;
           patterns?: ReadonlyArray<string>;
           results?: ReadonlyArray<{ title?: string; url?: string; snippet?: string }>;
         }
       | {
           kind: "command_execution";
           title: string;
           input: string;
           output?: string;
           exitCode?: number;
           monitor?: boolean;
         }
       | {
           kind: "dynamic_tool";
           title: string;
           toolName: string;
           input: unknown;
           output?: unknown;
           viewedImagePath?: string;
         }
   }
   ```
   - `PiAdapterV2` 收到 `t3.tool_item_projection` 后：
     - 同样遵循 `endedToolCallIds` 终态守卫；
     - `emitItemNode(turn, toolCallId, "tool_call", status, startedAt, completed ? emittedAt : null, parentToolCallId)`；
     - 按 `item.kind` 发射标准 `turn_item.updated`（`file_change` / `file_search` / `web_search` / `command_execution` / `dynamic_tool`），完全复用 `baseItemFields`、`status`、`completedAt`！
     - 注意：`bash` 的 `update` 增量输出帧仍保持走原有 `tool_execution_update` → `emitCommandOutputDelta`，仅在 `start`/`end` 当 `args.i` 或 `async` 存在时附带规范化标题与字段，确保实时流式终端输出零退化！
   - 注意：`file_change` 若带有 LSP `diagnostics`（如 `write` 后的 `details.diagnostics`），因为 `file_change` 契约不含 `diagnostics` 字段，可将精炼的诊断摘要附加到 `title` 后或把完整结构化诊断保留在 `ompDiagnostics`？（决策：契约零修改前提下，`write` 带 `diagnostics` 且 `status === "completed"` 时，若未失败则把精炼诊断列表附加为独立 `system_notice(level: "warning")` 或保留在 `diffStr` 尾注？等等——附加到 `diffStr` 会污染 Diff 视图！更好的零契约方案：仅当 `write`/`edit` 返回非空 `details.diagnostics.messages` 且含 error/warning 时，额外发射一条轻量 `t3.tool_diagnostics_notice` 或标准 `extension_ui_request(method: "notify", notifyType: "warning")`？不，notify 是全局 toast 会打扰用户；而在 `file_change` 中，`changes[].fileType` 是可选字符串字段不合适，最干净的方式是：在 `OmpToolProjector` 中当 `write`/`edit` 返回非空 `details.diagnostics.messages` 时，发射一条紧随其后的精简 `dynamic_tool(toolName: "lsp_diagnostics", title: "LSP: 1 error(s)", input: { path, server }, output: { structuredContent: { ompDiagnostics: { server, summary, messages } } })` — 既零污染 `diffStr`、零契约破坏、又能让 Wave 2A 把它渲染成紧贴修改行的精致 LSP 诊断微标，且在 Wave 1A 独立存在时也完全清晰可读！）

2. **`t3.proposed_plan_update`**（通用、方言无关）：

   ```ts
   {
     type: "t3.proposed_plan_update",
     markdown: string,
     sourcePath?: string,
   }
   ```
   - `PiAdapterV2` 收到 `t3.proposed_plan_update` 后，仿照 `t3.todo_list_update` 分配/复用 `turn.proposedPlanId`，发射：
     - `plan.updated`（`kind: "proposed_plan"`, `status: "active"`, `markdown`）
     - `node.updated`（`kind: "proposed_plan"`, `status: "completed"`）
     - `turn_item.updated`（`type: "proposed_plan"`, `planId`, `markdown`, `streaming: false`）
   - `pendingWake` 缓冲放行列表同步加入 `t3.tool_item_projection` 与 `t3.proposed_plan_update`。

3. **冗余壳工具抑制策略（`todo` / `task` / `ask`）**：
   - `todo` / `todo_write`：
     - `start` / `update`：若 `args.op !== "view"`，暂不透传给 `PiAdapterV2`（记录到 `OmpToolProjector`）。
     - `end`：若 `projectOmpTodoWrite(frame)` 返回有效 `t3.todo_list_update`（即非错误、非 `view`、有效 `phases`），则**仅发出 `t3.todo_list_update`**，抑制裸 `tool_execution_end(todo)`；否则（失败、`op === "view"` 或无效载荷）发射完整 `tool_execution_end` 保证错误和 `view` 可见！
   - `task`：
     - `start` / `update`：暂不透传裸 `task` 给 `PiAdapterV2`（子代理本身会通过 `subagent_lifecycle` / `subagent_progress` 立即生成原生 `subagent` 卡片；注意若旧版 OMP 未开启订阅，则在 `end` 时由 `fromTaskResult` 生成卡片）。
     - `end`：若 `!isError` 且（本 `toolCallId` 已通过订阅或 `fromTaskResult` 产出至少 1 个 subagent，或 `details.async` 启动了后台任务），则**仅发出 `subagents.fromTaskResult(frame)`**，抑制裸 `task` `dynamic_tool`；若 `isError` 或零子代理产出，则回落透传 `tool_execution_end`！
   - `ask`：
     - `start` / `update`：若会话已收到 `ready` 且启用了 `ask_dialog`，暂缓透传裸 `ask`；
     - `end`：若 `!isError` 且该回合中确实处理过至少一次 `ask`/`form` 交互请求（`resolvedAskDialog`），则抑制裸 `tool_execution_end(ask)`（用户问答已由 `user_input_request` 完整记录）；若 `isError` 或未经过交互弹窗，则透传 `tool_execution_end`！

4. **富工具结构化透传（`read` / `eval` / `wait` / `bash` / `learn` / `manage_skill`）**：
   - 对 `read`、`eval`、`wait`、`learn`、`manage_skill`（仍保持 `dynamic_tool` 类型以便 Wave 1B & 2A 分类渲染），在 `t3.tool_item_projection`（`kind: "dynamic_tool"`）中：
     - `title`：优先使用清洗后的 `args.i`（单行裁剪 ≤ 120 字符），回落到工具名/语义标题；
     - `output`：保留原始文本 `content`（及图片块）的同时，在有界 `structuredContent` 中附带轻量规范化元对象：
       - `read` → `ompRead: { path, isDirectory?, finalUrl?, contentType?, totalLines?, fileSize?, truncated? }`
       - `eval` → `ompEval: { language?, title?, isError?, cells?: Array<{ index, title?, language?, code?, output?, status?, exitCode?, durationMs? }> }`（各字段严格长度上限裁剪）
       - `wait` → `ompWait: { waited?, interrupted?, jobs: Array<{ id?, type?, label?, status?, durationMs?, error? }> }`
       - `learn` / `manage_skill` → `ompSkillMeta: { action?, name?, skill? }`
   - 对 `bash`：若存在 `args.i` 或 `args.async` 或 `details.wallTimeMs`，在 `start` 和 `end` 使用 `t3.tool_item_projection(kind: "command_execution")` 填入 `title`（优先 `args.i` 或 `args.name`）、`input: command`、`exitCode`、`monitor: args.async === true ? true : undefined`；`update` 阶段继续走原生 `tool_execution_update` 以保持 `CommandOutputHub` 流式增量推送！
   - **关键检查**：`OmpReplayFixtures` 里现有 `omp_transcript.ndjson` 的既有工具调用不得破坏预期输出，若 `bash` 无 `args.i`/`async` 则保持 `title: "bash"` 与原生完全一致！

## 4. 验证与回归策略

- `packages/provider-omp/src/server/toolProjection.test.ts`：基于本机真实采样覆盖 `edit`（单文件/多文件 `perFileResults`/hashline diff 计数/错误）、`write`（普通文件 + `local://PLAN.md` + LSP `diagnostics`）、`grep`、`glob`、`find`、`web_search`、`bash`（含 `i` + `async` + `exitCode`）、`eval`、`wait`、`read`（`skill://` / `https://` / `isDirectory`）、`learn`、以及载荷裁剪边界。
- `packages/provider-omp/src/server/protocol.test.ts`：覆盖 `todo`/`task`/`ask` 成功去重、失败回落保真、`local://PLAN.md` 触发 `t3.proposed_plan_update`、`endedToolCalls` 迟到更新拦截。
- `packages/provider-pi/src/server/adapter.test.ts`：覆盖通用 `t3.tool_item_projection`（5 种 kind + 终态守卫）与 `t3.proposed_plan_update`（同轮复用 `planId`）。
- 孪生集成测试：`node fork/scripts/run-twins.mjs origin/lmx-lab`（涵盖 `OmpReplayFixtures` + `PiReplayFixtures`）。
