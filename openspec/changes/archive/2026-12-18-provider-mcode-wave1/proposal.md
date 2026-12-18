# Proposal: MiniMax Code (`mcode`) 原生接入 Wave 1 — 专用 ACP 驱动与核心闭环

> **OpenSpec 档位**：`L2 Full Spec`（新增独立 Provider 包 `packages/provider-mcode`，跨 `provider-acp` / `contracts` / `client-runtime` / `server` / `web` / `mobile` / `i18n` 注册）

## Why

本机终端已安装的 MiniMax Code（`mcode 0.8.9`，`~/.minimax-code/bin/mcode`）目前尚未作为一等 Provider 接入 T3 Lab (Extend)。用户虽可通过通用「Local ACP command」临时挂接 `mcode acp`，但缺少专用身份与设置（`--profile` 多账号隔离、`--ptc` / `--no-ptc` 开关、`~/.minimax-code/bin/mcode` shim 自动探测）、T3 权限模式无法同步写入 `mcode` 进程级 `permissionMode`、`minimax-code/extensions` 私有扩展未启用导致回合中插话退化为 cancel+restart、表单提问的 `__other` 伴生字段未被合并、每轮 `PromptResponse.usage`（且实测其 `inputTokens` 不含缓存 token）无法准确汇入 Turn HUD、以及后台探针会启动重型会话。Wave 1 通过新增独立的专用 ACP 驱动包 `packages/provider-mcode`（复用 `@t3tools/provider-acp`），以极低的上游冲突面实现 `mcode` 的原生级日常对话闭环。

## What Changes

1. **新增独立驱动包 `packages/provider-mcode`（Dedicated ACP Flavor）**
   - **客户端定义与一等设置（`src/client.ts`、`src/settings.ts`）**：
     - 注册 driver kind `mcode`（显示名 `MiniMax Code`，默认禁用 opt-in，与 `kiro` / `omp` 一致），提供浏览器与 React Native 安全的自定义矢量品牌图标与 `MCODE_PROVIDER_API_KEY` 敏感环境变量提示。
     - `McodeSettings` 提供可选一等字段（空值自动省略，向后兼容）：
       - `binaryPath`（默认 `mcode`，回退探测 `PATH` 与 `~/.minimax-code/bin/mcode` shim，绝不猜版本号路径）
       - `profile`（对应 `mcode acp --profile <name>`，严格复刻 `mcode` 官方校验正则与 Windows 保留名规则，支持多账号 `~/.minimax-<name>` 隔离）
       - `ptcMode`（下拉：默认 `""` 跟随配置 / `enabled` 传 `--ptc` / `disabled` 传 `--no-ptc`）
       - `launchArgs`（高级附加参数，与一等字段存在冲突校验）
   - **路径与被动健康探测（`src/server/paths.ts`、`src/server/status.ts`）**：
     - 按实测 `mcode 0.8.9` 规则推导 profile 数据目录（`"default"` 或未设 → `~/.minimax`，命名 profile → `~/.minimax-<name>`），零外部会话启动。
     - 被动探测仅执行 `mcode --version` 与 `mcode provider list --json [--profile <name>]` 并按跟随软链的方式检查托管 OAuth 凭证文件存在性（严禁读取或打印密钥内容）；仅在用户显式触发 `refreshModels()` 时运行一次隔离临时目录 `mcode acp` `initialize` → `session/new(mcpServers: [])` → `session/close` 获取完整受管模型目录，并支持运行中会话通过 `onSessionConfigurationUpdate` / `onAvailableCommandsUpdate` 热更新模型、选项、Slash 命令与 Skills。
     - 解析 `_meta["minimax-code/model"]` 中的 `providerName`（写入 `subProvider` 适配 Fork 模型选择器分组）、`contextLimit` / `contextWindowOptions` / `contextWindowOptionHints` 与 `thinking.effortOptions` / `thinking.defaultEffort`。
   - **专用 ACP 适配与扩展接入（`src/server/acpSupport.ts`、`src/server/adapter.ts`、`src/server/driver.ts`）**：
     - 启动 `mcode acp` 时通过 `clientCapabilities._meta["minimax-code/extensions"] = { version: 1, notifications: true }` 启用扩展协议，并开启 `mcpOverHttp: true` 直接注入 T3 HTTP MCP。
     - **权限与交互模式映射**：通过 `sessionConfigForPolicy` 将 T3 `RuntimeMode`（`approval-required` / `auto-accept-edits` / `full-access`）映射到 `mcode` 进程级 `permissionMode`（`default` / `auto` / `bypassPermissions`），并映射 `Default` / `Plan` 模式与 Markdown `plan_update` 卡片；因 `mcode acp` 未暴露对话回滚 RPC，诚实声明 `supportsRollback: false`。
     - **原生 Mid-turn Steer**：通过 `flavor.steering.send` 直调 `mcode/session/steer`（`{ sessionId, text, clientRequestId }`），实现回合中原生插话；回合正停止/结算时按错误码干净回退为普通 prompt。
     - **提问表单与兜底**：实现 `extractMcodeElicitationForm` 合并 `mcode` 实测的 `<stepId>` + `<stepId>__other` 单选伴生字段，并实现 `extractPermissionQuestion` 兼容 `request_permission(kind="other")` 回退路径。
     - **每轮 Token 用量精确映射**：实测证实 `mcode` `PromptResponse.usage.inputTokens` 不包含 `cachedReadTokens` 与 `cachedWriteTokens`，且 `_meta["minimax-code/turn"].usageIncomplete` 标示不完整采样；通过 `AcpAdapterFlavor` 最小通用扩展钩子 `mapPromptUsage` 精确换算为 T3 `TurnTokenUsage` 契约（`inputTokens` 含缓存读写，不完整时标 `partial`）。
     - **错误归类**：识别 `-32000 Authentication required` 触发登录引导，以及速率限制 / 额度耗尽错误归类为 `usage_limit`。
     - 维护能力先采用手动提示（`manualCommand: "mcode update"`），Text Generation 在 Wave 1 显式声明不支持（避免重型会话探测）。

2. **共享基础层最小 `// fork:` 钩子**
   - `packages/provider-acp/src/server/adapter.ts`：新增 1 个可选钩子 `mapPromptUsage`（约 6 行），允许专用 ACP flavor 覆盖每轮 `PromptResponse.usage` 到 `TurnTokenUsage` 的换算而不破坏其他 ACP flavor。
   - 跨包与端侧注册：`packages/contracts/src/{model,settings}.ts`、`packages/client-runtime/src/providerClients.ts`、`apps/server/src/{provider/{builtInDrivers,ProviderRegistry,providerStatusCache},policy/managedProviders,settingsSecrets}.ts`、`apps/web/src/fork/sidebar/sidebarPresentation.logic.ts`、`apps/web/src/components/settings/ProviderSettingsForm.tsx`、`apps/web/src/i18n/translations/*.json`、`apps/mobile/scripts/sync-context-chip-icons.mjs`（重新生成 `contextChipIcons.generated.ts` + PNG）及 `apps/mobile-nitro/src/ui/icons/chipIcons.ts`。
   - 文档与守卫：新增 `docs/user/providers-mcode.md`，并在 `fork/ci-twins.json` 为 `provider-mcode` 补齐跨包回归孪生规则。

## Capabilities

### New Capabilities

- `mcode-provider-core`: First-class MiniMax Code (`mcode`) dedicated ACP provider driver with profile/PTC instance settings, passive status & live model-catalog discovery, process-scoped permission and plan mode alignment, native `mcode/session/steer` steering, elicitation `__other` questionnaire consolidation, accurate per-turn cache-inclusive token usage mapping, and multi-surface icon/settings registration.

### Modified Capabilities

- （无既有 `openspec/specs/` 需求需要修改。）

## Assumptions

- **驱动标识名**：使用 `mcode`（显示名 `MiniMax Code`），既贴合本地 CLI 命令名，也避免与仓库既有的 `muse`（Meta Muse Code）产生任何视觉或命名混淆。
- **默认启用状态**：与 `kiro`、`omp`、`pi` 一致，默认 `enabled: false`（opt-in），用户在 Settings → Providers 开启后生效，不影响未安装 `mcode` 的机器。
- **Text Generation 暂不开启**：Wave 1 将 `supportsTextGeneration` 显式设为 `false`（与 `KiroDriver` 一致），避免额外实现无会话短生命周期 `mcode exec` 通道而拉宽范围；若后续需要可在 Wave 2 增补。
- **维护更新暂走手动提示**：`mcode update` 为整包 release 目录替换，Wave 1 先提供 `manual-only`（`manualCommand: "mcode update"`），不自动执行原地替换。
- **权限模式映射**：T3 `approval-required` → `mcode` `default`（Ask）；T3 `auto-accept-edits` → `mcode` `auto`（Auto，且客户端策略仅自动放行工作区内编辑）；T3 `full-access` → `mcode` `bypassPermissions`（Full access）。因 `mcode acp` 运行在 `permissionModeScope: "process"`，仅修改当前子进程内存态，不会改写 `~/.minimax/permission.json`。
- **Wave 1 不建单独 Epic Charter**：本 PR 聚焦 Wave 1 独立闭环交付；若后续启动 Wave 2（Delegation 子代理透视 / Usage SQLite 历史扫描 / Coding Plan 额度源 / 会话导入），再视并行 PR 数量决定是否补 `openspec/epics/mcode-ecosystem.md`。

## Out of Scope

- `mcode/session/delegation_*` 原生子代理树映射到 T3 子代理右侧面板与 Trace Observatory（归属 Wave 2）。
- 只读扫描 `~/.minimax/v2/sqlite/runtime-state.sqlite` 的 `local_runtime_token_usage` 接入 `/usage` Usage Dashboard（归属 Wave 2，届时处理 WAL 只读与缓存版本）。
- MiniMax Coding Plan `/v1/api/openplatform/coding_plan/remains` 额度源接入 Usage Limits（归属 Wave 2）。
- 终端会话扫描与导入（`AgentSessionScanner` 读取 `local_runtime_sessions`）（归属 Wave 2）。
- `mcode/session/goal/*`、`mcode/session/btw` 侧会话、`mcode/session/queue/*` 独立 UI，以及 `mcode update` 一键自更新与 `mcode` 文本生成模型支持（归属 Wave 2 或按需另立）。

## 上游同步冲突面

- **新增独立文件（0 上游冲突）**：
  - `openspec/changes/provider-mcode-wave1/{proposal.md,design.md,tasks.md,specs/mcode-provider-core/spec.md}`
  - `packages/provider-mcode/{package.json,tsconfig.json}`
  - `packages/provider-mcode/src/{client.ts,settings.ts,server.ts,testing.ts}`
  - `packages/provider-mcode/src/server/{paths,acpSupport,elicitation,modelCatalog,status,adapter,driver}.ts` 及对应 `*.test.ts`
  - `apps/server/replays/Mcode.replay.test.ts` 与 `apps/server/testkit/fixtures/...`（或独立 mcode 录播回放测试，遵循 `packages/provider-kiro` + `@t3tools/provider-acp/testing` 约定）
  - `apps/mobile/assets/context-chip-icons/provider-mcode.png`
  - `docs/user/providers-mcode.md`
- **上游文件最小 `// fork:` 钩子**：
  - `packages/provider-acp/src/server/adapter.ts`（新增可选 `AcpAdapterFlavor.mapPromptUsage` 钩子，~6 行）
  - `packages/contracts/src/model.ts`（`MCODE_DRIVER_KIND`、`DEFAULT_MODEL_BY_PROVIDER`、`PROVIDER_DISPLAY_NAMES`）
  - `packages/contracts/src/settings.ts`（`DEFAULT_DISABLED_PROVIDER_DRIVERS` 加 `"mcode"`）
  - `packages/client-runtime/{package.json,src/providerClients.ts}`（依赖与 `mcodeClient` 注册）
  - `apps/server/{package.json,src/provider/builtInDrivers.ts,src/provider/ProviderRegistry.ts,src/provider/providerStatusCache.ts,src/policy/managedProviders.ts,src/settingsSecrets.ts}`（依赖与 driver/client 注册）
  - `apps/web/src/fork/sidebar/sidebarPresentation.logic.ts`（`mcode` / `minimax-code` 图标别名映射，Fork 自有文件）
  - `apps/web/src/components/settings/ProviderSettingsForm.tsx`（`PACKAGE_FIELD_TEXT` 追加新增 `McodeSettings` 字段翻译条目）
  - `apps/web/src/i18n/translations/*.json`（新增设置文案 10 语翻译）
  - `apps/mobile/scripts/sync-context-chip-icons.mjs` + `apps/mobile/src/lib/contextChipIcons.generated.ts`（新增 `mcode` 图标生成）
  - `apps/mobile-nitro/src/ui/icons/chipIcons.ts`（新增 `provider-mcode` 图标映射）
  - `fork/ci-twins.json`（登记 `provider-mcode` 跨包孪生测试规则）
  - `pnpm-lock.yaml`（新 workspace 包解析更新）

## Surface Matrix

| Surface       | Status  | Notes                                                                                                                                                                                                                                                |
| ------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Web**       | Changed | Settings → Providers 出现一等 `MiniMax Code` 卡片与 `McodeSettings` 表单；模型选择器自动按 `subProvider` 分组并展示 `thinkingEffort` / `contextWindow`；聊天流支持 Plan 卡片、表单提问、原生 Steer 与每轮 Token HUD；侧栏识别 `mcode` 图标别名       |
| **Desktop**   | Changed | 随 Server + Web 一起打包；经核对 `apps/desktop/vite.config.ts` 的 `boot.ts` / `compileCache.ts` / `serverCompileCache.ts` / `preload.ts` 不导入 `@t3tools/provider-mcode`，无需修改 `deps.alwaysBundle`；Wave 1 收尾按 Dogfood Gate 本地构建试装验收 |
| **Mobile**    | Changed | 复用浏览器/RN 安全的 `@t3tools/provider-mcode/client`；同步 `apps/mobile`（`contextChipIcons.generated.ts` + PNG）与 `apps/mobile-nitro`（`chipIcons.ts`）的 `provider-mcode` 图标，确保移动端不缺图或回退占位符                                     |
| **Server**    | Changed | `builtInDrivers`、`ProviderRegistry`、`providerStatusCache`、`managedProviders`、`settingsSecrets` 最小钩子接入 `McodeDriver`；零 `ws.ts` 新协议方法改动                                                                                             |
| **Contracts** | Changed | 仅在 `model.ts` / `settings.ts` 登记 `mcode` driver 常量、默认模型 `"default"`、显示名与默认禁用集合；无破坏性 wire schema 变更，旧客户端兼容                                                                                                        |
| **Providers** | Changed | 新增 `packages/provider-mcode` 专用 ACP 驱动包；`packages/provider-acp` 增加可选 `mapPromptUsage` 钩子                                                                                                                                               |
| **i18n**      | Changed | `ProviderSettingsForm.tsx` 新增 `McodeSettings` 字段文案经 `vp run i18n:generate` 补齐全部语言包并通过 `vp run i18n:check`                                                                                                                           |

## Impact

- 让 T3 Lab (Extend) 原生拥有 MiniMax Code 一等接入：多 Profile 隔离、进程级权限对齐、真 mid-turn steer、HTTP MCP 注入、完整模型/思考/上下文窗口选项、表单提问整理与准确的每轮 Token 计数。
- 对上游同步低冲突：核心实现全部位于独立包 `packages/provider-mcode`，上游仓库文件仅保留标准化单行 `// fork:` 注册点与 1 个 `AcpAdapterFlavor` 可选钩子。
- 为 Wave 2（Delegation 子代理透视、SQLite 用量扫描、Coding Plan 额度源、会话导入）沉淀清晰稳定的 `paths.ts` 与 `McodeSettings` 契约底座。
