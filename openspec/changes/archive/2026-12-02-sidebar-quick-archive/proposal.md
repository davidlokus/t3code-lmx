# Proposal

## Why

目前侧边栏会话列表悬停时仅提供延后（Snooze）与收尾（Settle）快捷按钮，归档与置顶都必须打开右键菜单才能触发。用户高频整理会话时操作路径偏长，需要像参考界面一样在悬停会话行时右侧直接提供一键置顶与一键归档按钮（带 Tooltip 提示）。

## What Changes

- 新增独立纯逻辑模块 `apps/web/src/fork/sidebar/sidebarQuickActions.logic.ts` 及其单测 `sidebarQuickActions.logic.test.ts`，集中判定悬停快捷按钮「置顶（Pin）」与「归档（Archive）」的显示条件（权限、预览态、服务端能力、是否已置顶、运行态拦截）。
- 在 `apps/web/src/components/Sidebar.tsx` 抽出可复用的 `attemptArchive`（复用现有 `confirmThreadArchive` 设置、`archiveThread`、侧栏底部 `SidebarThreadUndoNotice` 撤销条与错误 Toast），并将稳定回调 `onPin`、`onArchive` 透传给 `SortableThreadRow`。
- 在 `apps/web/src/components/sidebar/SidebarThreadRow.tsx` 为全部 4 种会话行视图（`folder`、`folder-multiline`、`slim`、`card`）的右侧悬停操作区补齐一键「置顶（`PinIcon`，未置顶时显示）」与一键「归档（`ArchiveIcon`，可归档时显示）」图标按钮，同时保留现有的草稿丢弃、延后与收尾/取消收尾/唤醒图标。
- 为悬停快捷按钮补充浏览器回归测试（覆盖 `folder` / `slim` / `card` 视图、运行中会话隐藏归档、已置顶行不重复显示置顶、点击不触发行导航或拖拽/批量扫选、以及 `card` 悬停零溢出）。

## Assumptions

- 已置顶会话行左侧/标题旁已具备 `pinIndicator`（悬停切换为 `PinOffIcon` 一键取消置顶），因此右侧悬停区仅在**未置顶**时显示「置顶」图标，避免同一行出现两个图钉按钮。
- 运行中会话（`!threadRuntimeCanArchive(thread.runtime)`）服务端禁止归档，悬停区隐藏归档按钮（与 Snooze 按钮在不可延后时隐藏的行为一致）；右键菜单仍保留置灰的「归档会话」项。
- 点击一键归档遵循现有的 `confirmThreadArchive` 客户端设置（默认关闭 = 真正一键归档 + 侧栏底部「已归档，撤销 ⌘Z」提示条；若用户开启确认开关则弹确认框）。
- 悬停按钮的提示文案复用既有 `gt\`Pin thread\``与`gt\`Archive thread\`` 词条（11 语翻译目录中均已存在，简体中文为「置顶会话」与「归档会话」），不引入新的未翻译文案。

## Out of Scope

- 不改动移动端（`apps/mobile`）、服务端 RPC / 协议（`packages/contracts`、`apps/server`）或持久化客户端设置结构。
- 不修改右键菜单项、快捷键绑定、或 Settings 布局编辑器中的预览行（`preview` 态保持不显示一键置顶/归档）。
- 不为归档或置顶接入按住拖动批量扫选（`onActionSweepStart`），防止手势误归档多条会话。

## 上游同步冲突面

- **新增独立文件**：
  - `apps/web/src/fork/sidebar/sidebarQuickActions.logic.ts`
  - `apps/web/src/fork/sidebar/sidebarQuickActions.logic.test.ts`
- **上游文件最小 `// fork:` 钩子**：
  - `apps/web/src/components/Sidebar.tsx`（抽出 `attemptArchive` 并向 `SortableThreadRow` 传递 `onPin` / `onArchive`）
  - `apps/web/src/components/sidebar/SidebarThreadRow.tsx`（接收可选 `onPin` / `onArchive` 并在 4 种视图悬停操作区渲染快捷按钮）
  - `apps/web/src/fork/sidebar/sidebarUi.browser.test.tsx`（Fork 既有侧栏浏览器测试文件，补齐悬停置顶/归档回归用例）

## Payload Truth Table & 4-Quadrant Defense Matrix

N/A

## Surface Matrix

| Surface   | Status   | Notes                                                                                |
| --------- | -------- | ------------------------------------------------------------------------------------ |
| Web       | Affected | `Sidebar.tsx` 与 `SidebarThreadRow.tsx` 全视图悬停新增一键置顶与一键归档按钮         |
| Desktop   | Affected | Electron 桌面端复用 `apps/web` 渲染层，无主进程/IPC/打包改动                         |
| Mobile    | N/A      | 移动端无鼠标悬停交互，保持现有长按/列表操作                                          |
| Server    | N/A      | 复用既有 `pinThread` / `archiveThread` / `unarchiveThread` RPC                       |
| Contracts | N/A      | 无协议或设置 Schema 变更                                                             |
| Providers | N/A      | 复用现有 `threadRuntimeCanArchive` 运行态判定                                        |
| i18n      | Affected | 复用既有 `gt\`Pin thread\``/`gt\`Archive thread\``词条，须跑`vp run i18n:check` 验证 |
