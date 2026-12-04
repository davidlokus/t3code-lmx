# Tasks: omp-uri-tool-semantics

## 1. Group 1 — `@t3tools/shared/ompUri` 与路径/工具语义层（`mcode` M4 · xhigh 执行）

- [ ] 1.1 新增 `packages/shared/src/ompUri.ts` 并在 `packages/shared/package.json` 注册 `./ompUri` 子路径导出：实现 `hasUriScheme`、`parseOmpUri`、`classifyOmpSpecialTool`、`extractToolIntent` 及类型导出，覆盖全部 14+ OMP URI Scheme 与边界防护（Windows 盘符、`:line:col`、畸形 URL）。
  - 验证：`vp test run packages/shared/src/ompUri.test.ts`
- [ ] 1.2 编写 `packages/shared/src/ompUri.test.ts`：覆盖 `skill://`、`https://`、`local://PLAN.md`、`local://notes.md`、`artifact://`、`xd://`、`ssh://`、`proc://`、`memory://`、`viking://`、`git://`、`history://`、`help://`、`cfg://`、`omp://`、`agent://`、`out://`、Windows 路径、POSIX 路径、带行号路径、畸形 URI、`eval`/`wait`/`learn`/目录 `read` 与 `args.i` 裁剪。
  - 验证：`vp test run packages/shared/src/ompUri.test.ts`
- [ ] 1.3 修复 `apps/web/src/filePathDisplay.ts` 并在 `apps/web/src/filePathDisplay.test.ts` 补测：`hasUriScheme` 命中时直接返回原 URI，彻底消除 `liamx/skill://...` 与 `liamx/https://...` 误拼接，同时保持原有相对/绝对/Windows/行号路径测试全绿。
  - 验证：`vp test run apps/web/src/filePathDisplay.test.ts`
- [ ] 1.4 扩展 `packages/shared/src/toolActivity.ts` 与 `packages/shared/src/toolActivityCopy.ts`（+ 单测）：接入 `parseOmpUri`、`classifyOmpSpecialTool`、`extractToolIntent`，优化 `eval`、`wait`、`learn`/`manage_skill`/记忆工具及 OMP URI `read` 的动态标题与可读标签，保持既有上游测试 100% 通过。
  - 验证：`vp test run packages/shared/src/toolActivity.test.ts packages/shared/src/toolActivityCopy.test.ts`（以仓内实际测试文件名为准）
- [ ] 1.5 扩展 `packages/client-runtime/src/work-log/presentation.ts`（+ `presentation.test.ts`）：新增 `ToolGroupAction`（`"skill-load"` / `"web-fetch"` / `"dir-read"` / `"code-eval"` / `"bg-wait"` / `"memory"`）与精准聚合摘要文案；穷尽同步 `apps/web/src/components/chat/TimelineWorkEntryRow.logic.ts`、`apps/web/src/components/chat/TimelineToolActivityIcon.tsx` 与 `apps/mobile/src/features/threads/thread-work-log.tsx`。
  - 验证：`vp test run packages/client-runtime/src/work-log/presentation.test.ts apps/web/src/components/chat/TimelineWorkEntryRow.logic.test.ts`
- [ ] 1.6 更新 i18n 翻译目录（Web + Mobile）：在 `apps/web` 与 `apps/mobile` 执行 `vp run i18n:generate`，手工补齐所有非英文 locale（特别是 `zh.json` 及其他全部 locale）中新增 key 的地道翻译，严禁保留英文占位。
  - 验证：`vp run i18n:check`
- [ ] 1.7 快速局部类型、格式化、Lint 验收：
  - 验证：`vp fmt --check packages/shared packages/client-runtime apps/web/src/filePathDisplay* apps/web/src/components/chat/TimelineWorkEntryRow.logic.ts apps/web/src/components/chat/TimelineToolActivityIcon.tsx apps/mobile/src/features/threads/thread-work-log.tsx`
  - 验证：`vp run --filter @t3tools/shared --filter @t3tools/client-runtime --filter @t3tools/web --filter @t3tools/mobile typecheck`

## 2. Verification & Fork Closeout（Coordinator 验收与跨模型审查）

- [ ] 2.1 运行 Pre-Review / Pre-Push 重门禁：
  - `vp run check:changed origin/lmx-lab`
  - `node fork/scripts/run-twins.mjs origin/lmx-lab`
  - `vp test run packages/shared/src/forkIdentity.guard.test.ts`
  - `vp run i18n:check`
  - `vp run knip:check`
- [ ] 2.2 异构只读跨模型审查（`Author: mcode M4 xhigh` ≠ `Reviewer: Coordinator`）：核对 URI 边界安全、穷尽图标、10 语言翻译质量、最小 `// fork:` 侵入面与零未用导出。
- [ ] 2.3 手工证伪（`Broken by hand`）：临时回退 `filePathDisplay.ts` 的 `hasUriScheme` 守卫或 `presentation.ts` 的 `skill-load` 分类，确认新回归测试真正 `FAIL`，还原后复跑全绿。
- [ ] 2.4 输出三段式审计证据（`Verified` / `Broken by hand` / `Not tried`）。
