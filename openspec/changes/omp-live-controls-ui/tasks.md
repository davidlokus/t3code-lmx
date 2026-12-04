# Tasks: omp-live-controls-ui (Wave 3)

## 1. Author 实现任务（由交互式 `mcode` M4 · Effort xhigh 执行）

- [ ] 1.1 新建 `apps/web/src/fork/timeline/ompLiveUi.logic.ts` 与 `ompLiveUi.logic.test.ts`：实现交互式 TODO 状态切换与 `stepsToOmpTodoPhases` 阶段重建、Goal 预算占比/时长格式化、Subagent 过程消息分组与 `/btw` 话题辅助逻辑及全覆盖边界单测。
- [ ] 1.2 升级 `apps/web/src/fork/subagent/NativeSubagentInspectorPane.tsx` 与 `NativeSubagentInspectorPane.browser.test.tsx`：对活跃 OMP 原生子代理接入 `Result` / `Process` 双页签（消费 `ompSubagentMessages` + 刷新按钮 + 思考左轨）以及受权限控制的 `Steer` 输入条与 `Cancel` 按钮（`ompSteerSubagent` / `ompCancelSubagent`）。
- [ ] 1.3 升级 `apps/web/src/fork/timeline/TodoTimelineCard.tsx`（及 `TimelineWorkEntryRow.tsx`、`TodoTimelineCard.browser.test.tsx`）：支持可选 `onToggleStep` 回调、乐观切换与失败回滚，在最新活跃 OMP `todo_list` 且用户有操作权限时写回 `ompSetTodos`，非 OMP 与历史快照保持只读。
- [ ] 1.4 新建 `apps/web/src/fork/timeline/OmpGoalStrip.tsx`、`apps/web/src/fork/timeline/OmpBtwControl.tsx` 与 `apps/web/src/fork/timeline/OmpLiveControls.browser.test.tsx`；在 `ChatView.tsx` 与 `ChatComposer.tsx` 写入最小 `// fork:` 挂钩（严格仅对 OMP 线程查询与渲染，非 OMP 零渲染零额外 RPC）。
- [ ] 1.5 同步 Web 10 语言 i18n（`vp run i18n:generate` + 全量自然翻译 + `vp run i18n:check`），并跑通所有新建/修改测试、`vp fmt --check`、`vp lint`、`vp run --filter @t3tools/web typecheck`、`vp run knip:check`。

## 2. Coordinator 复核、破坏性证伪、文档账本与 Dogfood 收口

- [ ] 2.1 对 `git diff <plan-sha>` 执行异构只读评审（核对严格文件围栏、非 OMP 线程零额外 RPC、权限门控、无嵌套 Popover、语义 Token 与 React Compiler 合规）。
- [ ] 2.2 执行 `Broken by hand` 破坏性证伪（如破坏 `stepsToOmpTodoPhases` 切换或权限门控/乐观回滚逻辑，确认测试红灯后还原全绿）。
- [ ] 2.3 运行全量最终 Fork 门禁（`vp run check:changed origin/lmx-lab`、`node fork/scripts/run-twins.mjs origin/lmx-lab`、`vp test run packages/shared/src/forkIdentity.guard.test.ts`、`vp run i18n:check`、`vp run knip:check`）。
- [ ] 2.4 更新 `openspec/epics/omp-rich-presentation.md`、`FORK-LEDGER.md` 并审计 `LESSONS.md`，完成集成提交与收口报告。
