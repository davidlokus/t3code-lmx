# Tasks

## 1. Pure Logic & Store (`apps/web/src/fork/sidebar/`)

- [ ] 1.1 在 `sidebarOptionsStore.ts` 新增持久化布尔项 `showFullAccessBadge`（默认 `false`）并兼容旧 `localStorage` 数据；更新 `sidebarPresentation.logic.ts`：`resolveSidebarModeBadges` 按 `showFullAccessBadge` 控制 `full` 角标、升级 `formatCompactModelName` 去除 `gemini-`/`deepseek-`/`gpt-` 冗余前缀、新增 `resolveFolderCommonBranch`（≥2 非 worktree 同分支上移去重）。验证：`vp test run apps/web/src/fork/sidebar/sidebarPresentation.logic.test.ts`
- [ ] 1.2 在 `SidebarOptionsPopover.tsx` 新增 `Full access badge` 开关与直达 `/settings` 的 `Customize row layout…` 快捷入口，并收紧工具栏高度与对齐。验证：`vp run --filter @t3tools/web typecheck`

## 2. Sidebar Components & Visual Polish

- [ ] 2.1 修复 `SidebarThreadRow.tsx` 双重 `{draftIndicator}` 与已收尾暖色草稿底纹回归；补回非 worktree 分支的 `GitBranchIcon`（含错分支告警色）；接入 `folderCommonBranch` 去重、`showFullAccessBadge` 降噪中性样式、`max-w-28` 模型短名；实现 `1px` 中性树状细轨、内嵌选中态与左侧 `2px` 选中短条；收紧 `slim` 行高并在已收尾行补充项目短名。验证：`vp test run apps/web/src/fork/sidebar/sidebarUi.browser.test.tsx apps/web/src/components/Sidebar.browser.test.tsx`
- [ ] 2.2 更新 `SidebarProjectFolderHeader.tsx`（`mt-3` 组间距、`h-7.5` 层级排版与可选 `commonBranch` 微标）、`Sidebar.tsx`（计算并传递 `commonBranch`、折叠项树轨对齐与已收尾顶部分割线）、`SidebarThreadHeader.tsx`（搜索框轻表面描边）和 `SidebarChrome.tsx`（底部分割线与轻分组）。验证：`vp test run apps/web/src/components/Sidebar.browser.test.tsx apps/web/src/components/Sidebar.drag.browser.test.tsx apps/web/src/components/Sidebar.shortcuts.browser.test.tsx`
- [ ] 2.3 为所有新增文案运行 `vp run i18n:generate`（在 `apps/web`）并补全全部 locale 翻译，确保 `vp run i18n:check` 通过且无未翻译告警。验证：`vp run i18n:check`
- [ ] 2.4 扩充 `sidebarPresentation.logic.test.ts` 与 `sidebarUi.browser.test.tsx` 回归覆盖（单草稿标唯一性、已收尾无暖底与项目短名、≥2 同分支上移去重、Full 默认隐藏与开关切换、模型短名去前缀）。验证：`vp test run apps/web/src/fork/sidebar/sidebarPresentation.logic.test.ts apps/web/src/fork/sidebar/sidebarUi.browser.test.tsx`

## 3. Verification & Fork Closeout

- [ ] 3.1 运行完整门禁：`vp run check:changed origin/lmx-lab`、`vp test run packages/shared/src/forkIdentity.guard.test.ts`、`vp run i18n:check`、`vp test run apps/web/src/reactCompilerCoverage.test.ts` 全部通过
- [ ] 3.2 完成 `Broken by hand` 手工证伪（确认回归测试在破坏修复后真实 `FAIL`）与独立审查 + 真机隔离 `ego-browser` 暗/浅色主题视觉验收
- [ ] 3.3 汇总三段式审计证据（`Verified` / `Broken by hand` / `Not tried`）并向用户交付审阅
