# Tasks

## 1. 悬停快捷操作判定逻辑与单测

- [x] 1.1 新增 `apps/web/src/fork/sidebar/sidebarQuickActions.logic.ts` 与 `apps/web/src/fork/sidebar/sidebarQuickActions.logic.test.ts`，覆盖权限（`canOperateThread`）、`preview`、`pinningSupported`、`isPinned`、`canArchiveRuntime` 与可选回调判定；通过 `vp test run apps/web/src/fork/sidebar/sidebarQuickActions.logic.test.ts` 验证。

## 2. 侧栏全视图一键置顶与一键归档接线

- [x] 2.1 在 `apps/web/src/components/Sidebar.tsx` 抽出 `attemptArchive`（兼容 `confirmThreadArchive`、错误提示与撤销条），将 `useStableCallback` 包装后的 `onPin` / `onArchive` 传给 `SortableThreadRow`，并在右键菜单 `case "archive"` 复用该逻辑；通过 `vp run --filter @t3tools/web typecheck` 验证。
- [x] 2.2 在 `apps/web/src/components/sidebar/SidebarThreadRow.tsx` 为 `folder`、`folder-multiline`、`slim`、`card` 全部视图的右侧悬停操作区补齐 `PinIcon` 与 `ArchiveIcon` 按钮（带 `SharedTooltipTrigger`、`stopPropagation` 防止误导航/误拖拽/误双击重命名，且不绑定 `onActionSweepStart`）；通过 `vp test run apps/web/src/components/Sidebar.browser.test.tsx` 验证既有布局与卡片悬停零溢出守卫全绿。

## 3. 浏览器交互回归测试与真机/实屏检查

- [x] 3.1 在 `apps/web/src/fork/sidebar/sidebarUi.browser.test.tsx` 补齐浏览器回归测试：验证按项目分组（`folder`）、已收尾历史（`slim`）与按状态卡片（`card`）悬停一键归档（含撤销条与尊重 `confirmThreadArchive`）、一键置顶（已置顶时不重复显示）、运行中会话隐藏归档、只读权限隐藏按钮、点击不触发行导航；通过 `vp test run apps/web/src/fork/sidebar/sidebarUi.browser.test.tsx` 验证。

## 4. Verification & Fork Closeout

- [x] 4.1 运行 `vp run check:changed origin/lmx-lab`、`node fork/scripts/run-twins.mjs origin/lmx-lab` 与 `vp test run packages/shared/src/forkIdentity.guard.test.ts` 全部通过。
- [x] 4.2 运行条件门禁 `vp run i18n:check` 与 `vp test run apps/web/src/reactCompilerCoverage.test.ts`，并完成 `Broken by hand` 手工证伪（确认破坏运行中会话归档守卫后新单测与浏览器测试真正失败）。
- [x] 4.3 汇总三段式审计证据（`Verified` / `Broken by hand` / `Not tried`）并确认是否需要更新 `FORK-LEDGER.md` 分叉台账或 `LESSONS.md`。
