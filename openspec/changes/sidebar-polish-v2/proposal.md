# Proposal: T3 Lab (Extend) 左侧栏 V2 视觉精修与上游回归修复

## Why

同步上游 `#42576`（自定义侧栏行）后，T3 Lab 左侧栏出现了两处明显视觉退化，且整体信息层级仍偏噪：

1. `inFolder` 与 `slim`（已收尾）行内与 `SidebarStatusLane` 重复渲染了两个草稿笔图标（`[笔][文件夹][笔]`），且已收尾行残留暖色草稿底纹；
2. 非 Git 目录折叠为单行而 Git 仓库每行展开为双行，同时 `t3code-lmx` 下 4 条线程重复刷屏 `lmx-lab` 与高饱和琥珀色 `全权限` 胶囊，普通分支缺失分支图标，`gemini-4-ne...` 因 `max-w-20` 被截断；
3. 项目头与子线程缺乏树状层级分隔与呼吸感，搜索框与底部工具栏边界模糊，`已收尾` 行缺乏项目来源短名。

## What Changes

- **修复双重草稿标与已收尾暖底回归**：移除 `SidebarThreadRow` 中 `inFolder` 与 `slim` 重复渲染的 `{draftIndicator}`（统一由 `SidebarStatusLane` 展示并保留 `sidebar-draft-indicator-<id>` testid），并在 `variantAction === "unsettle"` 时不应用 `draftSurfaceClassName`。
- **智能分支去重与补回普通分支图标**：
  - 在 `apps/web/src/fork/sidebar/sidebarPresentation.logic.ts` 新增纯函数 `resolveFolderCommonBranch`：当项目文件夹内 ≥ 2 条活跃线程位于同一个非 worktree 分支时，将该主导分支上移至 `SidebarProjectFolderHeader` 轻量展示（`<GitBranchIcon />` + 单行等宽分支名），文件夹内该分支的普通线程行自动隐藏重复分支从而自然收敛为清爽单行；Worktree、错分支或非主导特性分支保留在行内副行，并补回普通分支的 `GitBranchIcon`（错分支使用 `text-warning-foreground`）。
- **模式角标降噪与模型短名去前缀**：
  - `sidebarOptionsStore` 新增持久化布尔项 `showFullAccessBadge`（默认 `false`，存储版本保持向后兼容解析）；`Plan` 保持轻蓝胶囊，`Full`（`全权限`）默认隐藏，在 `🎛` 面板可按需开启并以低对比度中性样式呈现，将 warning 琥珀色留给真实告警。
  - 升级 `formatCompactModelName` 去除紧邻 Provider 图标时冗余的厂商前缀（`gemini-4-neon` → `4-neon`、`deepseek-v4` → `v4`、`gpt-6.2-sol` → `6.2-sol`），并将行内模型宽度上限由 `max-w-20` 放宽到 `max-w-28`。
- **克制工具风层级与边界精修**：
  - 项目组增加 `mt-3 first:mt-0.5` 间距，项目头收敛为 `h-7.5` / `text-[13px] font-semibold text-sidebar-foreground/85`；
  - 展开项目的子线程与 “Show more/less” 行左侧增加 `1px` 中性树状细轨（`left-[1.125rem] bg-sidebar-border/45`），线程交互行从细轨右侧内嵌展开（`ms-6`），不破坏平铺 `<li>`、`dnd-kit` 与树键盘导航；
  - 选中行增加克制的左侧 `2px` 指示条（`after:bg-foreground/75`）与清晰表面层次；
  - 顶部搜索容器增加轻填充与细描边（`bg-sidebar-control-surface/55 ring-1 ring-inset ring-sidebar-border/50`）；`🎛` 弹出面板新增 `Full access badge` 开关及底部直达 `/settings` 的 `Customize row layout…` 快捷入口；
  - 底部 `SidebarChromeFooter` 增加顶部细分割线（`border-t border-sidebar-border/50`），并将 `Settings` 与工作区视图按钮之间以极细竖线轻分组；
  - `已收尾` 区顶部增加轻分割线，`slim` 行收敛为 `h-8` / `text-[13px]` 并在右侧补充极淡项目短名（`props.projectDisplayName`）。

## Assumptions

- 仅当项目文件夹内存在 ≥ 2 条非 worktree 线程共享同一分支时，才将该分支提至项目头去重；单线程项目保持原样显示在行内，确保语义直观且兼容既有浏览器测试断言。
- `SETTLED_TAIL_INITIAL_COUNT` 保持 `10` 不变（仅压缩单行高度与字号），避免破坏上游 `sidebar settled pagination` 滚动断言。
- 本地偏好仍使用 `t3lab:sidebar-ui:v1`（对旧存储缺省 `showFullAccessBadge` 无损回退 `false`），不新增后端字段或 RPC 契约。

## Out of Scope

- 服务端接口、`packages/contracts` 契约修改、移动端 `apps/mobile` 侧栏。
- 重写上游 `#42576` 的 `SidebarRowLayoutRow` 拖拽编辑器或自定义项目拖拽排序。
- 同仓库 Worktree 自动跨项目合并。

## 上游同步冲突面

- **新增独立文件**：无（复用现有 `apps/web/src/fork/sidebar/*` 模块）。
- **上游文件最小 `// fork:` 钩子**：
  - `apps/web/src/components/Sidebar.tsx`（传递 `commonBranch` 至项目头与行渲染、补全 `Show more/less` 树轨样式、已收尾分割线）
  - `apps/web/src/components/sidebar/SidebarProjectFolderHeader.tsx`（项目头排版、组间距、可选 `commonBranch` 微标签）
  - `apps/web/src/components/sidebar/SidebarThreadRow.tsx`（移除重复 `{draftIndicator}`、取消已收尾草稿底纹、补回 `GitBranchIcon`、去重分支判断、1px 树轨与内嵌选中态、`max-w-28`、`slim` 紧凑行高与项目短名）
  - `apps/web/src/components/sidebar/SidebarThreadHeader.tsx`（搜索容器轻底色描边）
  - `apps/web/src/components/sidebar/SidebarChrome.tsx`（底部分割线与系统/视图轻分组）
  - `apps/web/src/i18n/translations/*.json`（新增文案由 `vp run i18n:generate` 生成并补齐全部 locale 翻译）

## Payload Truth Table & 4-Quadrant Defense Matrix

N/A（纯 `apps/web` 本地 UI 呈现与 `localStorage` 偏好优化，不涉及 Provider 载荷或服务端协议/缓存）。

## Surface Matrix

| Surface   | Status | Notes                                                                  |
| --------- | ------ | ---------------------------------------------------------------------- |
| Web       | Yes    | `apps/web/src/fork/sidebar/*` 与 5 个侧栏组件最小 `// fork:` 钩子      |
| Desktop   | Yes    | Electron 壳复用 `apps/web` 渲染层，自动生效                            |
| Mobile    | N/A    | 本次不改 `apps/mobile` 原生侧栏，将在验收报告 `Not tried` 明示         |
| Server    | N/A    | 零服务端改动                                                           |
| Contracts | N/A    | 零契约改动                                                             |
| Providers | N/A    | 仅纯前端模型短名格式化增强，不改 Provider 驱动                         |
| i18n      | Yes    | 所有新增文案使用 `gt-react` 并运行 `vp run i18n:generate` + 全语言翻译 |
