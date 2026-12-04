# Proposal: OMP 时间线与富内容展示精致化 (Wave 2A)

## 背景与问题

在 `T3 Lab (Extend)` 中运行 `omp`（oh-my-pi）时，即便后端投影（Wave 1A）与虚拟 URI/工具语义层（Wave 1B）已提供结构化数据，Web 时间线 UI 仍存在以下可读性与视觉层次短板：

1. **TODO 渲染简陋**：`V2ItemInspector.tsx` 将 `todo_list` 渲染为原始等宽 `<pre>`（`◉`/`○` 字符列表），缺少进度条、阶段分组、状态色彩区分以及「最新快照自动展开、历史快照折叠」的层级收敛。
2. **Thinking / Reasoning 区分度弱**：折叠态难以快速扫读 OMP 推理首行加粗标题（`**...**`），展开态直接用 `text-foreground` 渲染，容易与最终 Assistant 正文混淆。
3. **Plan 卡片缺少结构导航与状态**：`ProposedPlanTimelineRow` 未向 `ProposedPlanCard` 传递 `status`（草稿/生效/已完成/已取代），长计划缺少章节统计、折叠式目录（TOC）及关联 TODO 进度提示。
4. **Subagent 卡片信息密度低且浪费已采集指标**：`SubagentTimelineLink` 仍是无边框扁平行，未拆分 Title 与 Role 胶囊，且 `OrchestrationV2Subagent.usage`（`toolUses`、`totalTokens`、`costUsd`、`contextTokens/contextWindow`）已落库却在单卡、分组头与 `NativeSubagentInspectorPane` 中完全未展示。
5. **OMP 专属工具缺少专用视图**：连续读取 `skill://` 仍垂直刷屏；`https://` 读取行不可直接点击跳转；工具行未优先展示 OMP `args.i` 意图说明；`eval` 代码执行、`wait` 后台任务、`lsp_diagnostics` 诊断与 `ask` 问答决策仍以普通键值/纯文本展示；缺少失败退出码 `exit N` 胶囊、慢操作（`>= 5s`）耗时标签，以及压缩/切模型分割线的精致度升级。

## 变更目标

本变更（Epic `omp-rich-presentation` Wave 2A）完全在 `apps/web` 内完成一套克制、高信息密度、Linear/Vercel 风格的富内容时间线 UI 体系，严格复用语义色彩令牌与 Fork 隔离目录（`apps/web/src/fork/timeline/` 与 `apps/web/src/fork/subagent/`），在原有上游组件中仅保留最小 `// fork:` 挂钩。

## 范围边界

### 包含

- 新增 `apps/web/src/fork/timeline/` 纯逻辑解析器与组件（`TodoTimelineCard`、`ReasoningTimelineView`、`OmpSkillClusterRow`、`OmpEvalNotebookCard`、`OmpWaitJobsCard`、`OmpDiagnosticsCard`、`QuestionAnswerCard`、`SubagentMetricsStrip`、`PlanBlueprintHeader` 等）及配套单测/浏览器测试。
- 最小 `// fork:` 挂钩接入 `TimelineWorkEntryRow.tsx`、`TimelineWorkGroupRows.tsx`、`V2ItemInspector.tsx`、`V2LifecycleRow.tsx`、`TimelineV2EventRow.tsx`、`ProposedPlanCard.tsx`、`TimelineAssistantRows.tsx`、`MessagesTimeline.tsx`、`MessagesTimeline.logic.ts` 与 `apps/web/src/fork/subagent/NativeSubagentInspectorPane.tsx`。
- Web 全量 10 语言 i18n 同步（`apps/web/src/i18n/translations/*.json`）。

### 不包含

- 不修改 `packages/contracts`、`packages/shared`、`packages/provider-*`、`apps/server`、`apps/mobile`。
- 不引入需要 Wave 2B 后端 RPC 的实时交互控制按钮（如 Steer/Cancel Subagent、点击勾选 TODO、`goal`/`btw` 交互，均在 Wave 3 接入）。
- 不修改 `apps/web/src/components/ui/*` 底层原语组件样式。

## 风险与对策

- **样式与 Lint 门禁**：严格禁绝原始 Tailwind 调色板（`shadcn/no-raw-colors`）、`SparklesIcon`（`t3code/no-sparkles-icon`）、手动 `useMemo`/`useCallback`（`t3code/no-manual-memo`）、原生 `title=`（`t3code/no-native-title-tooltip`）和重绘动画循环。
- **跨 Wave 解耦**：Wave 2A 基于 Wave 1B 堆叠，不依赖 Wave 1A 代码编译；所有 `structuredContent` 载荷（`ompRead`/`ompEval`/`ompWait`/`ompDiagnostics`/`ompSkillMeta`）均做防御性解析，缺失时平滑降级到通用视图。
- **现有交互回归**：保持 ThreadFind 全文搜索高亮/折叠展开、Citation 引用定位、LegendList 虚拟滚动锚定及无障碍 `aria-*` 契约完整无损。
