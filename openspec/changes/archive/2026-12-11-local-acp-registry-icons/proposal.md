# Proposal

## Why

设置页与模型选择器中以 `source: "local"` 运行的 ACP 提供方（如 Grok Build、Kimi CLI、Cursor CLI、Factory Droid、Devin、Kimi Code）在 `settings.json` 中均已携带官方 `agentId` 与 `registryIconUrl`，却全部退回显示通用 ACP 图标。根因是上游在 Server、Web、Mobile 多处对 `source === "local"` 无条件清空了 `agentId` / `registryIconUrl` / `iconUrl`；此外，ACP Registry CDN 对其中 5 个 SVG 未下发 CORS 头，导致浏览器端 `CacheStorage` 每次均触发跨域失败且离线不可用。

## What Changes

- **恢复本地 ACP 实例的官方图标与视觉身份（保留全部运行时本地语义）**：
  - `packages/provider-acp-registry/src/server/driver.ts`：`baseSnapshot` 不再因 `source === "local"` 置空 `iconUrl`，改为统一按 `probe?.probe.icon` → `officialAcpRegistryIconUrlForAgentId(settings.agentId)` 解析；未配置 `agentId` 的纯自定义本地命令仍返回 `null`。
  - `apps/web/src/providerInstances.ts` 与 `apps/web/src/components/settings/ProviderInstanceCard.tsx`：不再因 `source === "local"` 抹掉 `acpRegistryAgentId` 与 `acpRegistryIconUrl`，同时避免 `shouldShowInstanceBadge` 将不同本地 ACP 提供方误判为同一 agent。
  - `apps/web/src/components/workflows/WorkflowRunFeed.tsx` 与 `apps/web/src/components/onboarding/WelcomeAgentSetup.tsx`：透传 `acpRegistryIconUrl={provider.iconUrl}`。
  - `apps/mobile/src/lib/modelOptions.ts`、`SubagentRow.tsx`、`thread-handoff-row.tsx`、`thread-subagent-group.tsx`：移除 `source === "local"` 对 `agentId` 的清空，与服务端快照 `provider.iconUrl` 保持一致（`apps/mobile-nitro` 已直接消费 `provider.iconUrl`，随服务端修复自动生效）。
- **新增独立 Fork 内联官方 SVG 模块（离线可用、零 CORS 报错、无闪烁）**：
  - 新增 `apps/web/src/fork/acpRegistryIcons.tsx`，内联官方 ACP Registry CDN（`cdn.agentclientprotocol.com/registry/v1/latest/*.svg`）的 6 枚单色 SVG：`grok-build`、`kimi`、`kimi-code`、`cursor`、`factory-droid`、`devin`（微调 `grok-build` / `kimi` 的 `viewBox` 边距避免路径端点裁切）。
  - 在 `apps/web/src/components/settings/AcpRegistryIcon.tsx` 添加最小 `// fork:` 钩子：仅当规范化后的官方 CDN URL 精确命中内联表时直接渲染 `currentColor` 矢量 SVG，其余 40+ 官方 ACP Registry agent 及单测自定义 URL 仍走原有 CDN + CacheStorage 流程。

## Assumptions

- 图标统一采用官方单色 `currentColor` 风格，与现有 Provider 侧栏图标自动适配浅色/深色主题。
- `Kimi CLI`（`kimi`）与 `Kimi Code`（`kimi-code`）在官方 ACP Registry CDN 上共用同一枚 Moonshot Kimi 月亮图标（`etag` 一致），保留官方原样、通过名称区分。
- 本次只为已带 `agentId` 或 `registryIconUrl` 的本地 ACP 实例恢复官方图标（覆盖截图全部 6 个及未来任何从 ACP Registry 切换为 Local command 的官方 agent），不在 Local command 表单中新增 `agentId` 编辑框，也不根据可执行文件名猜测品牌。

## Out of Scope

- 不改动 `packages/contracts` 契约、`AcpRegistrySettings` Schema 字段或任何 i18n 文案。
- 不改动 `source === "local"` 的进程启动、认证隔离、探测缓存、删除时跳过托管二进制清理及 Registry 查重等运行时逻辑。
- 不放宽 `resolveOfficialAcpRegistryIconUrl` 对非官方 CDN 域名的白名单限制。

## 上游同步冲突面

- **新增独立文件**：
  - `apps/web/src/fork/acpRegistryIcons.tsx`
  - `apps/web/src/fork/acpRegistryIcons.test.ts`（或并入 `AcpRegistryIcon.test.ts` / `providerInstances.test.ts` 回归用例）
- **上游文件最小 `// fork:` 钩子**：
  - `packages/provider-acp-registry/src/server/driver.ts`（`baseSnapshot` `iconUrl` 解析，约 4 行）
  - `apps/web/src/providerInstances.ts`（`applyProviderInstanceBranding` 移除 local 清空，约 4 行）
  - `apps/web/src/components/settings/ProviderInstanceCard.tsx`（`titleIconNode` 透传 `agentId` / `registryIconUrl`，约 6 行）
  - `apps/web/src/components/settings/AcpRegistryIcon.tsx`（内联官方 SVG 优先命中，约 10 行）
  - `apps/web/src/components/workflows/WorkflowRunFeed.tsx`、`apps/web/src/components/onboarding/WelcomeAgentSetup.tsx`（各 1-2 行透传 `acpRegistryIconUrl`）
  - `apps/mobile/src/lib/modelOptions.ts`、`SubagentRow.tsx`、`thread-handoff-row.tsx`、`thread-subagent-group.tsx`（各 1-3 行移除 local 清空 `agentId`）

## Payload Truth Table & 4-Quadrant Defense Matrix

N/A（复用现有 `ServerProvider.iconUrl`、`ProviderInstanceConfig.config.{agentId,registryIconUrl}` 与官方 CDN 白名单，无新增外部探测接口或持久化缓存结构）。

## Surface Matrix

| Surface   | Status   | Notes                                                                                                             |
| --------- | -------- | ----------------------------------------------------------------------------------------------------------------- |
| Web       | Affected | 恢复 local ACP 图标与 badge 区分；为 6 个官方 ACP agent 提供内联 `currentColor` SVG，其余走 CDN                   |
| Desktop   | Affected | Electron 壳直接渲染 Web 打包产物，无 IPC/CSP 改动；Dogfood 需在真实渲染界面验收                                   |
| Mobile    | Affected | `apps/mobile` 与 `apps/mobile-nitro` 经服务端 `provider.iconUrl` 自动获图；`apps/mobile` 同步修复 local `agentId` |
| Server    | Affected | `packages/provider-acp-registry` `baseSnapshot` 对带 `agentId` 的 local ACP 保留输出 `iconUrl`                    |
| Contracts | N/A      | 复用现有 `officialAcpRegistryIconUrlForAgentId` / `resolveOfficialAcpRegistryIconUrl`                             |
| Providers | Affected | 仅涉及 `acpRegistry` driver 的视觉图标解析；不影响其他 provider 或 local 运行时行为                               |
| i18n      | N/A      | 无新增或修改用户可见文案                                                                                          |
