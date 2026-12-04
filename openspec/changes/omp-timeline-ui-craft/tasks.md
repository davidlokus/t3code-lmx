# Tasks: omp-timeline-ui-craft (Wave 2A)

## 1. Author 实现任务（由交互式 `mcode` M4 · Effort xhigh 执行）

- [ ] 1.1 新建 `apps/web/src/fork/timeline/ompPayloads.ts` 与 `ompPayloads.test.ts`：实现全部防御性载荷解析与辅助逻辑（`ompRead` / `ompEval` / `ompWait` / `ompDiagnostics` / `ompSkillMeta`、安全 `https://` URL 解析、连续 `skill://` 分组切分、`extractReasoningHeadline`、`parseTodoPhasePrefix`、`parsePlanStructure`、`splitSubagentTitleRole`、`formatSubagentUsageMetrics`、`aggregateSubagentUsage`、`formatSlowToolDuration`、`computeCompactionReductionPct`），并补齐边界单测。
- [ ] 1.2 新建 `TodoTimelineCard.tsx`（含 `TodoStepList`）与 `TodoTimelineCard.browser.test.tsx`，接入 `V2ItemInspector.tsx`（清除 `<pre>`）、`TimelineWorkEntryRow.tsx`、`MessagesTimeline.logic.ts`（标记最新 `todo_list` 自动展开，历史快照折叠）。
- [ ] 1.3 新建 `ReasoningTimelineView.tsx` 与 `PlanBlueprintHeader.tsx`，接入 `TimelineWorkEntryRow.tsx`、`V2ItemInspector.tsx`、`ProposedPlanCard.tsx`（含状态胶囊、统计条、关联 TODO 进度、折叠 TOC）与 `TimelineAssistantRows.tsx`，补充/更新 `ProposedPlanCard.browser.test.tsx`。
- [ ] 1.4 新建 `SubagentMetricsStrip.tsx`，升级 `V2LifecycleRow.tsx`（`SubagentTimelineLink` 边框卡片 + Title/Role/Model 分离 + 用量条；`ModelSwitchRow` 图标）、`TimelineV2EventRow.tsx`（`V2SubagentGroup` 聚合用量）与 `apps/web/src/fork/subagent/NativeSubagentInspectorPane.tsx`（头部指标条），更新对应 `.browser.test.tsx`。
- [ ] 1.5 新建 `OmpSkillClusterRow.tsx`、`OmpToolCards.tsx`（`OmpEvalNotebookCard`、`OmpWaitJobsCard`、`OmpDiagnosticsCard`）、`QuestionAnswerCard.tsx` 与 `OmpToolCards.browser.test.tsx`；最小 `// fork:` 挂钩接入 `TimelineWorkGroupRows.tsx`（连续 `skill://` 聚类）、`TimelineWorkEntryRow.tsx`（可点击安全 `https://`、诊断胶囊、`QuestionAnswerCard`、`exit N` 胶囊、慢操作 `>= 5s` 耗时标签）、`V2ItemInspector.tsx`（eval/wait/diagnostics 卡片）、`MessagesTimeline.logic.ts`（Intent-first 标签 + 单测）与 `MessagesTimeline.tsx`（压缩分割线胶囊与缩减比例）。
- [ ] 1.6 同步 Web 10 语言翻译：运行 `vp run i18n:generate`，为 `apps/web/src/i18n/translations/*.json` 中所有新增词条写入准确自然的多语言翻译，运行 `vp run i18n:check` 验证通过。
- [ ] 1.7 运行测试、格式、lint、类型检查与 knip 验收：`vp fmt --check`、`vp lint`、`vp run typecheck`、`vp run knip:check`、`vp run i18n:check` 以及全部新建/修改的 unit & browser 测试。

## 2. Coordinator 复核、破坏性证伪与门禁收口

- [ ] 2.1 对 `git diff <plan-sha>` 执行异构只读代码评审（核对文件围栏、语义 Token、React Compiler、无 `SparklesIcon`/原生 `title=`/持续重绘动画、无非 OMP 回归）。
- [ ] 2.2 执行 `Broken by hand` 破坏性证伪（如破坏 `TodoTimelineCard` 最新展开或 `OmpEvalNotebookCard` / `SubagentMetricsStrip` 守卫逻辑，确认单测/浏览器测试红灯后再还原全绿）。
- [ ] 2.3 运行全量 Fork 门禁：`vp run check:changed origin/lmx-lab`、`node fork/scripts/run-twins.mjs origin/lmx-lab`、`vp test run packages/shared/src/forkIdentity.guard.test.ts`、`vp run i18n:check`、`vp run knip:check`，提交本 Wave 成果并带三段式验收证据。
