# Tasks: omp-live-controls-backend (Wave 2B)

## 1. Author 实现任务（由交互式 `mcode` M4 · Effort xhigh 执行）

- [x] 1.1 新增 `packages/contracts/src/ompLiveControls.ts` 与 `ompLiveControls.test.ts`：定义 10 个 `omp.*` RPC 的输入/输出 Schema（含 `OmpLiveCapabilitiesResult`、`OmpSubagentMessageEntry`、`OmpTodoPhase`、`OmpGoal`、`OmpGoalModeState`、`OmpBtwRecord` 与 `unavailableOmpCapabilities` 等降级构造器），从 `packages/contracts/src/index.ts` 导出，并在 `packages/contracts/src/rpc.ts` 与 `clientRpcPermissions.ts` 完成注册（4 读 `AuthOrchestrationReadScope`，6 写 `AuthOrchestrationOperateScope` + `CLIENT_GUARDED_RPC_SCOPES`）。
- [x] 1.2 新增 `packages/provider-omp/src/server/liveControls.ts` 与 `liveControls.test.ts`：实现基于 `Effect.Scope` 的竞态安全活跃连接注册表（忽略 `--fork`）、`normalizeOmpSubagentId`、10 个控制服务函数（`getOmpLiveCapabilities`、`getOmpSubagentMessages`、`steerOmpSubagent`、`cancelOmpSubagent`、`setOmpTodos`、`getOmpGoal`、`setOmpGoal`、`getOmpBtwHistory`、`askOmpBtw`、`cancelOmpBtw`）、响应裁剪与超时降级；在 `packages/provider-omp/src/server/adapter.ts` 接入连接注册并在 `packages/provider-omp/src/server.ts` 导出。
- [x] 1.3 接入 `apps/server`：在 `apps/server/src/auth/RpcAuthorization.ts`、`apps/server/src/observability/RpcInstrumentation.ts`、`apps/server/src/ws.ts` 挂载全部 10 个 `omp.*` RPC，并补充/更新服务端鉴权或 RPC 测试验证作用域与无活连接降级。
- [x] 1.4 接入 `packages/client-runtime/src/state/server.ts`：新增 4 个带 `isUnknownRpcMethodCause` 旧服务端降级的查询原子族（`ompCapabilities`、`ompSubagentMessages`、`ompGoal`、`ompBtwHistory`）与 6 个 `createEnvironmentRpcCommand` 命令（`ompSteerSubagent`、`ompCancelSubagent`、`ompSetTodos`、`ompSetGoal`、`ompAskBtw`、`ompCancelBtw`），补充单测验证降级路径。
- [x] 1.5 运行局部与跨包验收：`vp test run`（所有新增与修改测试）、`vp fmt --check`、`vp lint`、`vp run --filter @t3tools/contracts --filter @t3tools/provider-omp --filter @t3tools/client-runtime --filter t3 typecheck`、`vp run knip:check`（确保零未用导出）。

## 2. Coordinator 复核、破坏性证伪与门禁收口

- [x] 2.1 对 `git diff <plan-sha>` 执行异构只读代码评审（核对严格文件围栏：零 `apps/web`/`apps/mobile`/`packages/provider-pi` 修改、读写 Scope 完整分离、连接注销防竞态、线缆预算上限与 `knip` 清零）。
- [x] 2.2 执行 `Broken by hand` 破坏性证伪（例如破坏 `normalizeOmpSubagentId` 或最终器引用相等守卫或鉴权 Scope，确认对应测试真正红灯后再还原全绿）。
- [x] 2.3 运行全量 Fork 门禁：`vp run check:changed origin/lmx-lab`、`node fork/scripts/run-twins.mjs origin/lmx-lab`、`vp test run packages/shared/src/forkIdentity.guard.test.ts`、`vp run knip:check`，提交本 Wave 成果并附三段式证据。
