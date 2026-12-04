# Proposal: omp-rich-projection

## Why

抽样审计本机 100 个真实 `omp`（v19.4.3）会话（12,554 次工具调用）发现，`PiAdapterV2` 与 `OmpTranslator` 目前仅把 `bash` 映射为 `command_execution`、把带 `args.path` 的 `write` 映射为 `file_change`，其余高频 OMP 原生工具（`edit` 188 次、`grep` 704 次、`glob` 158 次、`find` 115 次、`web_search` 92 次、`local://PLAN.md` 计划写入）全部退化为裸 `dynamic_tool` 纯文本，导致 T3 已建好的 Diff 卡片、代码搜索结果树、网页外链结果卡与 `ProposedPlanCard` 均未生效；同时 `todo`、`task`、`ask` 成功完成后仍透传裸 `dynamic_tool` 帧，在时间线工具组摘要里制造冗余的「已执行 1 项其他操作」噪音，且各工具通用的 `args.i`（人类可读意图）、`write/edit` LSP 诊断、`wait` 任务摘要、`eval` 单元信息与 `read` 目录/终态 URL 等丰富元数据未被透传保留。

本变更属于 Epic [omp-rich-presentation](../../epics/omp-rich-presentation.md) 的 **Wave 1A**（L2 Full Spec），在**零 `packages/contracts` 破坏、零 `apps/web` / `i18n` 改动**的前提下，将 OMP 原生工具载荷无损投影为标准 V2 TurnItem / Plan 事件。

## What Changes

- **新增纯投影模块 `packages/provider-omp/src/server/toolProjection.ts`（含完备单测）**：
  - **`edit` → `file_change`**：支持 OMP hashline/patch 模式（`args: { input, i? }` + `details: { path, diff, perFileResults?, op?, firstChangedLine? }`），解析首文件路径、多文件 `changes[]`、`diffStr`、统计 `additions` / `deletions`，并安全兜底启动态与失败态。
  - **`grep` / `glob` / `find` → `file_search`**：将 `grep`（`args.pattern`、`details.fileMatches` / 文本命中行）、`glob`（`args.pattern`、`details.files`）、`find`（`args.query` / `args.i`、`details.hits[].rel` + `ranges[].start`/`snippet`）投影为带结构化 `results[]` 的 `file_search`。
  - **`web_search` → `web_search`**：将 `args.query` 与 `details.response.sources[]`（`title`、`url`、`snippet`）投影为原生 `web_search`。
  - **`local://PLAN.md`（及 `local://*_PLAN.md` / `local://*-plan.md`）→ `proposed_plan`**：当 OMP `write` 或 `edit` 成功写入计划文档且内容非空时，额外发出 `t3.proposed_plan_update` 投影为标准 `plan.updated(kind: "proposed_plan")` + `turn_item.updated(type: "proposed_plan")`，复用既有 `ProposedPlanCard`（诚实保持 `showInteractionModeToggle: false`）。
  - **富元数据保真与 `args.i` 意图透传**：保留 `bash`（`args.i`、`async`、`name`、`wallTimeMs`、`exitCode`）、`write`/`edit`（LSP `details.diagnostics`）、`read`（`isDirectory`、`finalUrl`、`contentType`、`totalLines`）、`eval`（`language`、`title`、`cells`、`isError`）、`wait`（`jobs[]`、`waited`）、`learn`/`manage_skill`（`skill`、`action`、`name`）等有界结构化信息供前端展示。
  - **冗余裸工具去重抑制**：对成功且非 `view` 且已投影为 `todo_list` 的 `todo`/`todo_write`、成功且已产生活跃/已追踪子代理的 `task`、以及成功经由 `extension_ui_request(ask/form)` 完成交互的 `ask`，通过通用协议抑制标记阻止重复生成裸 `dynamic_tool` 行；**任何失败（`isError: true`）或未产生结构化产物的调用永不抑制**。
- **更新 `packages/provider-omp/src/server/protocol.ts` 与 `orchestration.ts`**：
  - 在 `OmpTranslator` 中集成 `toolProjection.ts`（维护 `toolCallId -> { toolName, args }` 轻量追踪表并在上限淘汰），对可投影工具发出通用 `t3.tool_item_projection` 帧，对计划文件写入发出 `t3.proposed_plan_update`，对已投影的 `todo`/`task`/`ask` 执行去重保护。
  - 保留既有 `endedToolCalls` 跨回合墓碑与 `OmpSubagentTracker` 异步回填不变量。
- **最小通用 `// fork:` 钩子（`packages/provider-pi/src/server/adapter.ts`）**：
  - 仅新增 2 个完全方言无关的通用事件分支：`t3.tool_item_projection`（按规范化投影发出 `node.updated` + `turn_item.updated`）与 `t3.proposed_plan_update`（发出 `plan.updated(kind: "proposed_plan")` + `turn_item.updated(type: "proposed_plan")`），严禁向 `provider-pi` 塞入任何 OMP 工具名或解析逻辑。

## Assumptions

- 同一 `toolCallId` 在 `tool_execution_start` → `tool_execution_end` 期间保持稳定的 V2 `turnItem.type`（例如 OMP `edit` 从 `start` 即作为 `file_change` 发出，若 `args.input` 尚未含可解析路径则使用 `path` 兜底标题待 `end` 补全真实 `details.path`），避免投影存储中同一 itemId 跨类型覆盖。
- `todo`/`task`/`ask` 抑制仅在确认成功产生结构化替代项后抑制裸工具条目；由于 `start` 阶段尚未确定是否报错，采用“仅在 `start` 阶段延迟/跳过特定纯编排壳工具（`todo`/`ask`），若 `end` 失败或无结构化产物再回落发射完整 `dynamic_tool` 报错项”的策略，确保既无闪烁重复行又不丢任何错误。
- `bash` 在 `start`/`update` 阶段继续走原生 `command_execution` 流式输出通道，确保 `CommandOutputPanel` 实时流输出 100% 不退化，同时在 `title` / 元数据中透传 `args.i` 与 `async`/`wallTimeMs`。

## Out of Scope

- 不修改 `packages/contracts` 任何 Schema 定义。
- 不修改 `packages/shared`、`packages/client-runtime`、`apps/web`、`apps/mobile` 或任何 `i18n/translations/*.json`（分别归属 Wave 1B 与 Wave 2A）。
- 不接入 OMP 19.4.3 `get_subagent_messages` / `steer_subagent` / `cancel_subagent` / `set_todos` / `goal` 控制命令（归属 Wave 2B）。
- 不修改现有 `OmpSettings` 或启用 `showInteractionModeToggle`。

## 上游同步冲突面

- **新增独立文件（零上游冲突）**：
  - `openspec/epics/omp-rich-presentation.md`
  - `openspec/changes/omp-rich-projection/**`
  - `packages/provider-omp/src/server/toolProjection.ts`
  - `packages/provider-omp/src/server/toolProjection.test.ts`
- **Fork 自有包更新（低冲突）**：
  - `packages/provider-omp/src/server/protocol.ts`
  - `packages/provider-omp/src/server/protocol.test.ts`
  - `packages/provider-omp/src/server/orchestration.ts`
  - `packages/provider-omp/src/server/orchestration.test.ts`
- **上游文件最小 `// fork:` 钩子**：
  - `packages/provider-pi/src/server/adapter.ts`（仅 2 个通用 `t3.*` 帧处理分支 + `pendingWake` 放行，与既有 `t3.subagent_update` / `t3.todo_list_update` 同构）
  - `packages/provider-pi/src/server/adapter.test.ts`（新增通用钩子单测）

## Surface Matrix

| Surface   | Applies? | Decision                                                                                                                |
| --------- | -------- | ----------------------------------------------------------------------------------------------------------------------- |
| Web       | N/A      | 零代码改动；自动通过现有 `V2ItemInspector`、`FileSearchResults`、`WebSearchResultLink`、`ProposedPlanCard` 受益         |
| Desktop   | N/A      | 同 Web，随服务端投影自动受益                                                                                            |
| Mobile    | N/A      | 自动通过既有 V2 TurnItem 渲染受益                                                                                       |
| Server    | Yes      | `provider-omp` + 最小 `provider-pi` 通用钩子运行于服务端；须通过 `OmpReplayFixtures` 与 `PiReplayFixtures` 孪生集成测试 |
| Contracts | N/A      | 100% 复用既有 `OrchestrationV2TurnItem` / `OrchestrationV2PlanArtifact` Schema                                          |
| Providers | Yes      | 仅 `omp` 启用投影翻译；`pi` 与其他 Provider 零行为变化                                                                  |
| i18n      | N/A      | 零 UI 文案与翻译目录改动（遵循 Wave 1 单 i18n 写者规则，由 Wave 1B 独占）                                               |
