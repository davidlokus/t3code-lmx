# Design: MiniMax Code (`mcode`) Wave 2

## Context

Wave 1（`packages/provider-mcode`）已打通 `mcode acp` 对话、模型目录、权限/Plan、原生 steer、问卷与单轮 token 计量。Wave 2 基于本机实测的 `mcode 0.8.9` 二进制、`~/.minimax/v2/sqlite/runtime-state.sqlite` 真实数据表、`mcode login --no-browser` / `mcode logout` / `mcode provider set-minimax-key` 真实输出，以及 `mcode acp` `session/list` + `session/load` 实测载荷，补齐三大原生闭环：

1. 本地 SQLite 历史用量扫描（`/usage`）
2. 应用内 OAuth（中国区 / 国际区 Device Code）与 API Key 认证及登出
3. 官方历史会话浏览与无损导入 T3 线程

## Provider Payload Truth Table (`LESSONS.md #5a`)

以下字段均已在 2026-12-18 对本机 `mcode 0.8.9` 二进制、只读 `~/.minimax/v2/sqlite/runtime-state.sqlite` 及隔离临时目录实测采样确认（凭据值全部脱敏/未读）：

| Capability / Source         | Endpoint / File / Command                                               | Observed Fields & Types (Verified)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Empty / `0` / Unstarted / Error Behavior                                                                                                                                                                     | Cadence / Resource Strategy                                                                                                  |
| --------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| **Data dir & profile**      | `mcode` `chunk-JN44F5IK.js` (`gg()`, `Yl()`, `fo()`, `Ze()`)            | 优先级：`MINIMAX_DATA_DIR` / `MAVIS_DATA_DIR` > `--profile <name>` / `MINIMAX_PROFILE`（`"default"` 或空 → `~/.minimax`，合法 profile → `~/.minimax-<name>`）；DB 位于 `<dataDir>/v2/sqlite/runtime-state.sqlite`                                                                                                                                                                                                                                                                                                                                                                                                                | 缺省或无效目录 fail-soft（返回 `missing` / `files: null`）                                                                                                                                                   | 纯本地路径解析，0 子进程                                                                                                     |
| **Token usage DB**          | `sqlite3` `local_runtime_token_usage`（实测 984 行）                    | `id` (INT PK), `session_id` (TEXT), `agent_name` (TEXT), `framework_type` (TEXT, `'pi-agent'`), `turn_id` (TEXT, 同轮多行共享), `model` (TEXT nullable, 如 `'minimax/MiniMax-M4'`, `'minimax/DeepSeek-Flash'`, `'minimax/MiniMax-M3.1-Flash'`, 50 行旧数据为 `NULL`), `ts` (INT, Unix **ms**), `input_tokens` (INT, **已不含 cache**，实测 `input + output + cache_read + cache_write === raw.totalTokens` 且 942/984 行 `input_tokens < cache_read_tokens`), `output_tokens` (INT), `reasoning_tokens` (INT), `cache_read_tokens` (INT), `cache_write_tokens` (INT), `cost_usd` (REAL, 实测 OAuth 套餐全为 `0.0`), `raw` (JSON) | 缺失库返回 `files: null, status: "ok"`；缺表或坏库返回 `status: "partial"`；`cost_usd <= 0` 映射 `reportedCostUsd: null`；`model` 为空映射 `"unknown"`；`dedupeKey = "mcode:" + id`（绝不按 `turn_id` 去重） | 只读 `NodeSqliteClient` + `PRAGMA busy_timeout = 100` + 纳秒 stat(`main`+`-wal`) 内存快照 + `usage-mcode-cache-v1.json` 落盘 |
| **Session metadata DB**     | `sqlite3` `local_runtime_sessions`（实测 37 行，join 覆盖率 984/984）   | `session_id` (TEXT PK), `workspace_dir` (TEXT), `project_workspace_dir` (TEXT), `title` (TEXT), `created_at_ms` (INT), `updated_at_ms` (INT)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 无 `local_runtime_sessions` 表时降级不报错，仅省略 `cwd` 与 `sessionTitles`                                                                                                                                  | 随用量 DB 同一次只读连接查询                                                                                                 |
| **OAuth Device Code login** | `mcode login --no-browser --region <cn\|global> [--profile <name>]`     | 输出：`Open: https://account.minimax.cn/oauth-authorize?user_code=XXXX-XXXX&...`（global 为 `account.minimax.io`）、`Code: XXXX-XXXX`、`Waiting for authorization…`                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 退出码非 0 报有限截断的诊断文本；超时/取消立即杀子进程组                                                                                                                                                     | 按用户手动触发，默认超时 300s                                                                                                |
| **API key setup**           | `mcode provider set-minimax-key --api-key-env <ENV> [--profile <name>]` | 退出码 0 输出 `MiniMax API Key saved and selected.`，`mcode provider list` 立刻切为 `* minimax_api active`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 缺环境变量或空值前拒绝执行；不将密钥放 argv 或日志                                                                                                                                                           | 单次短命令（15s 超时）                                                                                                       |
| **Logout**                  | `mcode logout [--profile <name>]`                                       | 退出码 0，已登出时仍幂等返回 `Already signed out of MiniMax.`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 非 0 时透传安全摘要                                                                                                                                                                                          | 单次短命令（15s 超时）                                                                                                       |
| **ACP session/list & load** | `mcode acp` `initialize` + `session/list` + `session/load`              | `agentCapabilities`: `loadSession: true`, `sessionCapabilities: { list: {}, fork: {}, resume: {}, close: {} }`；`session/list({ cwd })` 返回 `{ sessions: [{ sessionId, cwd, title, updatedAt }], nextCursor? }`；`session/load` 回放 `user_message_chunk` / `agent_thought_chunk` / `agent_message_chunk`                                                                                                                                                                                                                                                                                                                       | `mcode acp` 无 `delete` 能力（`canDelete` 保持 `false`）；未认证时 `-32000` 归类为 `authentication_failed`；光标/ID 超上限拒绝而非静默截断                                                                   | 仅用户手动点击「Load sessions」时起一次短生命周期 `mcode acp`，结束后 stdin EOF 优雅关闭                                     |

## 4-Quadrant Defense Matrix (`LESSONS.md #9 / #14 / #15`)

| Quadrant                                         | Concrete Design & Test Assertion                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Legacy server missing optional fields**     | `"mcode"` 放入 `packages/contracts/src/usage.ts` 独立的增量字段 `ExtraUsageProviderKind` → `extraUsageProviders`，不改动既有的 `LocalHistoryProviderKind`（`kimi`/`zai`），从而确保 Wave 1 服务器与更旧的上游服务器都会忽略未知字段而无错解码 `UsageSummaryInput`；不抬高 `USAGE_CONTRACT_VERSION`。                   |
| **2. Probe / async failure retains last-good**   | `mcodeUsageReader` 遵循 `fromMemory` / `maxStaleMs` 与 `dbSnapshotCache`；坏库/缺表返回 `status: "partial"` 而不抛致命错；认证失败或取消不覆盖用户既有配置；`session/list` 失败通过 `AcpRegistryOperationError` 显式回传，不影响已有线程或模型缓存。                                                                   |
| **3. Multi-account / multi-instance isolation**  | `auth.ts` 的 `credentialBinding.key` 绑定到实例规范化 `realPath(dataDir)`（隔离 `--profile` / `MINIMAX_DATA_DIR`，避免 `LESSONS.md #6` 跨 profile 串号）；`usage.ts` 对多个实例解析出的规范化 `dataDir` 去重（同库不双计，异库各扫各的）；`set-minimax-key` 密钥仅注入子进程单次环境变量，不触及宿主环境与持久化设置。 |
| **4. Cache / storage versioning & invalidation** | 独立持久化缓存文件命名为 `usage-mcode-cache-v1.json`（不与 `usage-scan-cache-v*.json` 或 `usage-opencode-cache-v1.json` 碰撞）；以 `dev:ino:birthtimeNs` + `main`/`-wal` 的 `size:mtimeNs:ctimeNs` 联合作为快照戳，DB 变更或 `VACUUM` 立即失效重扫；损坏缓存 JSON 静默忽略并全量重建。                                 |

## Architecture Decisions & Module Boundaries

### 1. Local Usage Scanner (`packages/provider-mcode/src/server/usage.ts`)

- **公共导出**：`mcodeUsageReader`（`ProviderUsageReader<McodeSettings, McodeUsageReaderEnv>`）、`McodeUsageReaderEnv`、`readMcodeUsage`、`awaitMcodeUsageCachePersisted`（用于单测验证落盘缓存）与 `resetMcodeUsageCachesForTests`（或测试直接用独立临时目录避免测试导出污染 `knip` — 严格遵守导出纪律：只导出消费方与明确测试契约所需的最小符号，内部 helper 均不导出！）。
- **路径解析**：直接复用 `paths.ts` 的 `resolveMcodeDataDir` + `buildMcodeAcpArgs`（支持用户在 `profile` 字段或 `launchArgs` 中写 `--profile`，以及实例环境中的 `MINIMAX_DATA_DIR` / `MAVIS_DATA_DIR` / `MINIMAX_PROFILE`）。通过 `fs.stat` 跟随符号链接（遵守 `LESSONS.md #15b`）。
- **模型定价格局**：
  - `model` 保留原始修剪值（空/NULL 回退 `"unknown"`）。
  - `rateModel`：若 `model` 带 `"minimax/"` 前缀（如 `"minimax/MiniMax-M4"`、`"minimax/DeepSeek-Flash"`），提供去前缀后的裸名作为 `rateModel`，这样 `usagePricing.ts` 的 `recordRate` 会先查裸名（命中 `deepseek/deepseek-flash` 等一级别名），未命中时自动回退查原始 `minimax/...` 键，两种 LiteLLM 键名格式全部兼容。
- **跨面注册**：
  - `packages/contracts/src/usage.ts`: `ExtraUsageProviderKind = Schema.Literals(["mcode"])` 编码入独立可选字段 `extraUsageProviders`（`// fork:`），不改既有 `LocalHistoryProviderKind`。
  - `packages/provider-mcode/src/server/driver.ts`: `McodeDriver.usage = mcodeUsageReader`，并扩展 `McodeDriver` 类型参数 `<McodeSettings, McodeDriverEnv, McodeUsageReaderEnv>`。
  - `apps/server/src/provider/builtInDrivers.ts`: `McodeDriver` 加入 `BuiltInUsageReadersEnv` 与 `BUILT_IN_USAGE_DRIVERS`。
  - `apps/web/src/components/usage/usageProviders.ts`: 新增 `mcode: { label: "MiniMax Code", color: "#e5484d", driverKind: ProviderDriverKind.make("mcode") }`（与 MiniMax 品牌色协调、与其余 11 个 Provider 色相清晰区分）。
  - `apps/mobile/src/features/usage/{providerColors,usageProviders}.ts` 与 `apps/mobile-nitro/src/features/usage/{usageColors,usageProviders}.ts`: 同步补全 `mcode` 配色与标签。

### 2. In-App Auth Controller (`packages/provider-mcode/src/server/auth.ts`)

- **公共导出**：`makeMcodeAuth`、`runMcodeLogout`（供 `sessions.ts` 复用）。
- **登录方式 (`METHODS`)**：
  1. `minimax-oauth-cn`: `{ id: "minimax-oauth-cn", name: "MiniMax Account (China)", description: "Sign in via account.minimax.cn", type: "agent" }`
  2. `minimax-oauth-global`: `{ id: "minimax-oauth-global", name: "MiniMax Account (Global)", description: "Sign in via account.minimax.io", type: "agent" }`
  3. `minimax-api-key`: `{ id: "minimax-api-key", name: "MiniMax API Key", description: "Save an API key in MiniMax Code", type: "credentials" }`
- **Device Code 流式解析**：
  - 拉起 `mcode login --no-browser --region <cn|global>`（带 `buildMcodeProfileCliArgs` 与 `sanitizeMcodeEnvironment` 产出环境）。
  - 逐块读取 stdout/stderr（去 VT 控制符，设缓冲区上限 `16_384` 字节），匹配 `Open:\s*(https://\S+)` 与 `Code:\s*([A-Za-z0-9-]{4,64})`；两者齐备即调用 `context.setInteraction({ type: "deviceCode", id: "deviceCode", url, userCode })`。
  - 严格校验 `new URL(url).protocol === "https:"`，防止任意协议注入。
  - 进程退出码为 `0` 后进入 `context.verifying` 并调用 `onChanged()`（清 `liveCatalogRef.authRejection` + 触发 `snapshot.refresh`）。
  - 若 `Scope` 取消或超时，Effect `ChildProcess` 作用域自动终止子进程并回收，不留孤儿进程。
- **API Key 流**：
  - 调用 `context.setInteraction({ type: "credentials", id: "apiKey", fields: [{ name: "apiKey", label: "MiniMax API key", secret: true }] }, respond)`。
  - 收到非空 `apiKey` 后进入 `context.verifying`，调用 `mcode provider set-minimax-key --api-key-env T3_MCODE_LOGIN_API_KEY`（子进程 env 临时注入 `T3_MCODE_LOGIN_API_KEY: apiKey`，绝不写入参数或错误消息）。
  - 成功后调用 `onChanged()`。
- **Sign-Out (`logout`)**：
  - 运行 `mcode logout`（附 `--profile`），退出码 `0` 时清理 `liveCatalogRef` 中已缓存的认证态并调用 `onChanged()`。
- **`status.ts` 对齐**：
  - 在 `buildMcodeSnapshot` 中设置 `setup: { canInstall: false, canAuthenticate: input.canAuthenticate }`（当 `settings.enabled && probe.installed && argsResult.ok` 且未配置 `apiKeyRegion` + `MCODE_PROVIDER_API_KEY` 覆盖时为 `true`）。
  - `resolveMcodePassiveAuth` 仅在 OAuth 已认证且无显式 API Key 覆盖时设 `canLogout: true`，其他状态显式设 `canLogout: false`。

### 3. Official ACP Session List & Import (`packages/provider-mcode/src/server/sessions.ts`)

- **公共导出**：`listMcodeSessions`（以及 `makeMcodeSessionManagement`）。
- **实现策略**：
  - 复用 `makeMcodeAcpRuntime` 启动短生命周期 `mcode acp`（不注入 MCP，不自动触发 `authenticate` 除非实例显式配了 `apiKeyRegion` + `MCODE_PROVIDER_API_KEY`，`stdin: "pipe"`）。
  - 调用 `runtime.initialize()` 获取真实 `agentCapabilities`（`loadSession`、`sessionCapabilities.resume`），再调用 `runtime.listSessions(cursor)`。
  - 按 `AcpRegistryProbe` 同等安全边界校验 `sessionId`（≤1024）、`cwd`（≤4096）、`title`（≤1024）、`updatedAt`（≤128）、`nextCursor`（≤`ACP_REGISTRY_SESSION_CURSOR_MAX_LENGTH`），映射为 `AcpRegistryListSessionsResult`。
  - 正常结束后通过 `Effect.scoped` 关闭 `stdin` 等待 `mcode acp` 优雅退出。
  - 在 `status.ts` 中：当 `settings.enabled && installed && argsResult.ok && auth.status === "authenticated"` 时，快照附加 `nativeSessions: liveState.nativeSessions ?? { canList: true, canLoad: true, canResume: true }`（若本机已跑过实时 ACP `initialize` 则直接以实测 `agentCapabilities` 为准）。
  - 在 `driver.ts` 中：为 `ProviderInstance` 挂载 `acpSessionManagement`，接通 `listSessions` 与 `logout`，并对 `deleteSession` / `listProviders` / `setProvider` / `disableProvider` 诚实返回带 `*_unsupported` reason 的 `AcpRegistryOperationError`。
  - 在 `apps/web/src/components/settings/ProviderInstanceCard.tsx` 中将 `liveProvider?.driver === "acpRegistry"` 放宽为 `(liveProvider?.driver === "acpRegistry" || liveProvider?.driver === "mcode")`（加 `// fork:` 注释）。

## Risks & Trade-offs

- **SQLite 并发读写锁**：`mcode` 终端或后台任务可能在 T3 扫描时正写入 `runtime-state.sqlite`（WAL 模式）。缓解：严格以 `readonly: true` 打开并设 `PRAGMA busy_timeout = 100`，任何锁/读错降级为 `status: "partial"`，永不阻塞主服务也永不写 DB。
- **单轮多调用与多库去重（`LESSONS.md #15a`）**：实测确认同一 `turn_id` 对应多条不同 LLM 请求记录；坚持按 `mcode:${dbIdentity}:${row.id}`（物理数据库身份 + 行级主键）去重，确保单轮多调用与多 profile 独立数据库均不被误合并。
- **跨包契约与孪生测试（`LESSONS.md #11c`）**：新增 `UsageProviderKind` 字面量 `"mcode"` 会触发 `usageMerge` / `usage` / `UsageService` / Web & Mobile 映射检查；须在 `fork/ci-twins.json` 中补登孪生规则并在推送前运行 `node fork/scripts/run-twins.mjs origin/lmx-lab`。
- **OAuth 登录子进程泄漏**：用户中途关闭 Auth 弹窗或超时时必须终止 `mcode login` 子进程；通过 Effect `Scope` 绑定 `ChildProcess` 句柄并在单测中验证取消后进程已退出。
