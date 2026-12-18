# Tasks: MiniMax Code (`mcode`) 原生接入 Wave 1 — 专用 ACP 驱动与核心闭环

## 1. 包脚手架、配置契约与路径/参数单一事实源（`packages/provider-mcode`）

- [x] 1.1 创建 `packages/provider-mcode/{package.json,tsconfig.json}` 与 `src/{settings.ts,client.ts,server.ts,testing.ts}`：定义默认禁用（opt-in）的 `McodeSettings`（`binaryPath`、`profile`、`ptcMode`、`launchArgs`、`customModels`）与浏览器/RN 安全的 `mcodeClient`（含 `MiniMax Code` 矢量品牌图标与 `MCODE_PROVIDER_API_KEY` 敏感环境变量提示），在 `packages/client-runtime/package.json` 与 `apps/server/package.json` 接入 `@t3tools/provider-mcode: workspace:*` 并运行 `vp i` 对齐锁文件；验证 `vp run --filter @t3tools/provider-mcode typecheck` 通过
- [x] 1.2 实现 `packages/provider-mcode/src/server/paths.ts` 及 `paths.test.ts`：实现 `isValidMcodeProfileName`（对齐 `mcode 0.8.9` 官方正则与 Windows 保留名规则）、`resolveMcodeDataDir`（`"default"`/空值 → `~/.minimax`，命名 profile → `~/.minimax-<name>`）、`resolveMcodeExecutable`（显式 `binaryPath` → `PATH` → POSIX `~/.minimax-code/bin/mcode` shim 跟随软链检测，绝不猜版本号目录）与 `buildMcodeAcpArgs`（含 `profile`/`ptcMode` 与 `launchArgs` 冲突快速失败校验）；运行 `vp test run packages/provider-mcode/src/server/paths.test.ts` 全绿

## 2. 共享 ACP 用量钩子与 MCode 专用 ACP 适配层（`packages/provider-acp` + `packages/provider-mcode`）

- [x] 2.1 在 `packages/provider-acp/src/server/adapter.ts` 的 `AcpAdapterFlavor` 添加最小 `// fork:` 可选钩子 `mapPromptUsage`（未提供时 100% 沿用现有 `acpPerTurnPromptUsage`），在 `packages/provider-acp/src/server/adapter.test.ts` 补一条单元测试验证 `mapPromptUsage` 优先生效且缺省时保持既有行为；运行 `vp test run packages/provider-acp/src/server/adapter.test.ts` 全绿
- [x] 2.2 实现 `packages/provider-mcode/src/server/modelCatalog.ts` 与 `elicitation.ts` 及对应单测（`modelCatalog.test.ts`、`elicitation.test.ts`）：解析 `mcode provider list --json` 自定义模型与 `session/new` / `config_option_update` 的 `_meta["minimax-code/model"]`（提取 `providerName` 为 `subProvider`、`contextLimit`、`contextWindowOptions`、`contextWindowOptionHints` 与含 `"default"` 项的 `thinking.effortOptions`）；实现 `extractMcodeElicitationForm`（合并 `<stepId>` + `<stepId>__other` 单选表单，多选/未知表单退回标准解析）与 `extractMcodePermissionQuestion`（仅匹配 `kind: "other"` + `questionnaire:` 前缀帧，不误伤工具审批）；运行 `vp test run packages/provider-mcode/src/server/modelCatalog.test.ts packages/provider-mcode/src/server/elicitation.test.ts` 全绿
- [x] 2.3 实现 `packages/provider-mcode/src/server/{acpSupport.ts,adapter.ts}` 与 `adapter.test.ts`（接入 `@t3tools/provider-testing/adapterHarness`、`adapterContract` 与 `@t3tools/provider-acp/testing` 的 `makeAcpContractDriver` / `AcpScript`）：实现进程级 `permissionMode` 策略映射（`default` / `auto` / `bypassPermissions`）、`"default"` 模型哨兵保护、`thinkingEffort` / `contextWindow` 懒广告写入、HTTP MCP（`mcpOverHttp: true`）、Plan Mode + Markdown `plan_update`、`supportsRollback: false`、`initialize` 启用 `minimax-code/extensions` v1 并接入 `mcode/session/steer`（含图片附件防静默丢图与 `prompt-turn-stopping`/`settling` 退化）、`mapMcodePromptUsage`（`inputTokens + cachedReadTokens + cachedWriteTokens` 与 `usageIncomplete -> partial`）、`-32000` 登录引导与 `usage_limit` 归类；运行 `vp test run packages/provider-mcode/src/server/adapter.test.ts` 全绿

## 3. 被动状态探测、显式刷新与驱动装配（`packages/provider-mcode`）

- [x] 3.1 实现 `packages/provider-mcode/src/server/{status.ts,driver.ts}` 及 `status.test.ts` / `driver.test.ts`：被动探针仅跑 `mcode --version` + `mcode provider list --json` + 跟随软链 OAuth 文件存在性检测（严禁触发 `session/new` 或读取密钥内容）；`refreshModels()` 在隔离临时空目录执行 `mcode acp` `initialize` → `session/new(mcpServers: [])` → `session/close` 并优雅释放进程；运行中会话通过 `onSessionConfigurationUpdate` / `onAvailableCommandsUpdate` 热更新模型目录、Slash 命令（含 `/compact`）与 Skills；配置 `manual-only` 维护（`mcode update`）与 `supportsTextGeneration: false`；运行 `vp test run packages/provider-mcode/src/server/status.test.ts packages/provider-mcode/src/server/driver.test.ts` 全绿

## 4. 跨包注册、多端图标、本地化文案、回放测试与文档（`contracts` / `client-runtime` / `server` / `web` / `mobile` / `docs`）

- [x] 4.1 完成共享契约与服务端最小 `// fork:` 注册：`packages/contracts/src/{model.ts,settings.ts}`（`MCODE_DRIVER_KIND`、默认模型 `"default"`、显示名 `"MiniMax Code"`、默认禁用集合）、`packages/client-runtime/src/providerClients.ts`、`apps/server/src/{provider/{builtInDrivers.ts,ProviderRegistry.ts,providerStatusCache.ts},policy/managedProviders.ts,settingsSecrets.ts}`（含 `shouldRetainMissingProviderModels` 保留已发现模型）；验证 `vp run --filter @t3tools/contracts --filter @t3tools/client-runtime --filter t3 typecheck` 通过
- [x] 4.2 补齐跨包回放/集成测试与孪生守卫：新增基于真实采样帧的回放契约测试（覆盖 `initialize`、`session/new`、`configOptions`、`set_mode`、`plan_update`、`usage_update`、`PromptResponse.usage` 缓存口径、`mcode/session/steer`、`elicitation/create`、`session/fork`），并在 `fork/ci-twins.json` 登记 `mcode-acp-adapter` 孪生规则；运行 `node fork/scripts/run-twins.mjs origin/lmx-lab` 与 `vp test run fork/scripts/run-twins.test.mjs` 全绿
- [x] 4.3 完成 Web / Mobile / Mobile-Nitro 注册、i18n 与文档：更新 `apps/web/src/fork/sidebar/sidebarPresentation.logic.ts`（`mcode` / `minimax-code` 别名）、`apps/web/src/components/settings/ProviderSettingsForm.tsx`（`PACKAGE_FIELD_TEXT` 补齐 `McodeSettings` 字段文案）、运行 `vp run i18n:generate` 并补全全部 Web 语言包翻译通过 `vp run i18n:check`；更新 `apps/mobile/scripts/sync-context-chip-icons.mjs` 重新生成 `contextChipIcons.generated.ts` + `provider-mcode.png` 并同步 `apps/mobile-nitro/src/ui/icons/chipIcons.ts`；新增 `docs/user/providers-mcode.md`

## 5. Verification & Fork Closeout

- [x] 5.1 执行「Broken by hand」手工证伪并记录失败原因（验证完立即恢复）：
  - 手工破坏 `mapMcodePromptUsage` 中 `cachedReadTokens` / `cachedWriteTokens` 累加逻辑，确认 `adapter.test.ts` 用量契约测试真实 `FAIL`；
  - 手工破坏 `extractMcodeElicitationForm` 的 `__other` 伴生字段校验或 `paths.ts` 的冲突参数守卫，确认对应单测真实 `FAIL`
- [x] 5.2 按 `.agents/skills/t3lab-dev/references/fork-gates.md` 运行完整 Pre-Review / Pre-Push 重门禁（快循环全绿后再跑一次）：
  - `vp run check:changed origin/lmx-lab`
  - `node fork/scripts/run-twins.mjs origin/lmx-lab`
  - `vp test run packages/shared/src/forkIdentity.guard.test.ts`
  - `vp run i18n:check`
  - `vp run knip:check`（核对无冗余导出与死代码）
- [x] 5.3 执行跨模型只读 Review（Author ≠ Reviewer）与 `openspec-verify-change provider-mcode-wave1`，闭环所有发现
- [x] 5.4 执行本地真机 Dogfood 试装验收（**严禁设置 `T3CODE_DESKTOP_UNTRUSTED_BUNDLE=true`**，绝不触碰 `~/.t3/userdata`）：运行 `bash fork/scripts/install-local-mac.sh <version>`，在安装版 `/Applications/T3 Lab (Extend).app` 中启用 `MiniMax Code`，实测被动状态、模型刷新与来源分组、Thinking effort / Context window 切换、权限模式切换（验证 `~/.minimax/permission.json` 未被改写）、Plan 模式卡片、原生 Steer、提问表单与 Turn Token HUD
- [x] 5.5 整理三段式审计证据（`Verified` / `Broken by hand` / `Not tried`），验收通过后执行 `openspec-archive-change provider-mcode-wave1`、更新 `FORK-LEDGER.md` 分叉改动台账、复盘 `LESSONS.md`（如有 0–2 条新教训），待用户指示提 PR 并合入后用 `node fork/scripts/worktree-task.mjs close provider-mcode` 回收 worktree
