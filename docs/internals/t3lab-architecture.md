# T3 Lab (Extend) 架构全景

本文是 Fork 的架构导读，不代表某台服务器的部署配置，也不替代[上游架构约束](./01_architecture.md)或 [Fork 约定](../../FORK.md)。

**核心判断：T3 Lab 是多端控制、按环境执行的 Agent 工作台。** 环境（Environment）是持久状态、工作区、进程和凭证的归属边界。桌面端可以启动自己的环境，但它的 renderer 仍然是 RPC 客户端。连到另一台机器，是切换执行归属，不是把对方的工作区或凭证搬到本机。

## 1. 系统与模块视角：谁负责什么

```mermaid
flowchart LR
    subgraph Clients["控制端"]
        Web["Web / Electron renderer"] --> Client["共享 client-runtime"]
        Mobile["iOS / Android"] --> Client
    end
    subgraph Environment["目标执行环境"]
        Server["Node.js / Effect 服务"] --> Orchestration["Orchestration V2"]
        Orchestration --> SQLite[("SQLite · 投影 / 事件 / 回执 / Outbox")]
        Orchestration --> Providers["Provider 实例 / Adapter"]
        Providers --> CLI["Agent CLI / 原生运行时"]
        Server --> Workspace["工作区 / Git / PTY / Preview"]
    end
    Client -->|"认证后的 HTTP / WebSocket RPC"| Server
    Agent["外部 Agent"] -->|"OAuth 后访问 /mcp"| Server
    Desktop["Electron main · 托管本机内置后端"] -.-> Server
```

- **服务端**：[进程入口](../../apps/server/src/bin.ts)加载 CLI；[服务装配](../../apps/server/src/server.ts)组合持久化、Provider、Git、工作区、终端及认证等 Effect 层；[编排运行时](../../apps/server/src/orchestration-v2/runtimeLayer.ts)组合线程、会话、自动化与恢复。RPC、MCP、计划任务应复用领域服务，而不是各写一套业务规则。详见 [Effect 服务约定](./02_effect-services.md)。
- **客户端**：[Web](../../apps/web/src/connection/runtime.ts) 是 React/Vite 应用，也是 Electron renderer 的基础；[Mobile](../../apps/mobile/src/connection/runtime.ts) 是独立的 Expo/React Native UI，不是 WebView 包装。两者用 [client-runtime](../../packages/client-runtime) 共享连接与领域状态，各自提供凭证存储、网络和生命周期信号。Electron 的窗口与原生能力属于[桌面外壳](../../apps/desktop)，不是第二套编排。
- **跨进程契约**：[contracts](../../packages/contracts) 定义 Effect Schema 和 RPC/订阅载荷。它是可分别发布的客户端与服务端之间的协议，不只是 TypeScript 类型；[shared](../../packages/shared) 承载共享计算，例如用量合并。`provider-*`、`source-control-*` 等适配包屏蔽外部协议差异。营销站与继承的 [relay](../../infra/relay) 不在本地线程执行主链上。

## 2. 执行视角：一次发送何时算完成

以空闲线程发送 A、运行中把 B 加入队列为例。下图是正常路径；回执和订阅事件是两条返回路径，不依赖谁先到达客户端。

```mermaid
sequenceDiagram
    participant U as 客户端
    participant O as Orchestrator
    participant D as EventSink / SQLite
    participant W as EffectWorker
    participant R as RunExecutionService
    participant P as Provider adapter
    U->>O: message.dispatch(A)
    O->>D: 原子提交消息、run、回执和 start effect
    D-->>O: 已提交
    par 返回回执
        O-->>U: sequence（意图已提交）
    and 执行副作用
        W->>D: 领取 start effect
        W->>R: 经启动服务开始 run
        R->>P: 先订阅事件，再 startTurn
    end
    U->>O: message.dispatch(B，排队)
    O->>D: 提交 B 的消息和 queued run
    P-->>R: 根 Provider turn 终态
    R->>D: 提交 A completed 和 checkpoint.capture effect
    W->>W: 捕获服务在工作区写隐藏 Git ref
    W->>D: 捕获服务提交 checkpointId
    D-->>O: 发布 run 更新
    O->>D: 队列条件满足时推进 B
```

- **命令不是副作用。** [`ws.ts`](../../apps/server/src/ws.ts) 认证并授权，发送经 intake/线程服务交给 [`Orchestrator`](../../apps/server/src/orchestration-v2/Orchestrator.ts)。编排按线程序列化读状态、决策和提交；决策可以读投影与策略，但不执行 Provider 或 Git 副作用。[`EventSink`](../../apps/server/src/orchestration-v2/EventSink.ts) 原子写入事件、物化投影、命令回执及 outbox，提交后按序通知。`commandId` 去重保护的是 T3 命令提交，不是外部 CLI 的 exactly-once。
- **业务队列不是 outbox。** 前者是投影里等待开始的 run，后者是已提交、等待执行的副作用。按线程的命令锁、提交/发布顺序、按线程与 effect lane 的执行顺序是三种不同约束，不是一把贯穿 RPC 到 Git 的锁。
- **三个里程碑不能混用。** RPC `sequence` 表示意图已提交；[`RunExecutionService`](../../apps/server/src/orchestration-v2/RunExecutionService.ts) 以根 Provider turn 终态结束 A，并在正常完成时登记 `checkpoint.capture`；[`CheckpointCaptureService`](../../apps/server/src/orchestration-v2/CheckpointCaptureService.ts) 随后提交 `checkpointId`。捕获仍在等待或执行时，后续队列不能提前推进；这道门槛不把已完成的 run 写回 `waiting`。工作区快照用隐藏 Git ref，不推进用户分支。[回退策略](../../apps/server/src/orchestration-v2/CommandPolicy.ts)同时要求可恢复对话，原生截断和以 handoff 摘要重建是不同路径。
- **恢复不是重放所有动作。** [`EffectWorker`](../../apps/server/src/orchestration-v2/EffectWorker.ts) 领取和结算持久副作用；[`ProviderRuntimeRecoveryService`](../../apps/server/src/orchestration-v2/ProviderRuntimeRecoveryService.ts) 在重新接收命令前对账。旧进程绑定的 start、steer 或 live 回答会退役，正在执行的可重放操作如 checkpoint 可以重新排队。符合条件的未接受发送由恢复逻辑生成新意图；外部已接受、T3 尚未持久化接受证据的崩溃窗口仍无法保证不重复。
- **回答已记录不等于原进程已收到。** Live 审批或问答先更新持久请求，再通过 outbox 投递；投递失败另记结果。消息式答复可以在同次命令中转换为发送或排队，不能用同一种恢复策略处理两者。
- **其他入口共享编排，不共享授权。** [MCP 发送](../../apps/server/src/mcp/OrchestratorMcpService.ts)在检查调用者和目标后按请求键导出稳定命令 ID；[计划任务](../../apps/server/src/scheduledTasks/ScheduledTaskService.ts)按触发键发往绑定线程或启动新线程。计划任务的 `succeeded` 记录分发成功，不代表 Provider 回合成功。

## 3. 数据与同步视角：哪些状态可信

- **持久读模型是服务端事实。** [`ProjectionStore`](../../apps/server/src/orchestration-v2/ProjectionStore.ts) 查询与事件同事务更新的投影。事件日志只有有限回放窗口，不能当作从零重建一切的永久账本。修改 schema 要考虑 SQLite 里已持久化的事件，不只考虑在线 RPC 的新载荷。
- **数据库、工作区、Provider 会话分开。** 环境的 [`statev2.sqlite`](../../apps/server/src/config.ts) 持久化 T3 线程和编排。T3 线程可在进程关闭后保留；原生续聊依赖 Provider 会话引用和相应历史，文件回退依赖 Git 快照。[SQLite 层](../../apps/server/src/persistence/Sqlite.ts)启用 WAL、`synchronous=NORMAL` 和读写 worker；进程崩溃与断电是不同耐久边界。SQLite 的 WAL checkpoint 也不是工作区的 Git checkpoint。
- **连接成功不等于数据同步。** 每个环境由 [`registry`](../../packages/client-runtime/src/connection/registry.ts) 管理，一个 [`supervisor`](../../packages/client-runtime/src/connection/supervisor.ts) 统一接管传输重试。连接断开时，注册、缓存与草稿可保留；显式移除环境才走清理。界面可显示缓存，不能把缓存标为实时。重连替换会话后，持久订阅重新接续，不自动重放写操作。
- **Shell 和 thread 是不同读模型。** [`ShellStream`](../../apps/server/src/orchestration-v2/ShellStream.ts) 提供有意裁剪的导航数据，缺一行不证明线程已删除；[`ThreadStream`](../../apps/server/src/orchestration-v2/ThreadStream.ts) 与[客户端线程状态](../../packages/client-runtime/src/state/threads.ts)确保详情更新和重放游标配对。重连时优先从已应用的 sequence 补增量；游标过旧或回放超过预算时退回有界快照。更早的历史按需分页，原始命令输出走单独的 [`CommandOutputHub`](../../apps/server/src/orchestration-v2/CommandOutputHub.ts)，不经高频编排事件灌入所有订阅者。
- **环境 ID 不等于 URL，设置也不跨环境隐式共享。** 同一环境可换路线而不换身份；同一个 Git 仓库的两个 checkout 可以在不同环境出现，但不能按 repo 名或当前默认连接路由写操作。客户端偏好留在客户端，环境默认值和项目覆写由所属服务端持有。

**重连实例。** 手机从后台回到前台时先探测旧 socket；只有探测失败才换连接。新会话先验证 `environmentId` 和首份配置，shell 与 thread 再各自用游标追赶，超预算独立重取快照。定位 UI 的「没更新」时，先分清传输是否在线，再看对应订阅是否同步。

[编排协议版本](../../packages/client-runtime/src/connection/compatibility.ts)是硬门槛：当前为 V2，不匹配即拒绝连接，应用发布版本无需一致。同协议内仍要分别回答：**客户端能否解码新字段或事件？服务端是否支持该操作？** 例如配额源的新种类，既要有[环境能力声明](../../packages/contracts/src/environment.ts)供新客户端对旧服降级，也要按客户端 opt-in [裁剪设置](../../apps/server/src/serverSettings.ts)，避免旧客户端因不认识联合类型的新分支而丢失整包配置。详见[连接运行时](./09_connection-runtime.md)和[传输预算](./16_performance-regressions.md)。

## 4. Provider 视角：统一操作，不统一外部协议

- **Driver kind、instance、session 是三层身份。** Driver kind 选集成工厂；instance 绑定配置、模型目录和适配器，同一个 driver 可配置多次；session 则是可附着或脱离的运行时。服务端[注册内置 driver](../../apps/server/src/provider/builtInDrivers.ts)，执行通过[适配器注册表](../../apps/server/src/orchestration-v2/ProviderAdapterRegistry.ts)按实例取 [`ProviderAdapter`](../../packages/provider-core/src/server/ProviderAdapter.ts)。T3 ID 是主键，外部 thread/turn ID 是有作用域的引用，不能全局匹配。
- **能力比品牌更重要。** ACP、Codex 或 Pi 系原生 RPC 痛点不同。不支持 steer、回滚、某权限模式或 Plan Mode 的适配器应如实声明；不能靠 UI 按钮或自动答复模拟原生权限保障。Provider 包通过 `ProviderHost` 访问宿主能力，不反向依赖 `apps/server`。详见 [Provider 架构](./03_providers.md)。
- **OMP 是独立 Provider，不是 Pi 的别名。** [`provider-omp`](../../packages/provider-omp) 复用 Pi adapter 的会话和事件投影，通过自己的 [dialect](../../packages/provider-omp/src/server/dialect.ts)和 [connection](../../packages/provider-omp/src/server/connection.ts)翻译 stdio RPC。线程认证的 MCP 工具通过 OMP host tools 注册，不安装 Pi 注入扩展。[路径解析](../../packages/provider-omp/src/server/paths.ts)不回退到宿主的 Pi 目录；实例子进程只继承白名单宿主环境，再应用显式配置。两个 OMP 实例若指向同一规范化 agent directory，仍共享登录绑定；[建议性 lease](../../packages/provider-omp/src/server/sessionLease.ts)约束对同一原生会话的并发 T3 续写，但不约束任意外部 CLI。
- **原生子代理不等于 T3 子线程。** OMP [`task` 事件翻译](../../packages/provider-omp/src/server/orchestration.ts)保留终态，`wait` 或 `async-result` 可以补全报告而不让旧进度把任务改回运行中。[共享 adapter](../../packages/provider-pi/src/server/adapter.ts)保留有界的回合归属，把迟到结果写回原 run，生成 `provider_native` 投影而不创建 `childThreadId`。[Web 检查器](../../apps/web/src/fork/subagent/NativeSubagentInspectorPane.tsx)读取拥有该任务的线程投影。T3 `delegate_task` 走另一条编排链，产生可独立管理的持久子线程。
- **其他原生交互按能力暴露。** OMP 的 todo 和支持的问答可投影为线程内容，不支持的表单取消；配置 Plan model 不等于支持 T3 Plan Mode。登录由 [T3 的交互式 PTY 流程](../../packages/provider-omp/src/server/auth.ts)承载，凭证仍归 OMP，后台健康探针不启动登录。详见 [OMP 用户文档](../user/providers-omp.md)。

## 5. 部署与信任视角：连接到哪里，权限在哪里判

- **桌面安装版。** Electron main 通过[后台进程管理器](../../apps/desktop/src/backend/DesktopBackendManager.ts)监控包内服务子进程；[启动配置](../../apps/desktop/src/backend/DesktopBackendConfiguration.ts)通过文件描述符交给子进程，renderer 经限定的 [preload](../../apps/desktop/src/preload.ts) 桥接使用原生能力。默认 loopback 也需要环境认证。Fork 的[身份配置](../../packages/shared/src/forkIdentity.ts)集中定义 `~/.t3lab`、`t3lab-v2`、`t3lab://`、`t3lab` CLI shim 与首选后端端口 `3973`，不自动迁移官方安装数据。
- **独立服务端与远程客户端。** [`t3 serve`](../../apps/server/src/cli/server.ts) 可以在实际拥有工作区的机器运行。直连、Tailscale、SSH 或 tunnel 改的是到达路径，不是执行模型；保存的 Bearer 凭证在[验证目标环境 ID](../../packages/client-runtime/src/authorization/service.ts)后才使用，不能把本机 `localhost` 当远端失联的退路。Hosted Web 是浏览器侧客户端，不代理工作区请求。Peer link 是**服务器之间**的授权委托，不是客户端的备用路由；目标环境检查 mode ceiling 和受限线程来源。
- **隔离不随所有入口自动生效。** 独立 CLI 包仍叫 `t3`，桌面 shim 之外的默认数据根仍可为 `~/.t3`。SSH 引导也沿用[独立 CLI archive 机制](../../packages/shared/src/cliRelease.ts)；Fork Release 的 macOS 桌面包不是那个 archive，不能据此保证未预装的 SSH 环境开箱可用。
- **认证和权限分层。** 配对换取环境 session，WebSocket 握手通过后，每次 RPC 仍经 [`RpcAuthorization`](../../apps/server/src/auth/RpcAuthorization.ts)检查 scope；外部 MCP 的 OAuth audience 和工具权限是另一条边界。会话 scope、Provider runtime mode、运行进程所属 OS 用户是三件事。项目不是文件系统沙箱；[全权限会话等同服务器 OS 用户的执行权限](../../SECURITY.md#the-model-in-one-paragraph)，预览页和 Agent 输出仍是不可信内容。
- **继承≠上线。** 仓库保留 T3 Connect 的云身份、链接和 tunnel 代理控制面实现；常规 HTTP/RPC 数据面按其设计直达目标 tunnel hostname，不经过 relay Worker 转发，自动化 webhook 另有路径。Fork 约定不接入官方生产 T3 Connect。详见[远程架构](./05_remote.md)、[环境认证](./04_environment-auth.md)和 [T3 Connect](./06_t3-connect.md)。

## 6. Fork 数据链：Usage 与 HUD 读的不是同一份账

```mermaid
flowchart LR
    History["Provider transcript / 已启用的本地历史"] --> Scan["UsageService · 扫描 / 聚合 / 缓存"]
    Scan --> Merge["按源指纹合并各环境摘要"]
    Merge --> Overview["Usage · 历史用量"]
    Limits["Provider 自有额度 / 独立额度源"] --> Snapshot["环境配置投影 · 两类额度读数"]
    Snapshot --> Quota["Usage · 按账号与窗口汇总"]
    Snapshot --> Hud["Thread HUD · 当前实例额度"]
    Turn["线程投影 / Provider turn 遥测"] --> Hud
```

- **历史消费**：[`UsageService`](../../apps/server/src/usage/UsageService.ts) 在各环境扫描 Provider 历史及已启用的额外本地来源，提供带时间窗、项目归因和来源指纹的摘要。[`usageMerge`](../../packages/shared/src/usageMerge.ts) 跨环境按来源身份去重，防止同一历史目录经不同路径重复计数。开启项目筛选时，[Web 合并层](../../apps/web/src/state/usage.ts)先排除没有回显筛选条件的旧服。没有有效数据源或没有可用价格，都不能冒充已确认的 `$0`。
- **当前额度**：Provider 自有额度跟随 Provider 状态；[`UsageLimitSources`](../../apps/server/src/usage/UsageLimitSources.ts) 独立读数走配置订阅的 opt-in 更新。启用的 OMP 实例可只读发现本地缓存，与指向同一数据库的手动来源去重。凭证来源轮换时，服务端复核绑定和版本才发布，把当前可见快照与按认证身份保留的 last-good 缓存分开。[客户端归并](../../packages/shared/src/usageLimitsIntelligence.ts)按可证明的账号身份与兼容窗口合组，不拿 Provider 名当账号 ID；筛选展示不能改变账号自身的身份键。
- **实时线程态**：[Web HUD](../../apps/web/src/fork/hud/ThreadHudSections.tsx)读当前线程投影与 Provider turn 遥测；OMP 额度只匹配当前模型子后端，不把 `/usage` 历史总额摊回线程。Fork 的 [Usage Dashboard](../../apps/web/src/fork/usage/UsageDashboard.tsx)、HUD 和 [Sidebar](../../apps/web/src/fork/sidebar) 表现层放在 `apps/web/src/fork`，由现有 Web 入口接入；移动端有[自己的 Usage 状态层](../../apps/mobile/src/state/usage.ts)，复用合并逻辑不等于复用这些 Web 组件。

## 7. 演进视角：改动应该落在哪一层

- **新增 Provider 能力**：从 adapter 和能力声明起步；用原生载荷核对事件及字段。不要在编排器和多端 UI 各写一套 `if provider === …`。OMP 是隔离外部方言、复用宿主语义的例子。
- **新增持久状态或用户操作**：从领域服务、命令/事件和投影定义语义；随后看 RPC、MCP 与计划任务哪些入口需要复用。外部 I/O 进副作用执行路径；失败、恢复和重试不能破坏回执语义。
- **新增同步字段或界面**：先判断哪些客户端需要它、何时下载、旧版本能否解码；再决定放共享 runtime 还是平台 UI。高频大载荷走独立的按需通道，不附在每次 shell/线程增量上。
- **新增 Fork 能力或发布**：独立扩展模块优先（如 [AutoSwarm 只读观测](../../apps/server/src/fork/autoswarm) / [Web 面板](../../apps/web/src/fork/autoswarm)、[聊天模型选择器](../../apps/web/src/fork/model-picker) 与 [Usage Dashboard](../../apps/web/src/fork/usage/UsageDashboard.tsx)），只给跟随上游的入口加必要钩子；[OpenSpec](../../openspec/config.yaml)只维护 Fork 自有能力，变更台账记在 [FORK-LEDGER.md](../../FORK-LEDGER.md)。`main` 快进镜像上游，`lmx-lab` 承载集成。[Fork CI](../../.github/workflows/fork-ci.yml)按变更范围选择 `fast` 或分片执行，统一产出 `Fork checks`。[Fork Release](../../.github/workflows/fork-release.yml)对正式发布校验集成分支祖先关系与 CI，在 `macos-26` 构建并冒烟 arm64 DMG/ZIP，发布附 `SHA256SUMS` 的 GitHub Release，不配置官方自动更新源。这是桌面产物流水线，不是托管后端、移动商店或其他桌面平台的发布承诺。

**设计取舍。** 这套架构没有用中心化服务接管工作区与 Provider；相应地，恢复精度取决于环境实际落盘了哪些状态，Provider 协议差异也不会消失。优先守住两个接缝：一是回执、外部接受、回合终态及工作区就绪之间的边界；二是独立发布的客户端、服务端和 Provider 之间的兼容性。瘦订阅与有限回放降低传输开销，但要求界面区分缓存、部分可见与已同步。
