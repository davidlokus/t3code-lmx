# Proposal: 精简右侧 HUD 移除「上下文」与「会话」卡并修正中文误译 (`hud-prune-context-session`)

## Why

右侧 Thread Details 面板中的 `HudContextCard`（上下文卡）与 `HudSessionCard`（会话卡）既存在估算失真（按可见字符粗估并将全部差额倒推归入「系统底座」，常年紫条 90%+；多工具轮次下速度/TTFT 失真），又与底部 Composer 上下文圆环、模型/思考档位/权限控件高度重复，占据右栏大半屏空间；同时两张卡及 Composer 共享词条中存在两处中文误译（`In` 错译为「在此时长后」、`Full` 错译为「全宽」）。本次将这两张低价值 HUD 卡片从右侧面板彻底移除，保留底部 Composer 遥测圆环与压缩入口以及上游原生紧凑上下文行，并修正上述中文译文。

## What Changes

- **移除右侧 HUD「上下文」与「会话」两张卡**：
  - 删除 `apps/web/src/fork/hud/HudContextCard.tsx` 与 `apps/web/src/fork/hud/HudSessionCard.tsx`；将仍被 `ComposerTelemetryControl` / `ComposerContextCard` 使用的 `ThreadHudCompactContext` 类型迁至清晰归属模块（如 `apps/web/src/fork/telemetry/ComposerContextCard.tsx` 或 `apps/web/src/fork/hud/ThreadHudSections.tsx`）。
  - 在 `apps/web/src/fork/hud/ThreadHudSections.tsx` 移除 `HudContextCard`、`HudSessionCard` 渲染及 `HudOptionsMenu` 中的「Context lens」「Session KPIs」两项开关；`useHudLegacySuppression` 不再压制上游原生单行 `ThreadDetailsContext`（只保留 `suppressLegacyUsage` 对配额卡的去重）。
  - 在 `apps/web/src/fork/hud/hudOptionsStore.ts` 移除 `showContext` / `showSession` 开关字段，保持 `parseHudUiOptions` 对历史 `localStorage` 中残留旧键的静默忽略（向后兼容不报错）。
  - 清理 `apps/web/src/fork/hud/hudMetrics.logic.ts` 中仅服务于已删除两张卡的死代码（务必保留 `ComposerContextCard` / `ComposerSessionStatsCard` / `HudActivityCard` / `HudQuotaCard` / `HudSystemCard` / `ThreadHudHeader` 仍在使用的共享逻辑，确保 `vp run knip:check` 为 0）。
  - 检查 `ThreadDetailsPanel.tsx` 与 `ChatView.tsx` 中仅用于透传给 `HudContextCard` 的 `compactContext` 路径（保留传给 `ComposerTelemetryControl` 的 `compactContext` 压缩入口不动）。
- **修复中文误译**：
  - 修正 `apps/web/src/i18n/translations/zh.json` 中 token 输入标签 `In`（`在此时长后` → `输入`）与权限模式 `Full`（`全宽` → `完全访问`），同步执行 `vp run i18n:generate` 与 `vp run i18n:check`。
- **更新测试与守卫**：
  - 更新 `apps/web/src/fork/hud/hudMetrics.logic.test.ts` 与 `apps/web/src/fork/hud/hudUi.browser.test.tsx`，保留 `LESSONS.md #7`（Popover 内使用 `<Menu>` 而非嵌套 `<Popover>`）的回归守卫测试。

## Assumptions

- 底部输入框的 `ComposerTelemetryControl`（上下文圆环、弹层与「压缩」按钮、速度指示）完整保留，不受本次右侧 HUD 精简影响。
- 移除 `HudContextCard` 后，右侧面板恢复遵循上游原生的 `visible.context` 单行紧凑上下文条（用户可在右栏原生菜单自由开关）。

## Out of Scope

- 不修改底部 `ComposerContextCard`、`ComposerSessionStatsCard` 或 `ComposerTelemetryControl` 的功能与布局（仅修复其复用的 `zh.json` 译文及 `ThreadHudCompactContext` 类型导入路径）。
- 不修改 `HudQuotaCard`、`HudActivityCard`、`HudSystemCard`、`HudAutoSwarmLinksCard` 与 `ThreadHudHeader`。
- 不触碰 `apps/server`、`packages/*`、`apps/mobile*`、`apps/desktop`。

## 上游同步冲突面

- **删除 / 修改 Fork 独立文件**：
  - 删除 `apps/web/src/fork/hud/HudContextCard.tsx`、`apps/web/src/fork/hud/HudSessionCard.tsx`
  - 修改 `apps/web/src/fork/hud/ThreadHudSections.tsx`、`hudOptionsStore.ts`、`hudMetrics.logic.ts`、`hudMetrics.logic.test.ts`、`hudUi.browser.test.tsx`
  - 修改 `apps/web/src/fork/telemetry/ComposerContextCard.tsx`、`ComposerTelemetryControl.tsx`（仅调整 `ThreadHudCompactContext` 导入来源）
- **上游文件最小 `// fork:` 钩子**：
  - `apps/web/src/components/chat/ThreadDetailsPanel.tsx`（按需清理 `suppressLegacyContext` 与无用 `compactContext` 透传）
  - `apps/web/src/components/ChatView.tsx`（仅在清理 `ThreadDetailsPanel` 无用 `compactContext` prop 时删 1 行 `// fork:` 透传，不动 `ChatComposer` 侧）
  - `apps/web/src/i18n/translations/*.json`

## Payload Truth Table & 4-Quadrant Defense Matrix

N/A（纯 Web HUD 精简与 i18n 修正，不新增外部 Provider 载荷解析、协议字段或持久化缓存版本）。

## Surface Matrix

| Surface   | Status   | Notes                                                     |
| --------- | -------- | --------------------------------------------------------- |
| Web       | Affected | 移除右栏 `HudContextCard` / `HudSessionCard` 及相关菜单项 |
| Desktop   | Indirect | 复用 `apps/web`                                           |
| Mobile    | N/A      | 无改动                                                    |
| Server    | N/A      | 无改动                                                    |
| Contracts | N/A      | 无改动                                                    |
| Providers | N/A      | 无改动                                                    |
| i18n      | Affected | 修正 `zh.json` 两处误译并同步清理不再使用的 HUD 文案键    |
