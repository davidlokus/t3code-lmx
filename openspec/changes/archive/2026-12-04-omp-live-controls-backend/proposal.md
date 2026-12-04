# Proposal: OMP 实时交互控制后端与双向能力协商 (Wave 2B)

## 背景与问题

`omp`（oh-my-pi v19.4.3）原生 RPC 协议已内置 4 项极具价值的实时交互能力：

1. **子代理过程回看与实时干预**：`get_subagent_messages`（按 `subagentId`/`sessionFile` + `fromByte` 增量读取子代理完整过程消息）、`steer_subagent`（运行中定向纠偏）、`cancel_subagent`（单子代理取消）。
2. **交互式 TODO 同步**：`set_todos`（将用户勾选或调整后的 `TodoPhase[]` 同步写回 OMP 会话状态）。
3. **长任务目标模式（Goal）**：`goal`（`get` / `create` / `resume` / `pause` / `drop`，带 `objective` 与可选 `token_budget`）。
4. **旁路快问（`/btw`）**：`btw` / `btw_cancel` / `get_btw_history`（不污染主对话上下文的旁路问答与历史查询）。

目前 `T3 Lab (Extend)` 仅消费 OMP 推送出来的单向事件，尚未通过加性 WS RPC 将上述能力安全地暴露给客户端。同时，根据 `LESSONS.md #14a`，任何新增的 Fork WS RPC 必须遵循「加性可选 + 双向能力协商 + 旧服务端平滑降级」，确保新旧版本前后端混跑不崩溃。

## 变更目标

本变更（Epic `omp-rich-presentation` Wave 2B）仅涉及契约、OMP Provider、Server WS RPC 与 `client-runtime` 状态原子层，**完全不修改 `apps/web` 与 `apps/mobile`**，从而与 Wave 2A（`omp-timeline-ui-craft`）实现零冲突并行开发，并为 Wave 3 UI 接入提供完整、经过鉴权、有界且可降级的实时控制通道。

## 范围边界

### 包含

- `packages/contracts`：新增 `ompLiveControls.ts`（加性 Schema、输入/输出类型与降级工厂），在 `rpc.ts` 注册 9 个加性可选 WS RPC，在 `clientRpcPermissions.ts` 声明写操作的 `CLIENT_GUARDED_RPC_SCOPES`。
- `packages/provider-omp`：新增 `server/liveControls.ts`（基于 `Effect.Scope` 生命周期自动注册/注销的活跃 OMP 会话连接表 + 6 项 OMP 19.4.3 RPC 封装 + 载荷归一化与大小裁剪），在 `server/adapter.ts` 与 `server/connection.ts` 仅做最小挂钩，从 `server.ts` 导出统一控制入口。
- `apps/server`：在 `RpcAuthorization.ts`、`RpcInstrumentation.ts`、`ws.ts` 按 PR #58（`c5be5a370f`）规范接入 9 个 RPC（读操作 `AuthOrchestrationReadScope`，写操作 `AuthOrchestrationOperateScope`），补齐服务端与授权单元测试。
- `packages/client-runtime`：在 `state/server.ts` 增加对应的查询原子族与命令调用（含 `isUnknownRpcMethodCause` 兼容旧服务端降级），补齐单测。

### 不包含

- 不修改 `apps/web/*`、`apps/mobile/*`、`apps/desktop/*`、i18n 翻译文件或 `packages/provider-pi/*`。
- 不修改既有编排 V2 协议事件或 `ProviderAdapter` 通用接口。
