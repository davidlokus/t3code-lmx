# Proposal: omp-uri-tool-semantics

> 隶属 Epic [omp-rich-presentation](../epics/omp-rich-presentation.md)（Epic Charter 存放于 Wave 1A 分支，合流后共享）的 **Wave 1B**（L1+ `t3lab-light`），与 Wave 1A (`feat/omp-rich-projection`) 100% 独立并行、文件归属零重叠。

## Why

真实 OMP 会话的 `read` 是多态读取器，高频读取 `skill://`（686 次）、`https://`（611 次）、`artifact://`（130 次）、`xd://`（136 次）、`local://`（79 次）、`proc://`（31 次）、`help://`（29 次）、`memory://` / `viking://` 等 14+ 种虚拟 URI，以及目录（`isDirectory: true`）；同时 OMP 高频调用 `eval`（934 次）、`wait`（357 次）、`learn`/`manage_skill`（21 次）并在工具参数里普遍附带人类可读的 `args.i` 意图字段。目前存在三个突出体验问题：

1. `apps/web/src/filePathDisplay.ts` 的 `formatWorkspaceRelativePath` 未识别 URI Scheme，导致所有 `skill://`、`https://`、`local://` 被错误拼上工作区目录名（如 `已读取 liamx/skill://agents/openviking-memory`、`已读取 liamx/https://github.com/...`）。
2. 所有虚拟 URI 读取被统一归入 `read`（「已读取 N 个文件」+ 眼睛图标），所有 `eval`/`wait`/`learn`/记忆工具全被归入 `other`（「已执行 N 项其他操作」）。
3. 工具标题与摘要未消费 `args.i` 意图字段及 `ompRead`/`ompEval`/`ompWait` 结构化语义，为 Wave 2A 的精致卡片渲染缺少稳定的纯函数语义层。

## What Changes

- **新增 `@t3tools/shared/ompUri`（`packages/shared/src/ompUri.ts` + `ompUri.test.ts` + `packages/shared/package.json` 子路径导出）**：
  - `hasUriScheme(value: string): boolean`：识别合法 URI Scheme（`^[a-z][a-z0-9+.-]*://`，且排除 Windows 盘符路径 `C:\...`）。
  - `parseOmpUri(value: string): ParsedOmpUri | null`：解析 OMP 14+ 虚拟 URI Scheme，归类为 `skill`（`skill://`）、`web`（`https://` / `http://`）、`plan`（`local://PLAN.md`、`local://*_PLAN.md`、`local://*-plan.md`）、`local`（其他 `local://`）、`artifact`（`artifact://`、`out://`）、`remote`（`xd://`、`ssh://`）、`memory`（`memory://`、`viking://`）、`process`（`proc://`）、`vcs`（`git://`、`history://`）、`agent`（`agent://`）、`docs`（`help://`、`cfg://`、`omp://`），并输出干净的短显示名 `displayLabel`（如 `skill://agents/openviking-memory` → `openviking-memory`；`https://github.com/hindsightai/hindsight` → `github.com/hindsightai/hindsight`；`local://PLAN.md` → `PLAN.md`）与原始 scheme。
  - `classifyOmpSpecialTool(toolName, input?, output?): OmpSpecialToolKind | null`：识别 `eval` → `"code-eval"`、`wait` → `"bg-wait"`、`learn` / `manage_skill` / `retain` / `recall` / `reflect` / `memory_edit` / `context_notes` → `"memory"`、`lsp_diagnostics` → `"diagnostics"`、以及 `read` 目录（`output.structuredContent.ompRead.isDirectory === true`）→ `"dir-read"`。
  - `extractToolIntent(input: unknown): string | undefined`：安全提取单行裁剪后的 `args.i`（或 `eval` 的 `args.title`）意图文本（≤ 120 字符，过滤空白与多行噪音）。
- **修复 `apps/web/src/filePathDisplay.ts`（+ `filePathDisplay.test.ts`）**：
  - 在 `formatWorkspaceRelativePath` 入口检测 `hasUriScheme(pathWithPosition)`：命中 URI Scheme 时原样保留（不拆分 `:line` 误伤 `https://`、不拼工作区前缀 `liamx/`）。
- **增强 `packages/shared/src/toolActivity.ts` & `toolActivityCopy.ts`（+ 单测）**：
  - `describeDynamicToolTitle` / `dynamicToolTitle` 支持 OMP `eval`（优先 `title` / `i`，回落 `Run Python` / `Run JavaScript` / `Run code`）、`wait`（优先 `i`，回落 `Wait for background jobs`）、`learn`/`manage_skill`/记忆工具（优先 `i` 或语义名）、以及带 OMP 虚拟 URI 的 `read`（如 `Loaded skill openviking-memory`、`Fetched github.com/...`、`Browsed <dir>`、`Read session doc PLAN.md`）。
  - 注意守住 `docs/internals/14_i18n.md`：服务端可导入的 `toolActivity.ts` 保持纯英文，可翻译文案放 `toolActivityCopy.ts`（`msg` from `gt-i18n`）。
- **增强 `packages/client-runtime/src/work-log/presentation.ts`（+ `presentation.test.ts`）与 Web/Mobile 穷尽图标映射**：
  - `ToolGroupAction` 新增 6 个精准语义动作：`"skill-load"`、`"web-fetch"`、`"dir-read"`、`"code-eval"`、`"bg-wait"`、`"memory"`，并给出准确的复数摘要文案（`Loaded N skills`、`Fetched N pages`、`Browsed N directories`、`Ran N scripts`、`Waited on N jobs`、`Updated memory N times` 等），不再全部混入 `Read N files` 或 `Used N tools`。
  - 穷尽更新 Web 端 [TimelineWorkEntryRow.logic.ts](file:///Users/liamx/github/fork/t3code-lmx/apps/web/src/components/chat/TimelineWorkEntryRow.logic.ts) + [TimelineToolActivityIcon.tsx](file:///Users/liamx/github/fork/t3code-lmx/apps/web/src/components/chat/TimelineToolActivityIcon.tsx)（补充所需 Lucide 图标，如 `sparkles`、`folder`、`clock`、`bookmark`）以及 Mobile 端 [thread-work-log.tsx](file:///Users/liamx/github/fork/t3code-lmx/apps/mobile/src/features/threads/thread-work-log.tsx) 的 `toolGroupSummarySymbolName` 穷尽 switch。
- **Wave 1 唯一 i18n 写者**：在 `apps/web` 与 `apps/mobile` 运行 `vp run i18n:generate`，并手工补齐全部语言目录的翻译，通过 `vp run i18n:check`。

## Payload Truth Table（采样自 100 条本机 OMP 真实会话）

| 来源 / 工具                                                                                                                                                    | 实测真实路径 / 参数                                                                      | 期望语义分类与短标签                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `read` (`skill://`, 686 次)                                                                                                                                    | `path: "skill://agents/openviking-memory"`                                               | `action: "skill-load"`, `kind: "skill"`, `displayLabel: "openviking-memory"`, 绝不拼 `liamx/`                           |
| `read` (`https://`, 611 次)                                                                                                                                    | `path: "https://github.com/hindsightai/hindsight"`（`ompRead.finalUrl` 可选）            | `action: "web-fetch"`, `kind: "web"`, `displayLabel: "github.com/hindsightai/hindsight"`, 绝不拼 `liamx/`               |
| `read` (目录)                                                                                                                                                  | `path: "/Users/liamx/.../runtime"`, `output.structuredContent.ompRead.isDirectory: true` | `action: "dir-read"`, 短路径 + 目录图标                                                                                 |
| `read` (`local://` / `artifact://` / `xd://` / `proc://` / `memory://` / `viking://` / `help://` / `git://` / `history://` / `cfg://` / `omp://` / `agent://`) | 对应 URI 路径                                                                            | `hasUriScheme === true`，绝不拼工作区前缀；`memory://`/`viking://` 归 `memory`，其余给出清晰短标签                      |
| `eval`（934 次）                                                                                                                                               | `args: { language: "python", code, title?: "Extracting ...", i?: ... }`                  | `action: "code-eval"`, 图标 `code`, 标题优先 `title`/`i`                                                                |
| `wait`（357 次）                                                                                                                                               | `args: { i?: "等待实现或阻塞回报" }`, `ompWait.jobs`                                     | `action: "bg-wait"`, 图标 `clock`, 标题优先 `i`                                                                         |
| `learn` / `manage_skill` / `retain` / `recall` / `reflect` / `memory_edit`                                                                                     | `args: { i?, memory?, skill? }`                                                          | `action: "memory"`, 图标 `bookmark`                                                                                     |
| 上游对照组（Claude `Read`/`Skill`、Codex、Pi 普通文件）                                                                                                        | `path: "/repo/src/a.ts"`、`path: "src/a.ts:12"`、`C:\repo\a.ts`、`toolName: "Skill"`     | 普通相对/绝对/Windows 路径行为 100% 不变；Claude `Skill` 仍保留原有行为（或平滑归入 `skill-load` 且不破坏既有单测断言） |

## 4-Quadrant Defense Matrix

| 象限                                                    | 防御策略与测试断言                                                                                                                                                        |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. 旧服 / 历史记录缺失 `ompRead`/`ompEval` 增强字段** | 仅凭 `input.path` 的 URI Scheme 和 `toolName` 即可正确分类与格式化，不依赖服务端必须返回 `structuredContent.ompRead`                                                      |
| **2. 异常路径 / 含冒号行号 / Windows 盘符**             | `hasUriScheme` 严格要求 `://`（单字母盘符 `C:\foo`、`foo.ts:12:4` 绝不误判为 URI）；`parseOmpUri` 对畸形 URL（如 `https://` 空 host）安全降级不抛异常                     |
| **3. 跨端穷尽类型与导出纪律**                           | `ToolGroupAction` / `ToolGroupSummaryKind` 在 Web 与 Mobile 均保持穷尽 switch 零 TS 报错；`@t3tools/shared/ompUri` 仅导出被生产代码实际消费的符号，过 `vp run knip:check` |
| **4. 既有单测与 i18n 一致性**                           | 不改动普通文件读取/Claude `Skill` 的既有英文文案与测试断言；所有新增 `msg` 均走 `gt-i18n` 并补全 Web/Mobile 全量 locale 翻译通过 `vp run i18n:check`                      |

## Assumptions

- `Claude` 的 `Skill` 工具继续保留其原有 `Skill: <name>` 文案和现有单测断言，仅 OMP `read` 的 `skill://` URI 使用新 `skill-load` 动作（不破坏任何既有上游测试）。
- `apps/web/src/components/chat/TimelineWorkEntryRow.tsx` 等大组件视觉卡片改造留给 Wave 2A，本 Wave 只做纯语义层、路径修复、分组摘要、图标穷尽映射与翻译目录。

## Out of Scope

- 不修改 `packages/provider-omp`、`packages/provider-pi`、`packages/contracts`、`apps/server`（归属 Wave 1A / 2B）。
- 不新建 `apps/web/src/fork/timeline/**` React 卡片组件（归属 Wave 2A）。

## 上游同步冲突面

- **新增独立文件**：
  - `openspec/changes/omp-uri-tool-semantics/**`
  - `packages/shared/src/ompUri.ts`
  - `packages/shared/src/ompUri.test.ts`
- **上游文件最小改动（均带 `// fork:` 注释）**：
  - `packages/shared/package.json`（新增 `./ompUri` export）
  - `packages/shared/src/toolActivity.ts`、`packages/shared/src/toolActivityCopy.ts`（+ tests）
  - `packages/client-runtime/src/work-log/presentation.ts`（+ test）
  - `apps/web/src/filePathDisplay.ts`（+ test）
  - `apps/web/src/components/chat/TimelineWorkEntryRow.logic.ts`、`apps/web/src/components/chat/TimelineToolActivityIcon.tsx`
  - `apps/mobile/src/features/threads/thread-work-log.tsx`
  - `apps/web/src/i18n/translations/*.json`、`apps/mobile/src/i18n/translations/*.json`

## Surface Matrix

| Surface   | Applies? | Decision                                                                                   |
| --------- | -------- | ------------------------------------------------------------------------------------------ |
| Web       | Yes      | 修复 `filePathDisplay.ts` URI 误拼前缀，同步新 `ToolGroupAction` 图标与摘要文案            |
| Desktop   | Yes      | 自动继承 Web 改动                                                                          |
| Mobile    | Yes      | 同步 `thread-work-log.tsx` 穷尽 `toolGroupSummarySymbolName` 与移动端翻译目录              |
| Server    | N/A      | 不修改服务端运行时；`packages/shared` 保持 server-safe（英文不引入 React）                 |
| Contracts | N/A      | 零契约修改                                                                                 |
| Providers | N/A      | 零 Provider 适配器代码改动                                                                 |
| i18n      | Yes      | Wave 1 唯一 i18n 写者；更新 `apps/web` 与 `apps/mobile` 全量翻译并通过 `vp run i18n:check` |
