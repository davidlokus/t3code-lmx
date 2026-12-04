# Tasks: omp-rich-projection

## 1. Group 1 — 纯投影模块、OMP 协议接入与通用 Pi 钩子（`mcode` M4 · xhigh 执行）

- [ ] 1.1 新增 `packages/provider-omp/src/server/toolProjection.ts`：实现 `OmpToolProjector`，覆盖 `edit` → `file_change`（hashline/patch、`perFileResults`、diff 增删计数）、`grep`/`glob`/`find` → `file_search`（含结果条数与长度裁剪）、`web_search` → `web_search`、`local://PLAN.md`（含 `*_PLAN.md`/`*-plan.md`）→ `t3.proposed_plan_update`、`bash`/`read`/`eval`/`wait`/`learn`/`manage_skill` 意图与有界结构化元数据保真、以及 `write`/`edit` 非空 LSP `diagnostics` 附带项。
  - 验证：`vp test run packages/provider-omp/src/server/toolProjection.test.ts` 全绿；仅导出真实消费符号。
- [ ] 1.2 编写 `packages/provider-omp/src/server/toolProjection.test.ts`：基于 `design.md` 真实采样真值表，逐项覆盖 `edit`（单/多文件/失败）、`grep`、`glob`、`find`、`web_search`、`local://PLAN.md`、`bash`（`i` + `async` + 普通回退）、`read`（`skill://`/`https://`/`isDirectory`）、`eval`、`wait`、`write` + LSP `diagnostics`、`learn` 与超大载荷裁剪边界。
  - 验证：`vp test run packages/provider-omp/src/server/toolProjection.test.ts`
- [ ] 1.3 更新 `packages/provider-omp/src/server/protocol.ts`（及必要时 `orchestration.ts`）：在 `makeOmpTranslator()` 中接入 `OmpToolProjector`（处理 `tool_execution_start`/`update`/`end`）、跟踪 `todo`/`task`/`ask` 去重抑制与失败回落、保持 `bash` 流式 `tool_execution_update` 与 `endedToolCalls` 跨回合墓碑不变量；补齐 `packages/provider-omp/src/server/protocol.test.ts` 回归单测。
  - 验证：`vp test run packages/provider-omp/src/server/protocol.test.ts packages/provider-omp/src/server/orchestration.test.ts`
- [ ] 1.4 在 `packages/provider-pi/src/server/adapter.ts` 添加最小通用 `// fork:` 钩子：处理 `t3.tool_item_projection`（支持 `file_change`/`file_search`/`web_search`/`command_execution`/`dynamic_tool` 及 `endedToolCallIds` 终态守卫）与 `t3.proposed_plan_update`（同轮复用 `proposedPlanId`），在 `pendingWake` 中放行两者；补齐 `packages/provider-pi/src/server/adapter.test.ts` 单测。
  - 验证：`vp test run packages/provider-pi/src/server/adapter.test.ts`
- [ ] 1.5 快速局部类型、格式化与 Lint 验收：
  - 验证：`vp fmt --check packages/provider-omp packages/provider-pi`、`vp lint packages/provider-omp packages/provider-pi`、`vp run --filter @t3tools/provider-omp --filter @t3tools/provider-pi typecheck`

## 2. Verification & Fork Closeout（Coordinator 验收与跨模型审查）

- [ ] 2.1 跑通全部受影响单测与跨包孪生集成测试（`OmpReplayFixtures` + `PiReplayFixtures`）：
  - `vp run check:changed origin/lmx-lab`
  - `node fork/scripts/run-twins.mjs origin/lmx-lab`
  - `vp test run packages/shared/src/forkIdentity.guard.test.ts`
  - `vp run knip:check`（确认零新增未用导出）
- [ ] 2.2 异构只读跨模型审查（`Author: mcode M4 xhigh` ≠ `Reviewer: Coordinator`）：按 `openspec-verify-change` 对照 `git diff <plan-sha>` 审查 Payload Truth Table、4-Quadrant Defense Matrix、最小 `// fork:` 侵入面与文件围栏合规性。
- [ ] 2.3 手工证伪（`Broken by hand`）：临时破坏至少 1 处关键守卫（如移除 `edit` `details.path` 提取或移除 `todo` 成功抑制/失败保真守卫），确认对应新测试真正 `FAIL`，还原后复跑全绿。
- [ ] 2.4 汇总三段式审计证据（`Verified` / `Broken by hand` / `Not tried`）并准备 Wave 1 合流。
