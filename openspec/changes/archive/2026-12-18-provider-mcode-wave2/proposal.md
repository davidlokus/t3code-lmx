# Proposal: MiniMax Code (`mcode`) Wave 2 — 本地用量扫描、应用内登录与官方历史会话导入

## Why

Wave 1（PR #75）已将 MiniMax Code (`mcode`) 以原生一等 ACP Provider 接入 T3 Lab (Extend)，但用户在三个高频原生体验上仍有断点：

1. **本地历史用量不可见**：`mcode` 在 `$MINIMAX_DATA_DIR/v2/sqlite/runtime-state.sqlite` 中持续记录了每次 LLM 调用的 token 用量，但 T3 `/usage` 面板尚未扫描该库，导致终端/桌面/T3 跑过的 `mcode` 历史消耗无法统计、分项目归因或计价。
2. **缺少应用内登录/登出闭环**：目前未登录时只能提示用户切回终端手动执行 `mcode login`，无法在 T3 设置页或引导页直接完成 MiniMax 中国区 / 国际区 OAuth Device Code 登录、MiniMax API Key 配置或登出。
3. **官方历史会话无法浏览与导入**：`mcode acp` 原生通告了 `loadSession: true` 与 `sessionCapabilities.list`（支持按 `cwd` 列出历史会话并在 `session/load` 中回放历史），但 `McodeDriver` 尚未暴露 `nativeSessions` 与 `acpSessionManagement`，设置页也只对 `acpRegistry` 渲染会话导入区块。

Wave 2 将补齐这三项能力，使 `mcode` 达到与内置旗舰 Provider 对齐的完整原生体验。

## What Changes

- **本地历史用量扫描（`packages/provider-mcode/src/server/usage.ts`）**：
  - 实现 `mcodeUsageReader`（`ProviderUsageReader<McodeSettings, ...>`，`kind: "scan"`，`provider: "mcode"`），以只读方式读取各实例对应 `<dataDir>/v2/sqlite/runtime-state.sqlite`（兼容 `MINIMAX_DATA_DIR` / `MAVIS_DATA_DIR` / `--profile` / `MINIMAX_PROFILE` 并按真实路径去重）。
  - 严格基于实测 `local_runtime_token_usage` 与 `local_runtime_sessions` 联表读取：`input_tokens` 已为未命中缓存输入（不重复扣减 `cache_read_tokens`），按物理数据库身份 + 响应行自增 `id` 去重（`mcode:${dbIdentity}:${id}`，避免多 profile 同行号碰撞），`cost_usd <= 0` 转为 `reportedCostUsd: null` 以交由 T3 定价表按 `rateModel` 估算，`model` 缺失的历史行保留为 `"unknown"`，并带 `cwd` 与会话标题归因。
  - 复用 `NodeSqliteClient` + `PRAGMA busy_timeout = 100` + `main`/`-wal` 纳秒级 stat 快照缓存与 `usage-mcode-cache-v1.json` 持久化缓存，瞬时坏库或锁冲突时保留 last-good 记录且不将其作为 `maxStaleMs` 新鲜缓存。
  - 在 `packages/contracts/src/usage.ts` 中通过独立增量字段 `ExtraUsageProviderKind` → `extraUsageProviders` 注册 `"mcode"`（不改既有 `LocalHistoryProviderKind` 的 `kimi`/`zai` 集合，确保 Wave 1 与更旧服务器无错解码 `UsageSummaryInput`），并同步更新 Server（`BUILT_IN_USAGE_DRIVERS`）、Web、Mobile 与 Mobile-Nitro 的用量呈现映射。
- **应用内认证与登出控制器（`packages/provider-mcode/src/server/auth.ts`）**：
  - 基于 `@t3tools/provider-core/server/providerAuthFlow` 实现 `makeMcodeAuth`，支持三种原生方式：
    1. `minimax-oauth-cn`（MiniMax Account · China）：拉起 `mcode login --no-browser --region cn`（附实例 `--profile`），流式解析 `Open: https://...` 与 `Code: XXXX-XXXX` 并发布标准 `deviceCode` 交互，本地与远程浏览器/移动端均可一键授权。
    2. `minimax-oauth-global`（MiniMax Account · Global）：拉起 `mcode login --no-browser --region global`，同上。
    3. `minimax-api-key`（MiniMax API Key）：通过 `credentials` 交互收集密钥，仅通过一次性子进程环境变量传入 `mcode provider set-minimax-key --api-key-env ...`（不进命令行参数、不写日志、不落 T3 设置明文）。
  - 实现 `logout`：执行 `mcode logout`（附实例 `--profile`）并清理实例状态与刷新快照。
  - 按实例规范化 `dataDir` 绑定 `credentialBinding`（同 profile 共享锁与刷新，不同 profile 严格隔离），并在 `status.ts` 中准确上报 `setup.canAuthenticate` 与 `auth.canLogout`。
- **官方 ACP 历史会话列表与导入（`packages/provider-mcode/src/server/sessions.ts` + `driver.ts` + `ProviderInstanceCard.tsx`）**：
  - 在 `status.ts` / `driver.ts` 中向已认证且安装正常的 `mcode` 实例发布 `nativeSessions: { canList: true, canLoad: true, canResume: true }`（由实时 ACP `initialize` 能力校准，禁用/未安装/未认证时不发布，避免后台触发无意义启动）。
  - 在 `sessions.ts` 中通过短生命周期 `AcpSessionRuntime` 实现 `listMcodeSessions`（调用 `session/list`，按契约上限校验 `sessionId` / `cwd` / `nextCursor`）与 `logoutMcode`，并在 `McodeDriver` 的 `ProviderInstance` 上挂载 `acpSessionManagement`（其余不支持的管理动作诚实返回 `*_unsupported`）。
  - 在 `apps/web/src/components/settings/ProviderInstanceCard.tsx` 与 `ProviderSettingsPanel.tsx` 中加最小 `// fork:` 钩子，允许 `driver === "mcode"` 复用现有 `<AcpSessionManagementSection>`，自动接通按项目列出（含 >256 条有界续页）、导入历史（经 `AcpRegistrySessions.importSession` → `AgentSessionImporter.importNativeHistory` → `mcode acp` `session/load` 回放）与 `Imported` 状态更新。
- **跨包守护、文档与测试**：
  - 补齐 `usage.test.ts`、`auth.test.ts`、`sessions.test.ts`、更新 `status.test.ts`、`driver.test.ts`、`AcpRegistrySessions.test.ts`、`ProviderInstanceCard` 视图测试，补充 `fork/ci-twins.json` 规则与 `docs/user/providers-mcode.md`。

## Capabilities

### New Capabilities

（无全新独立 capability；本次沿既有 `mcode-provider-core` capability 增量扩展 Wave 2 能力。）

### Modified Capabilities

- `mcode-provider-core`：扩展本地 SQLite 历史用量扫描、应用内 OAuth/API Key 认证与登出、以及官方 ACP 历史会话列表与导入要求。

## Multi-Surface Impact Assessment

| Surface                          | Impact            | Details                                                                                                                                                                                                         |
| -------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Contracts**                    | Yes               | `packages/contracts/src/usage.ts`：新增独立 `ExtraUsageProviderKind` → `extraUsageProviders` 编码 `"mcode"`（不改既有 `LocalHistoryProviderKind`，无需升 `USAGE_CONTRACT_VERSION`）                             |
| **Server**                       | Yes               | `apps/server/src/provider/builtInDrivers.ts` 将 `McodeDriver` 纳入 `BuiltInUsageReadersEnv` / `BUILT_IN_USAGE_DRIVERS`；`AcpRegistrySessions.ts` 已对任意带 `acpSessionManagement` 的驱动通用，无需改动         |
| **Providers (`provider-mcode`)** | Yes               | 新增 `usage.ts`、`auth.ts`、`sessions.ts` 及对应单测；扩展 `status.ts`、`driver.ts`、`server/index.ts`、`package.json`（如需子路径导出）                                                                        |
| **Web**                          | Yes               | `apps/web/src/components/usage/usageProviders.ts` 新增 `mcode` 品牌色与标签；`apps/web/src/components/settings/ProviderInstanceCard.tsx` 加 1 行 `// fork:` 钩子放行 `mcode` 渲染 `AcpSessionManagementSection` |
| **Desktop**                      | Indirect / Verify | 跟随 Server 与 Web 打包，通过本地 macOS DMG 构建 + `verify-mac-dmg.sh` + `smoke-desktop-app.ts` 验证                                                                                                            |
| **Mobile & Mobile-Nitro**        | Yes               | `apps/mobile/src/features/usage/{providerColors,usageProviders}.ts` 与 `apps/mobile-nitro/src/features/usage/{usageColors,usageProviders}.ts` 补全 `Record<UsageProviderKind, ...>`                             |
| **i18n**                         | Minimal / Check   | 复用现有 `AcpSessionManagementSection`、通用 `ProviderAuthDialog` 及默认 `"Session history"` 文案；如无新增待译字符串则零新增翻译，推送前仍必跑 `vp run i18n:check`                                             |

## Out of Scope

- 不新增 MiniMax 官方远端配额/额度（Usage Limits）HTTP 轮询接口（`mcode` 当前未提供公开稳定的余额 API，避免逆向未公开私有端点导致 Fragile 故障）。
- 不修改 `mcode` 自身的 SQLite 数据库结构，也绝不对 `~/.minimax/v2/sqlite/runtime-state.sqlite` 执行任何写入操作。
- 不实现 `deleteSession`（`mcode acp` 未通告 `session/delete` 能力）或 `listProviders`/`setProvider` 自定义上游供应商表单（Wave 2 聚焦认证、用量、历史导入闭环）。
- 不动 `~/.t3/userdata` 与继承的上游 `.github/workflows/*.yml`。

## Upstream Sync Conflict Surface

- **新增独立文件（零上游冲突）**：
  - `packages/provider-mcode/src/server/usage.ts` & `usage.test.ts`
  - `packages/provider-mcode/src/server/auth.ts` & `auth.test.ts`
  - `packages/provider-mcode/src/server/sessions.ts` & `sessions.test.ts`
- **Fork 自有文件更新**：
  - `packages/provider-mcode/src/server/{status,driver,status.test,driver.test}.ts`
  - `docs/user/providers-mcode.md`
  - `fork/ci-twins.json`
- **上游文件最小 `// fork:` 钩子（7 处单行/小块）**：
  - `packages/contracts/src/usage.ts`（新增 `ExtraUsageProviderKind` → `extraUsageProviders` 编码 `"mcode"`）
  - `apps/server/src/usage/UsageService.ts`（`SAFE_USAGE_ENV_KEYS` 与持久化摘要键纳入 `mcode` profile/目录配置）
  - `apps/server/src/provider/builtInDrivers.ts`（`BuiltInUsageReadersEnv` 与 `BUILT_IN_USAGE_DRIVERS` 注册 `McodeDriver`）
  - `apps/web/src/components/usage/usageProviders.ts`（新增 `mcode` 配色与标签）
  - `apps/web/src/components/settings/ProviderInstanceCard.tsx`（1 行放行 `driver === "mcode"` 渲染 `AcpSessionManagementSection`）
  - `apps/mobile/src/features/usage/{providerColors,usageProviders}.ts`（各 1 行 `mcode` 映射）
  - `apps/mobile-nitro/src/features/usage/{usageColors,usageProviders}.ts`（各 1 行 `mcode` 映射）

## Assumptions

1. `mcode` 历史用量扫描复用 T3 既有 `UsageAccessRequest` 授权机制（与 `opencode` / `omp` / `pi` 一致）：用户授权读取 `mcode` 会话历史后，`/usage` 即自动纳入 `mcode` 历史数据，不额外引入第二套权限开关。
2. `mcode` 的 `local_runtime_token_usage.cost_usd` 在 OAuth 托管套餐下恒为 `0.0`，按 `OpenCode` 同一惯例将 `cost_usd <= 0` 映射为 `reportedCostUsd: null`，使 T3 价格表可按 `rateModel`（去 `minimax/` 前缀并回退完整模型名）估算等效成本，未知模型诚实标记为 `unpriced` 而不伪造 `$0`。
3. 认证与历史导入沿用当前实例的 `binaryPath`、`profile` 与隔离后的 `processEnv`（含 `MINIMAX_DATA_DIR`），确保多实例不同 profile 间互不串号。
