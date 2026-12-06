# Tasks: `hud-prune-context-session`

## 1. 移除右侧 HUD 上下文与会话卡

- [x] 1.1 迁移 `ThreadHudCompactContext` 类型并更新 `ComposerContextCard.tsx` / `ComposerTelemetryControl.tsx` 引用，删除 `HudContextCard.tsx` 与 `HudSessionCard.tsx`（验证：`vp run --filter @t3tools/web typecheck`）
- [x] 1.2 更新 `hudOptionsStore.ts`、`ThreadHudSections.tsx` 与 `ThreadDetailsPanel.tsx`（及 `ChatView.tsx` 无用透传）：移除 `showContext` / `showSession` 开关与渲染，保持旧 `localStorage` 静默兼容，`useHudLegacySuppression` 不再压制原生紧凑上下文行（验证：`vp test run apps/web/src/fork/hud/hudUi.browser.test.tsx`）
- [x] 1.3 清理 `hudMetrics.logic.ts` 中仅服务于已删除卡片的死代码与未使用导出，同步更新 `hudMetrics.logic.test.ts` 与 `hudUi.browser.test.tsx`（保留 `LESSONS.md #7` Menu-in-Popover 守卫）（验证：`vp test run apps/web/src/fork/hud/hudMetrics.logic.test.ts apps/web/src/fork/hud/hudUi.browser.test.tsx apps/web/src/fork/telemetry/ComposerCards.browser.test.tsx apps/web/src/fork/telemetry/ComposerTelemetryControl.browser.test.tsx`）
- [x] 1.4 修正 `apps/web/src/i18n/translations/zh.json` 中 `In`（→ `输入`）与 `Full`（→ `完全访问`）两处误译，运行 `vp run i18n:generate` 与 `vp run i18n:check`

## 2. Verification & Fork Closeout

- [x] 2.1 运行 `vp run check:changed origin/lmx-lab`、`node fork/scripts/run-twins.mjs origin/lmx-lab`、`vp test run packages/shared/src/forkIdentity.guard.test.ts`、`vp run i18n:check` 与 `vp run knip:check` 全部通过
- [x] 2.2 完成独立异构只读 Review（Author ≠ Reviewer）与 `Broken by hand` 手工证伪
- [x] 2.3 汇总三段式审计证据（`Verified` / `Broken by hand` / `Not tried`）并确认是否需要更新 `FORK-LEDGER.md` 分叉台账或 `LESSONS.md`
