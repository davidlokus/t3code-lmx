# Design: OMP 实时交互控制后端与双向能力协商 (Wave 2B)

## 架构总览

遵循 PR #58（`c5be5a370f`）确立的 Fork WS RPC 模式与「复杂度收敛到适配器边界」原则，完全不侵入 `packages/provider-pi` 或通用 `ProviderAdapter` 接口：

```
Client (client-runtime state/server.ts)
  ├─ Query Atoms (with isUnknownRpcMethodCause graceful fallback)
  │   ├─ ompCapabilities(threadId)
  │   ├─ ompSubagentMessages(threadId, subagentId?, sessionFile?, fromByte?)
  │   ├─ ompGoal(threadId)
  │   └─ ompBtwHistory(threadId)
  └─ Commands (createEnvironmentRpcCommand + CLIENT_GUARDED_RPC_SCOPES)
      ├─ ompSteerSubagent / ompCancelSubagent
      ├─ ompSetTodos
      ├─ ompSetGoal (create | resume | pause | drop)
      └─ ompAskBtw / ompCancelBtw
            │  WS RPC (packages/contracts/src/rpc.ts + ompLiveControls.ts)
            ▼
Server (apps/server/src/ws.ts + RpcAuthorization.ts + RpcInstrumentation.ts)
            │  calls @t3tools/provider-omp/server live control service
            ▼
packages/provider-omp/src/server/liveControls.ts
  ├─ Scoped Live Connection Registry (Map<ThreadId, LiveOmpSessionEntry>)
  │   registered in OmpAdapterV2Driver.connect via Effect.acquireRelease
  │   auto-unregistered on scope close / process exit (zero leak)
  └─ OMP 19.4.3 RPC Adapters + Bounded Normalizers
      ├─ get_subagent_messages (strips `${toolCallId}:subagent:` prefix automatically)
      ├─ steer_subagent / cancel_subagent
      ├─ set_todos
      ├─ goal (get / create / resume / pause / drop)
      └─ btw / btw_cancel / get_btw_history
```

## 1. 契约设计 (`packages/contracts/src/ompLiveControls.ts` & `rpc.ts`)

所有新增 WS 方法名均在 `WS_METHODS` 下使用 `omp.*` 命名空间，错误类型统一为 `EnvironmentAuthorizationError`（业务失败或会话未激活以结构化 `{ available: false }` 或 `{ ok: false, error }` 返回，避免抛未捕获异常打断客户端）：

| WS Method                 | 鉴权 Scope                      | `CLIENT_GUARDED_RPC_SCOPES` | OMP RPC 命令                           | 返回语义                                                                                                |
| ------------------------- | ------------------------------- | --------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `omp.getCapabilities`     | `AuthOrchestrationReadScope`    | 否（只读）                  | 本地活连接表查询                       | `{ available, capabilities: { subagentMessages, steerSubagent, cancelSubagent, setTodos, goal, btw } }` |
| `omp.getSubagentMessages` | `AuthOrchestrationReadScope`    | 否（只读）                  | `get_subagent_messages`                | `{ available, sessionFile?, fromByte, nextByte, reset, messages[] }`                                    |
| `omp.steerSubagent`       | `AuthOrchestrationOperateScope` | **是**                      | `steer_subagent`                       | `{ ok, error? }`                                                                                        |
| `omp.cancelSubagent`      | `AuthOrchestrationOperateScope` | **是**                      | `cancel_subagent`                      | `{ ok, cancelled, error? }`                                                                             |
| `omp.setTodos`            | `AuthOrchestrationOperateScope` | **是**                      | `set_todos`                            | `{ ok, todoPhases[], error? }`                                                                          |
| `omp.getGoal`             | `AuthOrchestrationReadScope`    | 否（只读）                  | `goal` (`op: "get"`)                   | `{ available, goal, state }`                                                                            |
| `omp.setGoal`             | `AuthOrchestrationOperateScope` | **是**                      | `goal` (`create\|resume\|pause\|drop`) | `{ ok, goal, state, error? }`                                                                           |
| `omp.getBtwHistory`       | `AuthOrchestrationReadScope`    | 否（只读）                  | `get_btw_history`                      | `{ available, records[] }`                                                                              |
| `omp.askBtw`              | `AuthOrchestrationOperateScope` | **是**                      | `btw`                                  | `{ ok, record?, error? }`                                                                               |
| `omp.cancelBtw`           | `AuthOrchestrationOperateScope` | **是**                      | `btw_cancel`                           | `{ ok, cancelled, error? }`                                                                             |

注：共 10 个细粒度原子 RPC（4 读 + 6 写），读写权限完全分离，无需在 `clientRpcRequiredScopes` 中做特殊分支判断。

## 2. 活跃连接注册与生命周期 (`packages/provider-omp/src/server/liveControls.ts`)

1. **自动绑定与防泄漏**：
   - 在 `OmpAdapterV2Driver.connect(options)`（`packages/provider-omp/src/server/adapter.ts`）中，当 `options.env.T3CODE_THREAD_ID` 非空且非 `--fork` 临时探测连接时，使用 `registerLiveOmpConnection(threadId, connection)` 在当前连接 `Effect.Scope` 内注册，通过 `Effect.addFinalizer` 校验引用相等后精准注销（防止后启动的新连接被旧连接延迟退出误删！）。
2. **`subagentId` 双向规范化**：
   - T3 `OrchestrationV2Subagent.nativeTaskRef.nativeId` 形如 `${toolCallId}:subagent:${taskKey}`，而 OMP `get_subagent_messages`/`steer_subagent`/`cancel_subagent` 期望的是 `taskKey`（或原生 `subagentId`）。
   - `normalizeOmpSubagentId(raw)` 自动识别 `:subagent:` 分隔符并提取尾部原生 ID，同时兼容直接传入原生 `subagentId`。
3. **响应有界裁剪（Wire Budget Protection）**：
   - `get_subagent_messages`：`messages` 上限 200 条，单条 `text` 与 `thinking` 上限 16,384 字符；超长自动截断并保留 `nextByte` 供增量拉取。
   - `get_btw_history` / `askBtw`：`records` 上限 50 条，每条 `question`/`answer` 上限 16,384 字符，每条 `followUps` 上限 20 轮。
   - `set_todos`：`phases` 上限 50 个，每 phase `tasks` 上限 200 条，单条 `content`/`details` 上限 2,000 字符。
   - 所有转发给 OMP 的 `connection.request(cmd, timeoutMs)` 强制超时（读操作 8s，写操作 15s），捕获 `PiRpcError`/超时并转为结构化 `{ available: false }` 或 `{ ok: false, error }`，绝不让单个控制请求拖垮 WS 连接。
4. **旧版 OMP 兼容**：
   - 当底层 `omp` 返回 `Unknown command` 或未连接活跃会话时：
     - 读接口返回 `{ available: false, ...空集合 }`；
     - 写接口返回 `{ ok: false, error: "..." }`（`cancel` 附带 `cancelled: false`）。

## 3. 双向能力协商 (`LESSONS.md #14a`)

- **服务端 -> 客户端**：`omp.getCapabilities` 明确告知客户端当前 `threadId` 是否存在活跃 OMP 连接以及 6 项控制能力开关。
- **客户端 -> 旧服务端**：`packages/client-runtime/src/state/server.ts` 中所有 4 个新增查询原子复用既有 `isUnknownRpcMethodCause` 捕获旧版服务端抛出的 `Unknown request tag: omp.*`，自动返回 `unavailableOmpCapabilities()` / 空历史 / `available: false`；命令调用均通过 `createEnvironmentRpcCommand` 统一封装并在 `CLIENT_GUARDED_RPC_SCOPES` 声明权限。

## 四象限防御矩阵

| 维度                  | 约束 / 防御点                                                                              | 实现手段与验证                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **边界与生命周期**    | 连接重启/并发替换竞态；`--fork` 临时连接污染主线程；空白 `subagentId`/`message`/`question` | Finalizer 严格按连接对象引用比对才删除；忽略 `--fork` 连接；Effect Schema `TrimmedNonEmptyString` 入口校验；全覆盖单测                            |
| **旧版与非 OMP 兼容** | 非 OMP 线程、已停止线程、旧版 OMP CLI（不支持 `btw`/`goal`）、旧版 T3 Server               | 无活连接返回 `available: false` / `{ ok: false }`；`isUnknownRpcMethodCause` 优雅降级；单测覆盖                                                   |
| **安全与鉴权**        | 读写权限分离；防止未授权用户 steer/cancel/改 TODO/创建 goal                                | 读 RPC 绑定 `AuthOrchestrationReadScope`，写 RPC 绑定 `AuthOrchestrationOperateScope` + `CLIENT_GUARDED_RPC_SCOPES` + `RpcAuthorization` 校验测试 |
| **线缆预算与超时**    | 子代理海量消息或长输出撑爆 WS；OMP 卡死阻塞请求                                            | 200 条消息/16KB 单条裁剪 + 8s/15s 请求超时；`vp run knip:check` 零未用导出                                                                        |

## 文件所有权围栏 (File Ownership Fence)

- **新建文件**：
  - `packages/contracts/src/ompLiveControls.ts`
  - `packages/contracts/src/ompLiveControls.test.ts`
  - `packages/provider-omp/src/server/liveControls.ts`
  - `packages/provider-omp/src/server/liveControls.test.ts`
- **允许修改的既有文件**：
  - `packages/contracts/src/index.ts`
  - `packages/contracts/src/rpc.ts`
  - `packages/contracts/src/clientRpcPermissions.ts`
  - `packages/provider-omp/src/server.ts`
  - `packages/provider-omp/src/server/adapter.ts`
  - `apps/server/src/auth/RpcAuthorization.ts` (及对应测试如 `RpcAuthorization.test.ts` 若存在)
  - `apps/server/src/observability/RpcInstrumentation.ts`
  - `apps/server/src/ws.ts`
  - `packages/client-runtime/src/state/server.ts` (及对应测试)
- **严禁修改**：`apps/web/*`、`apps/mobile/*`、`apps/desktop/*`、`packages/provider-pi/*`、`packages/shared/*`、i18n 文件。
