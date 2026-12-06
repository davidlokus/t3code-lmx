# Proposal

## Why

当前 `provider-omp` 仅在 Provider Settings 中支持启动级 `--service-tier` 配置，未向聊天输入框暴露模型级 `serviceTier` 选项，也未在会话运行时按轮次动态切换档位。用户使用 `omp` 下的 `openai` / `openai-codex` 模型时，无法像 `pi` / `codex` 一样在聊天框中即时切换 `Standard` / `Fast` / `Ultrafast`。

## What Changes

- 在 `packages/provider-omp/src/server/modelCapabilities.ts` 中为 `openai` 与 `openai-codex` 模型暴露 `serviceTier` select 选项描述符（`default` → `Standard`、`priority` → `Fast`、`ultrafast` → `Ultrafast`）；若模型载荷中显式携带 `serviceTiers` 数组则按其过滤，否则对 `openai` / `openai-codex` 完整提供三档。
- 在 `packages/provider-omp/src/server/status.ts` 与 `packages/provider-omp/src/server/dialect.ts` 中解析配置态服务档位（`settings.serviceTier` 或 `launchArgs` 中的 `--service-tier`），将其作为 `openai` / `openai-codex` 模型 `serviceTier` 描述符的默认值（当其落在 `priority` / `ultrafast` 时，否则默认 `default`）。
- 在 `packages/provider-pi/src/server/dialect.ts` 与 `packages/provider-pi/src/server/adapter.ts` 中新增最小 `// fork:` 钩子 `PiDialect.applyServiceTier` 及对应会话级 `appliedServiceTier` 状态（在 `set_model`、`switch_session`/`new_session`、rollback 时重置）。
- 在 `packages/provider-omp/src/server/dialect.ts` 中实现 `applyOmpServiceTier`：仅当选定模型属于 `openai/*` 或 `openai-codex/*` 且 `modelSelection` 显式携带 `serviceTier` 时生效——`default` 发送 `{ type: "set_fast_mode", enabled: false }`，`priority` 发送 `{ type: "set_fast_mode", enabled: true }`，`ultrafast` 发送 `{ type: "prompt", message: "/ultrafast on" }`（复用现有 `agentInvoked: false → disposition: "handled"` 协议转换）；未携带 `serviceTier` 时不发送任何额外 RPC 帧。
- 为 `modelCapabilities`、`status`、`dialect`、`adapter` 补充单测与回归测试。

## Assumptions

- 仅针对 `openai` / `openai-codex` 子 provider 暴露与下发 `serviceTier`，不扩展到 `anthropic` / `google` / `openrouter`。
- 聊天框仅暴露 `Standard`（`default`）、`Fast`（`priority`）、`Ultrafast`（`ultrafast`）三档，不包含 `flex` / `scale`；若用户在 Provider Settings 配置了 `--service-tier flex` 或 `scale`，`omp` 的 `setFastMode(false)` 仅清除 `priority`/`ultrafast`，不会误清 `flex`/`scale`。
- 当用户对未开放 `ultrafast` 的 `openai-codex` 模型（如 `gpt-6-luna`）选择 `Ultrafast` 时，沿用 `omp` 原生行为向前端发出 `notice` 提示（`The current model does not offer the Ultrafast service tier.`），并将 `appliedServiceTier` 保持/重置为未锁定状态以便切换模型后重新应用。

## Out of Scope

- 不改动 `packages/contracts` 线协议或新增前端组件/翻译文案（Web 与 Mobile 均已原生支持 `serviceTier` 及 `Fast`/`Ultrafast` 展示）。
- 不改动 `provider-pi` 既有 `/t3-service-tier` 扩展机制与 `OmpReplayFixtures` 既有录屏协议（未带 `serviceTier` 选项时零额外帧）。
- 不为 `anthropic` / `google` 等其他 `omp` 子 provider 或 `flex`/`scale` 档位添加聊天框控制。

## 上游同步冲突面

- **新增独立文件**：无（复用现有 `packages/provider-omp/src/server/*` 模块）。
- **上游文件最小 `// fork:` 钩子**：
  - `packages/provider-pi/src/server/dialect.ts`：新增可选接口方法 `applyServiceTier?`。
  - `packages/provider-pi/src/server/adapter.ts`：新增会话状态 `appliedServiceTier`（含 `set_model` / `switch_session` / rollback 重置点）与 `if (dialect.applyServiceTier !== undefined)` 分支，原有 Pi 分支零改动。

## Payload Truth Table & 4-Quadrant Defense Matrix

### 1. Provider 真实载荷真值表（实测 `omp/19.4.3`，`--mode rpc --no-session --no-extensions --no-tools`）

| Provider  | Command / Frame                                          | Redacted fields & types                                                                                                                                                          | Empty / unsupported / error behavior                                                                                                                                                      | Cadence                                |
| --------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `omp` CLI | `omp models --json --no-extensions`                      | `{ models: [{ provider, kind, id, selector, name, contextWindow, maxTokens, reasoning, thinking, input, cost, pricingStatus, compat }] }`（固定 13 字段，**无 `serviceTiers`**） | 非 `openai`/`openai-codex` 不广告 `serviceTier`                                                                                                                                           | Provider snapshot probe                |
| `omp` RPC | `set_model` (`openai-codex/gpt-6.1-sol` vs `gpt-6-luna`) | `response.data.serviceTiers: string[]`（`["priority","ultrafast"]` vs `["priority"]`）                                                                                           | 若后续 CLI/RPC 载荷显式提供 `serviceTiers` 数组，按其过滤                                                                                                                                 | Per model change                       |
| `omp` RPC | `get_state`                                              | `{ fastModeEnabled: boolean, fastModeActive: boolean, slowModeEnabled: boolean, model: { serviceTiers?: string[] } }`                                                            | 用户 `~/.omp/agent/settings.json` 可导致新会话启动时 `fastModeEnabled: true`                                                                                                              | On session state sync                  |
| `omp` RPC | `{ type: "set_fast_mode", enabled: boolean }`            | `response: { success: true, data: { enabled: boolean, active: boolean } }`，无 `command_output`                                                                                  | `enabled: false` 同时清除 `priority` 与 `ultrafast`；`enabled: true` 不支持时返回 `{ success: false, error: "Fast mode is unavailable for the current model." }`                          | Per turn when tier changes             |
| `omp` RPC | `{ type: "prompt", message: "/ultrafast on" }`           | 支持：`command_output` + `response: { success: true, data: { agentInvoked: false } }`（`protocol.ts` 转为 `disposition: "handled"`）                                             | 不支持（如 `gpt-6-luna`）：发 `notice`（`The current model does not offer the Ultrafast service tier.`）+ `command_output` + `response: { success: true, data: { agentInvoked: false } }` | Per turn when switching to `ultrafast` |

### 2. 四象限防御

- **缺省 / 旧线程 / 录屏兼容**：当 `modelSelection` 不含 `serviceTier` 选项或模型不属于 `openai/*` / `openai-codex/*` 时，`applyOmpServiceTier` 直接返回且不发任何 RPC 帧，保证 `OmpReplayFixtures` 与既有线程零回归。
- **继承全局默认防漂移**：实测用户本机 `~/.omp/agent/settings.json` 可让 `omp` 初始处于 `fastModeEnabled: true`；首次显式选 `Standard`（`default`）时仍发送 `set_fast_mode { enabled: false }`，避免静默沿用 `priority`/`ultrafast`。
- **会话切换与模型切换隔离**：在 `set_model`、`switch_session`、`new_session`、rollback 边界重置 `appliedServiceTier = null`，避免跨模型/跨会话沿用过期缓存。
- **持久化缓存影响**：N/A（不改动任何磁盘缓存格式或版本号）。

## Surface Matrix

| Surface   | Status   | Notes                                                                                                |
| --------- | -------- | ---------------------------------------------------------------------------------------------------- |
| Web       | Reuse    | 复用现有 `ComposerModelEffort` / `TraitsSpeed` / `ProviderModelsSection`（已原生识别 `serviceTier`） |
| Desktop   | Reuse    | 复用 Web 界面与本地 Server 内的 `provider-omp`                                                       |
| Mobile    | Reuse    | 复用现有 `modelOptions` / `thread-settings` 对 `serviceTier` 的支持                                  |
| Server    | Affected | `provider-pi` 最小 dialect 钩子 + `provider-omp` 能力上报与运行时下发                                |
| Contracts | N/A      | 复用既有 `ProviderOptionDescriptor` 与 `ProviderOptionSelection`                                     |
| Providers | Affected | `packages/provider-omp`（`openai` / `openai-codex`）；`packages/provider-pi`（可选 dialect 钩子）    |
| i18n      | N/A      | 沿用与 `provider-pi` 完全一致的选项英文标签（`Service Tier` / `Standard` / `Fast` / `Ultrafast`）    |
