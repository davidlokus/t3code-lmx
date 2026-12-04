# Proposal: OMP 实时交互控制 Web UI 集成 (Wave 3)

## 背景与问题

Wave 1A/1B（后端富投影与虚拟 URI 语义）与 Wave 2A/2B（Web 富内容视觉展示与 10 个 OMP 19.4.3 加性 WS RPC 后端）均已完成并在当前分支零冲突合流。还差最后一环：将这些能力以克制、权限受控、非 OMP 线程零干扰的方式接入 Web 端交互界面。

## 变更目标

在 `apps/web/src/fork/{timeline,subagent}/` 内完成以下 4 项实时控制视图，并通过最小 `// fork:` 挂钩接入 `ChatView.tsx`、`ChatComposer.tsx` 与 `TimelineWorkEntryRow.tsx`：

1. **子代理过程回看与实时干预 (`NativeSubagentInspectorPane.tsx`)**：
   - 当 `agent.driver === "omp"` 且 `ompCapabilities.available` 时，增加 `Result` / `Process` 双页签（`Process` 拉取 `ompSubagentMessages` 展示归一化过程消息、折叠思考左轨、工具胶囊与手动刷新）。
   - 当子代理处于活跃态且用户持有 `AuthOrchestrationOperateScope` 时，提供行内 `Steer` 指令输入（`ompSteerSubagent`）与 `Cancel` 按钮（`ompCancelSubagent`）。
2. **交互式 TODO 勾选写回 (`TodoTimelineCard.tsx` + `ompLiveUi.logic.ts`)**：
   - 仅在最新 `todo_list` 卡片、活跃 OMP 会话支持 `setTodos` 且用户具备操作权限时，允许点击步骤图标切换完成状态，按阶段分组重建 `OmpTodoPhase[]` 并调用 `ompSetTodos`（带乐观更新与失败回滚 + Toast 提示）；非 OMP 或历史快照保持纯只读。
3. **长任务目标进度条 (`OmpGoalStrip.tsx`)**：
   - 通过最小 `// fork:` 挂钩挂载在 `ChatView.tsx` 的 `<ThreadTimeline>` 上方；非 OMP 线程直接返回 `null` 零查询零 DOM。
   - 存在活跃/暂停/超预算/已完成目标时展示紧凑单行进度条（状态胶囊、目标摘要、Token 预算条、耗时及受权限控制的 `Pause`/`Resume`/`Drop` 按钮）。
4. **旁路快问 `/btw` 浮层 (`OmpBtwControl.tsx`)**：
   - 通过最小 `// fork:` 挂钩挂载在 `ChatComposer.tsx` 底部工具栏（紧邻 `ComposerTelemetryControl`）；非 OMP 或不支持 `btw` 时返回 `null`。
   - 点击打开克制的单层 `<Popover>`（不嵌套 Popover），展示 `ompBtwHistory` 历史与追问列表、运行中取消按钮（`ompCancelBtw`）、复制答案按钮，以及受权限控制的提问/追问输入框（`ompAskBtw`）。

## 范围边界与合规约束

- **仅修改 `apps/web` 与文档账本**，严禁触碰 `packages/*`、`apps/server/*`、`apps/mobile/*`、`apps/web/src/components/ui/*`。
- 遵循全部前端规范：仅语义色令牌（零 `shadcn/no-raw-colors`）、零 `SparklesIcon`、零手动 `useMemo`/`useCallback`、零原生 `title=`、零持续重绘动画、零嵌套 `<Popover>`、Web 全量 10 语言 i18n 同步与 `knip` 清零。
- 客户端写操作均通过 `serverEnvironment.omp*` 命令调用并结合 `useEnvironmentScope(..., AuthOrchestrationOperateScope)` 门控（服务端仍为权威）。
