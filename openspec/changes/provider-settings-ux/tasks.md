# Tasks

## 1. Pure Logic & Tests (`apps/web/src/fork/settings/`)

- [x] 1.1 新增 `providerSettingsUx.logic.ts`：实现 `resolveModelSourceGroup`、`formatModelSlugInGroup`、`groupModelsBySource`、`defaultExpandedSourceGroups`（默认展开含已启用模型的组、折叠全隐藏组）、`nextHiddenModelsForScopedBulkToggle`、`findRemovableDisabledInstances`，并编写完整单元测试 `providerSettingsUx.logic.test.ts`。验证：`vp test run apps/web/src/fork/settings/providerSettingsUx.logic.test.ts`

## 2. Fork UI Subcomponents & Upstream Wiring

- [x] 2.1 新增 `ProviderDisabledInstancesCleanupRow.tsx`，并在 `ProviderSettingsPanel.tsx` 与 `ProviderInstanceCard.tsx` 接入：左侧非默认实例悬停快捷删除（独立 `aria-label` 不与编辑头部冲突）、右侧编辑面板底部显式「移除实例」操作行、以及批量清理已停用非默认实例（严格跳过默认槽位，保留确认框与 ACP 二进制清理）。验证：`vp test run apps/web/src/components/settings/ProviderSettingsPanel.environment.browser.test.tsx apps/web/src/components/settings/ProviderInstanceCard.environment.browser.test.tsx`
- [x] 2.2 新增 `ProviderModelSourceToolbar.tsx` 与 `ProviderModelSourceGroupHeader.tsx`，并在 `ProviderModelsSection.tsx` 接入多来源自动分组（≥2 来源）、默认展开有已启用模型的组、整组一键开关、状态筛选（全部/已启用/已隐藏/已收藏）、来源筛选、`分组/平铺` 切换、全部展开/折叠、作用域感知批量开关、`subProvider` 搜索匹配与 `content-visibility: auto`，且单来源 Provider 行为完全向后兼容。验证：`vp test run apps/web/src/components/settings/ProviderModelsSection.browser.test.tsx`
- [x] 2.3 运行 `vp run i18n:generate`（在 `apps/web`）并补全全部 11 种 locale 翻译，验证 `vp run i18n:check` 通过。验证：`vp run i18n:check`
- [x] 2.4 新增浏览器回归测试 `apps/web/src/fork/settings/providerSettingsUx.browser.test.tsx`（覆盖多来源 50+ 模型默认展开/折叠策略、整组开关、筛选态作用域批量开关、分组/平铺切换、左侧快捷删除非默认实例、批量清理已停用实例且不动默认实例）。验证：`vp test run apps/web/src/fork/settings/providerSettingsUx.browser.test.tsx`

## 3. Verification & Fork Closeout

- [x] 3.1 运行完整门禁：`vp run check:changed origin/lmx-lab`、`vp test run packages/shared/src/forkIdentity.guard.test.ts`、`vp run i18n:check`、`vp test run apps/web/src/reactCompilerCoverage.test.ts` 全部通过
- [x] 3.2 完成 `Broken by hand` 手工证伪、跨模型独立审查与隔离 `ego-browser` 暗/浅色视觉验收
- [x] 3.3 本地 `bash fork/scripts/install-local-mac.sh` 真机试装验收并汇总三段式审计证据
