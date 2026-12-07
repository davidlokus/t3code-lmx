# Tasks: `agent-observability-ui`

## 1. OpenSpec 规划基线（Coordinator: `agy`）

- [x] 1.1 检查 Marked 参考 `0d4b4eb7-3299-575d-a1c4-0cf9cad9e9fc`、完成 `vp i` 并提交 OpenSpec 规划基线（`proposal.md` + `tasks.md`），记录 `PLAN_SHA` 供交叉审查 `git diff <PLAN_SHA>`（验证：`git show --stat HEAD` 仅含 `openspec/changes/agent-observability-ui/`）

## 2. Track A — 独立视觉组件并行开发（Worker: `mcode` / Orca child worktree `obs-visual`）

- [x] 2.1 新增 `apps/web/src/fork/telemetry/ContextWaffleGrid.tsx`：20×8 圆角华夫格、双向 hover 高亮联动、水平琥珀色虚线压缩阈值线与阈值后暖色空闲格、语义色 token（零 raw palette / 零中点 `·`）（验证：`vp run --filter @t3tools/web typecheck` + `vp lint` + `vp fmt --check`）
- [x] 2.2 新增 `apps/web/src/fork/telemetry/ModelTurnTelemetryCard.tsx`：头部模型名 + 阶段徽章、4 列 `tabular-nums` KPI、3 段水平胶囊占比条 + `Input / Cached / Output` 图例（零中点 `·`）（验证：`vp run --filter @t3tools/web typecheck` + `vp lint` + `vp fmt --check`）
- [x] 2.3 新增 `apps/web/src/fork/hud/SwimlaneTraceView.tsx`：图例（`Thinking / Tool call / Waiting`）、轮次筛选、主线程 + 多子代理语义色泳道、静态 SVG 45° 斜线 `Waiting` 纹理、虚线 fork/join 连接线与圆点锚标、空闲间隙断点、Base UI `<Tooltip>` 富悬浮卡（禁止嵌套 `<Popover>`）、键盘/点击回调（验证：`vp run --filter @t3tools/web typecheck` + `vp lint` + `vp fmt --check`）

## 3. Track B — 纯逻辑推导、单测与子代理三向视图（Coordinator: `agy`）

- [x] 3.1 扩展 `composerContextCard.logic.ts`：新增 `buildContextWaffleGrid`（160 格最大余数分配、非零微桶保底 1 格、`autoCompactThresholdTokens` 与阈值行位百分比）并补充 `composerContextCard.logic.test.ts`（验证：`vp test run apps/web/src/fork/telemetry/composerContextCard.logic.test.ts`）
- [x] 3.2 新增 `turnTelemetrySummary.logic.ts` 与 `turnTelemetrySummary.logic.test.ts`：Antigravity 富单轮性能与通用 Provider 优雅降级（`performance` vs `summary` 模式、辅助请求过滤、3 段胶囊占比、无 `$0` 伪造）（验证：`vp test run apps/web/src/fork/telemetry/turnTelemetrySummary.logic.test.ts`）
- [x] 3.3 新增 `swimlaneTrace.logic.ts` 与 `swimlaneTrace.logic.test.ts`：泳道与 span 推导、fork/join 连接线、长空闲间隙压缩映射、按轮次筛选、失败态判定、摘要与微指标提取（验证：`vp test run apps/web/src/fork/hud/swimlaneTrace.logic.test.ts`）
- [x] 3.4 新增 `subagentInspector.logic.ts` 与 `subagentInspector.logic.test.ts`，并升级 `NativeSubagentInspectorPane.tsx` 为 `Result / Steps / Raw` 三向视图（OMP 3 标签；非 OMP 仅 `Result / Raw` 且零 OMP RPC）、右对齐语义结果摘要芯片与只读 `Raw` JSON + `retryErrors` 面板（验证：`vp test run apps/web/src/fork/subagent/subagentInspector.logic.test.ts apps/web/src/fork/subagent/NativeSubagentInspectorPane.browser.test.tsx`）

## 4. Track A 审查、集成与 i18n（Coordinator: `agy`）

- [x] 4.1 异构审查 `mcode` 产出的 3 个视觉组件（对照 `FORK.md`、`10_web-ui.md`、`14_i18n.md`、`shadcn/no-raw-colors`、`shadcn/no-restyle`、React Compiler、`LESSONS.md #7/#18` 与 Marked 参考），合入主分支并回收临时 child worktree
- [x] 4.2 集成 `ContextWaffleGrid` 至 `ComposerContextCard.tsx`（含底部 `Compaction starts at ~<tokens>` + `Compact now`）、集成 `ModelTurnTelemetryCard` 至 `ComposerSessionStatsCard.tsx`、微调 `ComposerTelemetryControl.tsx` / `ComposerSpeedControl.tsx` 弹层宽度与最新轮次透传（验证：`vp test run apps/web/src/fork/telemetry/ComposerCards.browser.test.tsx apps/web/src/fork/telemetry/ComposerTelemetryControl.browser.test.tsx`）
- [x] 4.3 集成 `SwimlaneTraceView` 至 `HudActivityCard.tsx` 与 `ThreadHudSections.tsx`（`List | Trace` 切换、子代理点击打开 Inspector/侧栏线程、主线程块滚动定位 `[data-message-id]`/`[data-timeline-row-id]`）（验证：`vp test run apps/web/src/fork/hud/hudUi.browser.test.tsx`）
- [x] 4.4 在 `apps/web` 运行 `vp run i18n:generate` 并补齐全部 10 个非英语语言目录译文，验证 `vp run i18n:check` 通过
- [x] 4.5 跑通 `vp test run apps/web/src/reactCompilerCoverage.test.ts` 与 `vp run knip:check`（按受影响导出核对）及 Pre-Review Gate（`fmt` / `lint` / `@t3tools/web typecheck` / 受影响测试）

## 5. Track C — 异构只读交叉审查（Fresh `mcode` Reviewer）

- [x] 5.1 启动全新只读 `mcode` 会话（`--effort max`）对照 `git diff <PLAN_SHA>` 执行 `openspec-verify-change` 级只读审查，修复所有确认的 `CRITICAL`/`WARNING` 问题并记录 Review trace（0 CRITICAL / 8 WARNING 全部修复）

## 6. Verification & Fork Closeout

- [x] 6.1 启动隔离开发服务器（`vp run dev --no-seed`，`Replay (dev)`，严禁触碰 `~/.t3/userdata`），通过 Orca 内置浏览器实机目检暗色/亮色对比度、华夫格对齐、阈值线可读性、hover 联动、泳道渲染、窄/宽屏适配与零控制台错误
- [x] 6.2 运行 `vp run check:changed origin/lmx-lab`、`node fork/scripts/run-twins.mjs origin/lmx-lab` 与 `vp test run packages/shared/src/forkIdentity.guard.test.ts` 全部通过
- [x] 6.3 运行条件门禁 `vp run i18n:check`，并对核心逻辑守卫执行 `Broken by hand` 手工证伪（确认破坏守卫后新测试真实 `FAIL`，随后恢复）
- [x] 6.4 核对 `git status` 不含 `.agents/mcp_config.json` / `.omp/mcp.json` 暂存或提交，汇总三段式审计证据（`Verified` / `Broken by hand` / `Not tried`）、Review trace、以及 `FORK-LEDGER.md` / `LESSONS.md` 审计结论（不推送、不开 PR）
