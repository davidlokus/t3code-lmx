# Tasks

## 1. OMP OpenAI / OpenAI-Codex 模型能力上报

- [x] 1.1 在 `packages/provider-omp/src/server/modelCapabilities.ts` 为 `openai` / `openai-codex` 模型生成 `serviceTier` select 描述符（`default: Standard`、`priority: Fast`、`ultrafast: Ultrafast`，兼容模型自带 `serviceTiers` 数组与默认档位），并在 `packages/provider-omp/src/server/dialect.test.ts` 补齐单测（验证命令：`vp test run packages/provider-omp/src/server/dialect.test.ts`）
- [x] 1.2 在 `packages/provider-omp/src/server/status.ts` 与 `packages/provider-omp/src/server/dialect.ts` 中解析已配置 `serviceTier`（`settings.serviceTier` / `--service-tier`）并传入 `parseOmpModels`，更新并补充 `packages/provider-omp/src/server/status.test.ts`（验证命令：`vp test run packages/provider-omp/src/server/status.test.ts`）

## 2. Pi Dialect 最小钩子与 OMP 运行时动态下发

- [x] 2.1 在 `packages/provider-pi/src/server/dialect.ts` 与 `packages/provider-pi/src/server/adapter.ts` 增加最小 `// fork:` `applyServiceTier` 钩子与 `appliedServiceTier` 状态（含 `set_model` / `switch_session` / `new_session` / rollback 重置），确保原有 Pi 行为零变更（验证命令：`vp test run packages/provider-pi/src/server/adapter.test.ts -t "service tier"`）
- [x] 2.2 在 `packages/provider-omp/src/server/dialect.ts` 实现 `applyOmpServiceTier`（`default` → `set_fast_mode(false)`、`priority` → `set_fast_mode(true)`、`ultrafast` → `prompt("/ultrafast on")`，非 OpenAI 或未传 `serviceTier` 零帧），并在 `packages/provider-omp/src/server/fakeOmp.testkit.ts` 与 `packages/provider-omp/src/server/adapter.test.ts` 补齐端到端单测（验证命令：`vp test run packages/provider-omp/src/server/adapter.test.ts`）

## 3. Verification & Fork Closeout

- [x] 3.1 运行快速迭代循环（`vp run --filter @t3tools/provider-pi typecheck`、`vp run --filter @t3tools/provider-omp typecheck`、受影响单测），再运行 `vp run check:changed origin/lmx-lab`、`node fork/scripts/run-twins.mjs origin/lmx-lab` 与 `vp test run packages/shared/src/forkIdentity.guard.test.ts` 全部通过
- [x] 3.2 完成 `Broken by hand` 手工证伪（确认破坏 `serviceTier` 能力生成或 `applyOmpServiceTier` 逻辑后新增测试真正失败）
- [x] 3.3 汇总三段式审计证据（`Verified` / `Broken by hand` / `Not tried`）并确认是否需要更新 `FORK-LEDGER.md` 分叉台账或 `LESSONS.md`
