# Proposal: T3 Lab 设置页 Provider 实例清理与多来源模型分组管理

## Why

当前「设置 → Providers」存在两处高频操作瓶颈：

1. **非默认实例缺少直观清理入口**：左侧实例列表对额外创建的实例（如停用的多账号/测试实例 `agy_cowboyzellman@...`）未提供快捷删除操作，删除入口仅藏在右侧编辑区右上角无文字图标中，且缺少批量清理已停用额外实例的能力；
2. **多来源大列表模型难以操作**：`omp` / `pi` / `opencode` 等接入自定义端点与网关的 Provider 常包含 500+ 模型，且服务端已上报 `subProvider` 与 `<provider>/<model>` 规范 slug，但模型设置区仍以单一平铺列表展示，既不能按内部来源分组折叠或按状态筛选，也无法整组启停；更甚者，即便在搜索框过滤了子集，右上角「全部停用」仍会一口气停用全量 500+ 模型。

## What Changes

- **纯逻辑与分组模块（`apps/web/src/fork/settings/providerSettingsUx.logic.ts`）**：
  - 实现 `resolveModelSourceGroup`（优先 `model.subProvider`，其次 `slug` 首段前缀，`default`/`auto` 归默认，手动添加无前缀归自定义）、`formatModelSlugInGroup`（组内剥离冗余 `<source>/` 前缀）、`groupModelsBySource`（当来源数 ≥ 2 时启用多来源分组，已收藏独立置顶，来源组按「默认 → 含已启用组 → 全隐藏组」与字母序排列）、`defaultExpandedSourceGroups`（**默认展开有已启用模型的组，默认折叠全隐藏组**）、`nextHiddenModelsForScopedBulkToggle`（仅切换指定作用域内置模型）、`findRemovableDisabledInstances`（严格仅选非默认且已停用实例）。
- **Provider 非默认实例清理增强**：
  - 左侧列表（`ProviderInstanceCard` `mode === "list"`）：非默认实例悬停/聚焦显露快捷删除按钮（独立 `aria-label`，不与编辑器头部既有按钮冲突），复现破坏性确认弹窗；
  - 右侧编辑面板底部：非默认实例增加显式「移除此实例」操作行（不触碰默认实例）；
  - 左侧列表底部新增 `ProviderDisabledInstancesCleanupRow`：存在 ≥ 1 个已停用非默认实例且非只读时显示「清理已停用 (N)」，弹窗列出待删实例名确认后逐个移除并保留 ACP 托管二进制回收逻辑。
- **500+ 模型多来源分组与作用域批量控制**：
  - 新增 `ProviderModelSourceToolbar`：状态筛选（`全部` / `已启用` / `已隐藏` / `已收藏`）、多来源快选下拉（带各来源计数）、`分组 / 平铺` 视图切换、分组态「全部展开 / 全部折叠」、以及作用域感知的批量开关（无筛选为「全部停用 / 全部启用」，筛选态自动变为「停用匹配项 (N) / 启用匹配项 (N)」）；
  - 新增 `ProviderModelSourceGroupHeader`：可折叠来源组头（折叠箭头 + 来源名 + `已启用 / 总数` 计数 + 右侧整组一键开关）；
  - `ProviderModelsSection` 接入上述模块，搜索框同步匹配 `subProvider`，单来源 Provider 保持既有平铺行为与上游测试完全兼容，模型行增加 `content-visibility: auto` 保障 500+ 条顺滑滚动。
- **全语言本地化与测试**：`vp run i18n:generate` 并补全全部 11 种 locale 翻译；补齐单元测试与浏览器回归测试。

## Assumptions

- 默认仅对存在 ≥ 2 个来源的 Provider（如 `omp`、`pi`、`opencode`）自动开启按来源分组视图；单来源 Provider（Claude / Codex / Antigravity）默认维持经典平铺列表，且多来源 Provider 可一键切回平铺视图（按需排序）。
- 默认展开策略严格遵循用户确认：**有 ≥ 1 个已启用模型的来源组默认展开，全隐藏的来源组默认折叠**；当用户输入搜索词或选择特定来源时自动展开匹配组，清空后恢复当前折叠状态。
- 「清理已停用实例」仅针对显式配置的非默认实例（`!isDefault`），绝不重置或删除任何默认 Provider 槽位。

## Out of Scope

- 不改动服务端协议、`packages/contracts` 契约、移动端 `apps/mobile` 或上游模型路由逻辑。
- 不改动会话聊天区的模型选择器（`ModelPickerContent` 已在 PR #43 完成多来源展示）。

## 上游同步冲突面

- **新增独立文件（0 合并冲突）**：
  - `apps/web/src/fork/settings/providerSettingsUx.logic.ts`
  - `apps/web/src/fork/settings/providerSettingsUx.logic.test.ts`
  - `apps/web/src/fork/settings/ProviderModelSourceToolbar.tsx`
  - `apps/web/src/fork/settings/ProviderModelSourceGroupHeader.tsx`
  - `apps/web/src/fork/settings/ProviderDisabledInstancesCleanupRow.tsx`
  - `apps/web/src/fork/settings/providerSettingsUx.browser.test.tsx`
- **上游文件最小 `// fork:` 钩子**：
  - `apps/web/src/components/settings/ProviderSettingsPanel.tsx`（传递 `onListDelete`、新增 `cleanupDisabledInstances` 与渲染 `ProviderDisabledInstancesCleanupRow`）
  - `apps/web/src/components/settings/ProviderInstanceCard.tsx`（列表行悬停删除按钮、编辑面板底部显式移除实例行）
  - `apps/web/src/components/settings/ProviderModelsSection.tsx`（接入多来源分组、状态/来源筛选、整组开关与作用域批量操作、`subProvider` 搜索匹配与 `content-visibility: auto`）
  - `apps/web/src/i18n/translations/*.json`（新增文案由 `vp run i18n:generate` 生成并补齐全部 locale）

## Payload Truth Table & 4-Quadrant Defense Matrix

N/A（纯 `apps/web` 本地设置 UI 与已有 `ServerProviderModel.subProvider`/`slug` 和 `persistProviderInstance` 操作封装，无新协议或持久化缓存）。

## Surface Matrix

| Surface   | Status | Notes                                                                        |
| --------- | ------ | ---------------------------------------------------------------------------- |
| Web       | Yes    | 新增 `apps/web/src/fork/settings/*` 与 3 个设置组件最小 `// fork:` 钩子      |
| Desktop   | Yes    | Electron 壳复用 `apps/web`，本地 DMG 试装验收                                |
| Mobile    | N/A    | 本次不改动 `apps/mobile`，将在交付报告 `Not tried` 明示                      |
| Server    | N/A    | 零服务端改动                                                                 |
| Contracts | N/A    | 零契约改动（直接消费既有 `ServerProviderModel.subProvider` 与 `slug`）       |
| Providers | N/A    | 不改驱动，仅增强设置页对多来源 Provider（`omp`/`pi`/`opencode`）的展示与控制 |
| i18n      | Yes    | 全部新增文案使用 `gt-react` 并完成 11 语种本地化                             |
