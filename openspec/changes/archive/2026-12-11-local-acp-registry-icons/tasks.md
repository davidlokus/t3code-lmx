# Tasks

## 1. 服务端与多端保留本地 ACP 官方图标身份

- [x] 1.1 更新 `packages/provider-acp-registry/src/server/driver.ts` 的 `baseSnapshot`，对携带合法 `agentId` 的 `source: "local"` 实例同样解析输出 `iconUrl`（空 `agentId` 保持无 `iconUrl`），并在 `packages/provider-acp-registry/src/server/driver.test.ts` 补齐单测。验证：`vp test run packages/provider-acp-registry/src/server/driver.test.ts`
- [x] 1.2 更新 `apps/web/src/providerInstances.ts`、`apps/web/src/components/settings/ProviderInstanceCard.tsx`、`apps/web/src/components/workflows/WorkflowRunFeed.tsx`、`apps/web/src/components/onboarding/WelcomeAgentSetup.tsx` 与 `apps/mobile/src/{lib/modelOptions.ts,features/threads/{SubagentRow.tsx,thread-handoff-row.tsx,thread-subagent-group.tsx}}`，停止因 `source === "local"` 清空 `agentId` / `registryIconUrl`，并在 `apps/web/src/providerInstances.test.ts` 补齐本地 ACP 保留图标与 badge 隔离的回归测试。验证：`vp test run apps/web/src/providerInstances.test.ts`

## 2. 内联官方 ACP Registry SVG 图标

- [x] 2.1 新增 `apps/web/src/fork/acpRegistryIcons.tsx`，内联官方 ACP Registry CDN 对应 `grok-build`、`kimi`、`kimi-code`、`cursor`、`factory-droid`、`devin` 的单色 `currentColor` SVG，并在 `apps/web/src/components/settings/AcpRegistryIcon.tsx` 通过最小 `// fork:` 钩子优先命中内联图标（未命中 URL 走原 CDN + CacheStorage 流程）。
- [x] 2.2 在 `apps/web/src/components/settings/AcpRegistryIcon.test.ts` 与浏览器测试中验证内联官方图标零网络渲染、浅深色无裁切、未知官方 URL 仍走 CDN 以及纯自定义无 `agentId` 本地 ACP 仍显示通用 ACP 图标。验证：`vp test run apps/web/src/components/settings/AcpRegistryIcon.test.ts apps/web/src/components/chat/ProviderModelPicker.browser.test.tsx apps/web/src/components/settings/ProviderInstanceCard.environment.browser.test.tsx`

## 3. Verification & Fork Closeout

- [x] 3.1 运行 `vp run check:changed origin/lmx-lab`、`node fork/scripts/run-twins.mjs origin/lmx-lab` 与 `vp test run packages/shared/src/forkIdentity.guard.test.ts` 全部通过
- [x] 3.2 按需完成条件门禁（真实 Web/桌面界面视觉核验 6 个提供方图标效果；如覆盖安装本机则执行 `install-local-mac.sh` 含 `verify-mac-dmg.sh` + `smoke-desktop-app.ts`）及 `Broken by hand` 手工证伪
- [x] 3.3 汇总三段式审计证据（`Verified` / `Broken by hand` / `Not tried`）并确认是否需要更新 `FORK-LEDGER.md` 分叉台账或 `LESSONS.md`
