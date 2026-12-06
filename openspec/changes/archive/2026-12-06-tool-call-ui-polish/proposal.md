# Proposal: 通用工具调用展示与 OpenViking 专属卡片精致化 (`tool-call-ui-polish`)

## Why

Wave 2A（`omp-timeline-ui-craft`）已将 OMP 专属卡片（TODO、Reasoning、Plan、Subagent、`eval`/`wait`/`lsp_diagnostics`）统一到克制的卡片视觉体系，但占时间线绝大多数篇幅的**通用工具调用**（`command_execution`、`dynamic_tool`、`file_read`、`file_search`、`web_search`、`file_change`）仍停留在无容器边界的裸 `<pre>` 与扁平列表，且工作组展开缺少父子层级左轨；同时高频出现的 **OpenViking 记忆工具**（OMP 内经 `bash` 桥接、其他 Provider 经 MCP 调用）暴露出终端图标错位、长 URI 刷屏、Markdown 原样吐出、英文协议样板与 `URI guard` 噪音污染正文等问题，以及 OMP `read` 的 `1:` 行号前缀未剥离。本次在 Web 端与投影层一次性补齐这两块视觉与语义断层。

## What Changes

### 1. 通用工具调用展示升级（Unified Segmented Card + Hierarchy Rail）

- **一体化分段卡片壳（`apps/web/src/fork/timeline/ToolDetailCard.tsx`）**：
  - 统一 `rounded-lg border border-border/65 bg-card/45` 表面语言，内部以 `divide-y divide-border/55` 划分输入段（`COMMAND` / `INPUT` / `QUERY`）与输出段（`OUTPUT` / `RESULTS`），取代裸堆叠的 `<pre>`。
  - 输入段支持 `ShellCommandBlock` 语法高亮、紧凑双列 Key-Value 参数表（替代 `key value` 挤行）、可选一键复制（`Copy`）与限高滚动（`max-h-36`）；输出段支持行数/截断元信息、失败态轻底色（`bg-destructive/5` + `exit N` 徽标）、`Copy` 与限高滚动（`max-h-72`），实时流式 `CommandOutputPanel` 无缝嵌入输出段。
  - 覆盖 `command_execution`、通用 `dynamic_tool`、`file_search`、`web_search`、`file_change`（OMP 专属卡片维持既有渲染并共享同一表面令牌）。
- **工作组左轨与展开缩进（`WorkLog.tsx`、`TimelineWorkGroupRows.tsx`、`TimelineWorkEntryRow.tsx`）**：
  - `ExpandedWorkGroupEntries` 增加轻微左缩进与低对比 1px 纵向引导轨（对齐组头图标轴，无外框重卡片），明确工作组父子归属。
  - `WorkLogDetails kind="panel"` 对齐行文本列（`ms-6`），消除展开卡片顶回最左的错位；可展开行头增加轻悬浮反馈（`hover:bg-muted/40`）。
  - 单行工具条做动作动词（`text-muted-foreground`）与核心目标（`text-foreground/85`）的轻分层；长裸命令展开时弱化标题重影。
- **`FileReadResult` 视觉统一与 OMP 行号剥离修复**：
  - 在 `packages/client-runtime/src/work-log/itemDetail.ts` 的 `fileReadExcerpt` 中，支持剥离 OMP/Pi `read` 的可选首行 `[path#HASH]`、逐行 `N:` 前缀以及末尾 `[Showing lines A-B of C. Use :X- to continue...]` 提示，使行号进入独立 gutter 并补齐 `L1-N` 范围。
  - 统一 `FileToolResult.tsx` / `FileReadResult.tsx` 表面 token（`rounded-lg border-border/65 bg-card/45`），顶栏增加低对比复制按钮，并对 `git://` 等 Markdown 虚拟资源正确识别高亮语言。

### 2. OpenViking 专属识别与结构化卡片（OMP + MCP 全 Provider 兼容）

- **OMP 服务端投影增强（`packages/provider-omp/src/server/toolProjection.ts`）**：
  - 当 `bash` 的 `details.toolCommands` 非空且**全部**为 `openviking_*` 工具时，将其投影为 `dynamic_tool`（`toolName` 为主操作或 `openviking_batch`），在 `output.structuredContent.openviking` 中携带结构化 `ops[]`（`tool`、`mode`、`exitCode`、`args`），使其在时间线中归类为 `memory` 语义动作而不再混入「运行了 N 条命令」；混合普通 shell 命令的 `bash` 保持 `command_execution` 原样不误伤。
- **跨 Provider 前端识别与解析器（`apps/web/src/fork/timeline/openvikingPayloads.ts`）**：
  - 统一解析三类来源：(a) OMP 新会话 `structuredContent.openviking`；(b) Claude/Codex/Antigravity/OpenCode 直连 MCP `dynamic_tool`（`toolSource.key === "mcp:openviking"` 或 `toolName` 匹配 `^(?:mcp__)?openviking[_:/].*`）；(c) **历史 `command_execution`**（命令行仅含 `openviking_*` 桥接命令，使旧对话无需重跑即可美化）。
  - 在 `packages/shared/src/ompUri.ts` 将 `openviking_*` 纳入 `memory` 语义分类，在 `TimelineWorkEntryRow` 折叠行渲染记忆图标、紧凑中文语义标签（如 `已读取 3 篇记忆`、`已检索记忆`、`已核对规则`、`已写入记忆`、`查看 OpenViking 用法`）与去前缀短 URI 胶囊。
- **OpenViking 专属展开卡片（`apps/web/src/fork/timeline/OpenVikingToolCard.tsx`）**：
  - **`read` 记忆读取卡**：按 `=== viking://... ===` 分段，顶部显示短名 + 类别胶囊（hover 见完整 URI），正文用 `ChatMarkdown` 次级字号（`text-xs`）渲染每篇文档。
  - **`find` / `search` 检索命中卡**：顶栏显示 `QUERY` + 可选 `target_uri` + 命中数；正文解析 `- [memory 93%] viking://... tags=[...]` 为结构化列表（左侧 `tabular-nums` 相关度徽标、短标题、tag 胶囊、2 行摘要可展开）。
  - **`rule_search` 规则核对卡**：顶栏显示 `task_context` 摘要；正文隐藏重复的英文 `Application protocol:` 样板为可折叠开关，直接展示命中的规则条目或安静的空命中提示。
  - **`remember` 记忆写入卡**：正文直接可读呈现 `messages[].content`，底栏展示紧凑回执（session/task_id）。
  - **噪音收纳与 Fail-open**：末尾 `[OpenViking memory plugin] URI guard: ...` 自动收敛为底栏可展开提示；`{{ov_privacy:...}}` 在可读视图渲染为低调脱敏胶囊（复制保持原文无损）；提供右上角 `Raw` 视图切换，任何未知格式或报错自动降级到通用 `ToolDetailCard`。

## Assumptions

- 通用工具展开卡片采用「一体化单卡 + 内部分隔线」形态（与 Wave 2A 的 `OmpEvalNotebookCard` 保持一致），工作组展开采用「左轨细线 + 轻微缩进（无整组外框）」。
- 本次改动聚焦 Web 端（桌面 Electron 复用 Web UI）与共享解析/OMP 投影，不改 `packages/contracts` 线缆契约与移动端原生 UI。
- 所有新增文案接入 `gt`/`<T>`/`msg` 并完成全量 10 语言翻译；严禁引入持续 GPU 动画或修改 `apps/web/src/components/ui/*`。

## Out of Scope

- 不修改 `packages/contracts` 协议结构或数据库表结构。
- 不修改 `apps/mobile` / `apps/mobile-nitro` 原生渲染层（仅通过 `packages/shared` 与 `packages/client-runtime` 共享纯逻辑，保证移动端编译与测试零回归）。
- 不修改 `apps/web/src/components/ui/*` 原语（遵循 `shadcn/no-restyle`）。
- 不做桌面 DMG 自动发版（真机试装验收在实现与门禁通过后按需执行）。

## 上游同步冲突面

- **新增独立文件**：
  - `apps/web/src/fork/timeline/ToolDetailCard.tsx` & `ToolDetailCard.browser.test.tsx`
  - `apps/web/src/fork/timeline/openvikingPayloads.ts` & `openvikingPayloads.test.ts`
  - `apps/web/src/fork/timeline/OpenVikingToolCard.tsx` & `OpenVikingToolCard.browser.test.tsx`
- **上游文件最小 `// fork:` 钩子**：
  - `apps/web/src/components/chat/V2ItemInspector.tsx`（薄挂钩调用 `ToolDetailCard` 与 `OpenVikingToolCard`）
  - `apps/web/src/components/chat/WorkLog.tsx`（`WorkLogList` 左轨样式与 `WorkLogDetails kind="panel"` 对齐缩进 + 行头 hover 态）
  - `apps/web/src/components/chat/TimelineWorkEntryRow.tsx`（OpenViking 折叠行语义标题/图标/胶囊挂钩，复用既有 `// fork:` 区域）
  - `apps/web/src/components/chat/FileToolResult.tsx` & `FileReadResult.tsx`（表面 token 对齐与顶栏 Copy 按钮）
  - `apps/web/src/components/chat/useFileReadHighlighting.ts`（`git://` 等虚拟 Markdown URI 语言映射）
  - `packages/client-runtime/src/work-log/itemDetail.ts` & `itemDetail.test.ts`（OMP `read` 行号前缀与首尾元信息剥离）
  - `packages/shared/src/ompUri.ts` & `ompUri.test.ts`（`openviking_*` 纳入 `memory` 分类）
  - `packages/provider-omp/src/server/toolProjection.ts` & `toolProjection.test.ts`（纯 OpenViking `bash` via `details.toolCommands` 投影为结构化 `dynamic_tool`）
  - `apps/web/src/i18n/translations/*.json`（10 语言翻译）

## Payload Truth Table & 4-Quadrant Defense Matrix

### 1. Provider 真实载荷真值表（实测抽样自 `~/.omp/agent/sessions/**/*.jsonl`）

| Provider                                              | Endpoint / Source                          | Redacted observed fields & types                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Empty / `0` / error / edge behavior                                                                                                                                                         | Cadence                |
| ----------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `omp` (`bash` bridge)                                 | `toolResult` (`toolName: "bash"`)          | `details.toolCommands`: `Array<{ tool: string, mode: "execute" \| "help", exitCode: number, args?: Record<string, unknown>, tier?: string, inner?: { tool?: string, truncated?: boolean } }>`; `content[0].text` 为多行输出文本（`read` 以 `=== viking://... ===` 分段；`find`/`search` 以 `Found N item(s):` + `- [memory 93%] viking://... tags=[...]` 分条；`rule_search` 以 `# Applicable OpenViking Rules` + `Application protocol:` 开头；`remember` 返回 `Submitted N message(s)... (session ..., task_id=...)`）；末尾可能附带 4 行 `[OpenViking memory plugin] URI guard: ...`；文本中可能含 `{{ov_privacy:...}}` | 单个 `bash` 可串联多个 `toolCommands`（含 `mode: "help"`）；`isError: true` 或 `exitCode !== 0` 时需 fail-open 展示完整错误；`toolCommands` 混有非 `openviking_*` 命令时不投影为 OpenViking | 按工具调用触发，无轮询 |
| `omp` (`read`)                                        | `toolResult` (`toolName: "read"`)          | `args`: `{ path: string }`；`details`: `{ totalLines?: number, rowPrefixes?: true, contentType?: "text/markdown", truncation?: { truncated, totalLines, outputLines } }`；`content[0].text` 可选首行 `[README.md#E90D]` + 逐行 `1:<line>` + 可选尾行 `[Showing lines 1-300 of 992. Use :301- to continue...]`；`git://` 虚拟 URI 无首行 `[...]`，直接 `1:# Commit ...`                                                                                                                                                                                                                                                     | 空文件、`rowPrefixes` 缺失、无编号纯文本或超大文件（> `MAX_FILE_READ_LINES`）安全回退原行为                                                                                                 | 按工具调用触发         |
| `claude` / `codex` / `antigravity` / `opencode` (MCP) | `dynamic_tool` (`toolName` / `toolSource`) | `toolSource?.key === "mcp:openviking"` 或 `toolName` 形如 `openviking_read` / `mcp__openviking__find` / `openviking:search`；`input` 为结构化参数对象（`uris`/`uri`/`query`/`target_uri`/`task_context`/`messages`）；`output` 为 MCP content blocks 或纯文本                                                                                                                                                                                                                                                                                                                                                              | 旧会话或未提供 `toolSource` 时凭 `toolName` 识别；未知子工具或非标准输出降级到通用 `ToolDetailCard`                                                                                         | 按工具调用触发         |

### 2. 四象限防御矩阵

| Quadrant                                                          | Mandatory design & test assertion                                                                                                                                                                                                                          |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Legacy server / historical threads missing optional fields** | 旧会话里 OMP OpenViking 调用仍存为无 `structuredContent.openviking` 的 `command_execution`；前端解析器同时识别历史 `command_execution` 与 MCP `dynamic_tool`，不依赖服务端新增字段，旧会话无需重跑即可渲染，未知格式 fail-open 降级回通用 `ToolDetailCard` |
| **2. Streaming / async failure retains stable state**             | 流式 `command_execution`（`CommandOutputPanel`）保持自动吸底与无布局抖动；OpenViking 或通用工具 `isError` / 非零 `exitCode` 绝不隐藏错误文本或吞掉 `URI guard` 以外的任何正文；展开/折叠调用 `syncLayout()` 保持 `LegendList` 虚拟列表稳定                 |
| **3. Multi-provider isolation & non-regression**                  | 非 OpenViking 普通 `bash`、混合 `bash`（如 `openviking_find ... && git status`）严禁被误投影；Claude/Codex/Cursor/Pi/OpenCode 普通文件读取、搜索、diff 行为与 `OmpReplayFixtures` / `PiReplayFixtures` 保持兼容                                            |
| **4. Clean visual & export discipline**                           | 无持续重绘 CSS 动画、无原生 `title=`、无原始 Tailwind 色板、无 `SparklesIcon`、无未使用的生产导出（`knip:check` 0 issues）、全量 10 语言 `i18n:check` 0 缺失、React Compiler 全覆盖                                                                        |

## Surface Matrix

| Surface   | Status   | Notes                                                                                                 |
| --------- | -------- | ----------------------------------------------------------------------------------------------------- |
| Web       | Affected | 通用工具分段卡片、工作组左轨、FileRead 表面与 Copy、OpenViking 专属卡片与折叠行                       |
| Desktop   | Indirect | Electron 渲染层复用 `apps/web`，无主进程/打包配置改动                                                 |
| Mobile    | N/A      | 不改原生 UI；验证共享包 `packages/shared` 与 `packages/client-runtime` 零回归                         |
| Server    | N/A      | 无 RPC/数据库改动                                                                                     |
| Contracts | N/A      | 无契约变更                                                                                            |
| Providers | Affected | `packages/provider-omp` 投影纯 OpenViking `bash`（via `details.toolCommands`）为结构化 `dynamic_tool` |
| i18n      | Affected | `apps/web/src/i18n/translations/*.json` 全部 10 语言同步生成并翻译                                    |
