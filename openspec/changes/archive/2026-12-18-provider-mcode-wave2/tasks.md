# Tasks: MiniMax Code (`mcode`) Wave 2

## 1. 本地历史用量扫描与跨面用量注册

- [x] 1.1 在 `packages/contracts/src/usage.ts` 中通过独立增量字段 `ExtraUsageProviderKind` → `extraUsageProviders` 注册 `"mcode"`（`// fork:`），保持 Wave 1 与旧服务器的向后兼容解码，并补充/复验契约单测
- [x] 1.2 实现 `packages/provider-mcode/src/server/usage.ts`（`mcodeUsageReader`）：只读 `NodeSqliteClient` 扫描 `<dataDir>/v2/sqlite/runtime-state.sqlite` 的 `local_runtime_token_usage` 与 `local_runtime_sessions`、按规范化 `dataDir` 去重、按 `mcode:<dbIdentity>:<id>` 去重、修正 `cost_usd <= 0 -> null` 与 `rateModel` / `"unknown"`、支持物理 DB `main`+`-wal` 纳秒 stat 缓存与 `usage-mcode-cache-v1.json` 落盘
- [x] 1.3 在 `packages/provider-mcode/src/server/driver.ts`、`apps/server/src/provider/builtInDrivers.ts` 注册 `McodeDriver.usage`，并在 Web（`apps/web/src/components/usage/usageProviders.ts`）、Mobile（`apps/mobile/src/features/usage/{providerColors,usageProviders}.ts`）与 Mobile-Nitro（`apps/mobile-nitro/src/features/usage/{usageColors,usageProviders}.ts`）补全 `mcode` 用量呈现
- [x] 1.4 编写 `packages/provider-mcode/src/server/usage.test.ts` 覆盖真实表结构解析、同 turn 多行不误去重、0 成本回退计价、NULL 模型保底、多 profile 隔离与同路径去重、缓存命中与 DB 变更失效、缺失/坏库 fail-soft 与软链跟随

## 2. 应用内认证与登出控制器

- [x] 2.1 实现 `packages/provider-mcode/src/server/auth.ts`（`makeMcodeAuth`、`runMcodeLogout`）：基于 `ProviderAuthFlow.make` 支持 `minimax-oauth-cn` / `minimax-oauth-global` Device Code 流式解析、`minimax-api-key` 单次环境变量写入、`logout` 清理，以及基于规范化 `dataDir` 的 `credentialBinding`
- [x] 2.2 更新 `packages/provider-mcode/src/server/status.ts` 与 `driver.ts`：上报 `setup.canAuthenticate`、`auth.canLogout`（OAuth 活跃时为 `true`），挂载 `instance.auth`，并在登录/登出成功后清空过期的 `authRejection` 并刷新快照
- [x] 2.3 编写 `packages/provider-mcode/src/server/auth.test.ts` 覆盖 CN/Global device-code 解析、取消终止子进程、非 https URL 拒绝、API Key 仅经 env 传入（不出现在 argv）、logout 与错误透传

## 3. 官方 ACP 历史会话列表与导入

- [x] 3.1 实现 `packages/provider-mcode/src/server/sessions.ts`（`listMcodeSessions`、`makeMcodeSessionManagement`）：基于 `makeMcodeAcpRuntime` 执行短生命周期 `initialize` → `session/list`，校验 ID/路径/游标边界，并对不支持的删除/配置动作返回 `*_unsupported`
- [x] 3.2 更新 `packages/provider-mcode/src/server/status.ts`、`driver.ts` 与 `apps/web/src/components/settings/ProviderInstanceCard.tsx`（1 行 `// fork:` 钩子）：为已认证实例发布 `nativeSessions` 并挂载 `acpSessionManagement`，让设置页复用 `AcpSessionManagementSection` 完成列表与导入
- [x] 3.3 编写 `packages/provider-mcode/src/server/sessions.test.ts` 并补充 `status.test.ts`、`driver.test.ts` 与 `ProviderInstanceCard` 视图测试，覆盖会话列表、分页游标校验、`-32000` 鉴权错误、未认证隐藏 `nativeSessions` 与设置页渲染

## 4. 守护、文档、审查与交付

- [x] 4.1 更新 `fork/ci-twins.json` 与 `docs/user/providers-mcode.md`，补齐 Wave 2 跨包孪生规则与用户说明（本地用量、应用内登录、官方历史会话导入）
- [x] 4.2 跑通全套本地门禁（`vp run check:changed origin/lmx-lab`、`node fork/scripts/run-twins.mjs origin/lmx-lab`、`forkIdentity.guard.test.ts`、`vp run i18n:check`、`vp run knip:check`），执行至少 2 项手工破坏测试（`Broken by hand`），完成异构只读跨模型审查至 `VERDICT: PASS`
- [x] 4.3 本地构建并覆盖安装 macOS DMG Dogfood 验证（`bash fork/scripts/install-local-mac.sh`）并跑通真机冒烟
- [x] 4.4 归档 OpenSpec（同步主 Spec `openspec/specs/mcode-provider-core/spec.md`）、更新 `FORK-LEDGER.md`、审计 `LESSONS.md`、提 PR 至 `davidlokus/t3code-lmx`（`--base lmx-lab`）、过 Fork CI、锁 SHA squash-merge 并回收 worktree
