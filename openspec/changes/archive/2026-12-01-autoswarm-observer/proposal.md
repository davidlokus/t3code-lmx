# Proposal: AutoSwarm Observer Panel (Phase 1 · Read-Only)

Tier: **L2 Full Spec** — 跨 `packages/contracts`、`packages/client-runtime`、`apps/server`、`apps/web` 与 10 语言 `i18n` 的环境级只读观测面板。

## Why

在 T3 Lab (Extend) 的日常多 Agent 编排中，用户经常通过 **AutoSwarm**（含本地分支 `local/custom-agents` 扩展的 `agy`、`pi`、`omp` 在内的 16 种 Provider）在本地或远端主机上拉起多层 Worker 树、审批流和 Peer-to-Peer 协作消息。目前用户必须额外打开独立的 AutoSwarm Desk Electron 应用或翻看 `~/.local/state/autoswarm` / `~/Library/Application Support/autoswarm` 原始 JSON 文件才能掌握集群状态：

- 无法在 T3 Lab 内按目标执行环境（本机 / Tailscale / SSH / 远端服务器）统一查看运行中的 AutoSwarm 会话树、等待人工确认的审批/问答（`Needs you`）与 Peer 消息流；
- 在 T3 线程中通过工具调用启动了 AutoSwarm Worker（输出含 `call_<hex>`）后，缺少直接跳转到该 Worker 实时流与终态报告的只读观测入口；
- 引入 Python sidecar 会增加部署依赖、启动开销与跨平台故障面，且将大体积 `events.jsonl`（实测单个 `omp` 会话可达 67 MB，单行 `agent_end` 可达 556 KB）塞进 `ShellStream`/`ThreadStream` 会严重破坏 T3 的传输预算与渲染性能。

## What Changes

在不引入 Python sidecar、不触碰核心编排热路径（`ShellStream` / `ThreadStream` / `Orchestrator`）的前提下，为 T3 Lab (Extend) 新增 **Phase 1 只读 AutoSwarm Observer**：

1. **环境级 Opt-in 设置与双向能力协商（`packages/contracts` + `packages/client-runtime` + `apps/server`）**：
   - 在 `ServerSettings` 新增默认关闭的 `autoswarmObserver: { enabled: false, homePath: "" }`，通过 `ServerSettingsPatch`（要求 `settings:write` 权限）独立更新；当 `enabled === false` 时服务端对 `AUTOSWARM_HOME` 执行 **零文件系统 I/O**。
   - 实施完整双向能力协商：服务端在 `ExecutionEnvironmentCapabilities` 广播 `autoswarmObserver: true`，客户端在 WebSocket 查询串 `clientCapabilities` 声明 `autoswarmObserver`；服务端 `redactServerSettingsForClient` 对未声明该能力的旧客户端将 `autoswarmObserver` 脱敏回默认值，前端对未广播该能力的旧服自动隐藏相关入口与设置项。
2. **纯 TypeScript 零 Sidecar 服务端 Effect 服务与瘦 RPC（`apps/server/src/fork/autoswarm/`）**：
   - 新建独立只读 Effect 服务 `AutoswarmObserverService`，按平台默认路径解析 `AUTOSWARM_HOME`（显式 `homePath` > `AUTOSWARM_HOME` 环境变量 > macOS `~/Library/Application Support/autoswarm` / Linux `${XDG_STATE_HOME:-~/.local/state}/autoswarm` / Windows `${LOCALAPPDATA:-~/AppData/Local}/autoswarm`），严格只读（永不 `mkdir` 或写锁文件）。
   - 内置全祖先最外层 `readLink` macOS TCC 安全路径守卫、硬性拒绝 `~/.t3/userdata` 与服务端自身 `stateDir`、严格 ID 正则校验、内部软链 `lstat` 拒斥与根目录逃逸拦截。
   - 纯 Node/TS 跨平台存活探针（Linux `/proc/locks` + `/proc/<pid>/stat`、Windows 字节 0 强制锁只读试探、macOS `kill(0)` + 兼容中英文 `LC_TIME` 的 `ps` + 僵尸态 `Z` 拦截 + `result.json` 二次复读消竞态）。
   - 完整实现 `desktop/renderer/model.mjs` 会话树投影（`nativeAgents` 别名归一、环检测、`needsUser` 判定、托管/外部/助手分类）、全部 **16 种 Provider** 的 `lens` 事件规范化（含 `agy`/`pi`/`omp` 及 `muse`/`omp` 噪声收敛），以及 UTF-8 字节偏移向后分页器（512 KiB / 400 行、4 MiB 超大单行向后跳过、`autoswarm:"prompt"` 回放剥离、`capture_truncated` 标记、`raw` 默认剥离）。
   - 注册 4 个独立只读 RPC（均受 `orchestration:read` 授权保护）：`autoswarm.listSessions`、`autoswarm.subscribeSessions`（防抖 ~150ms 文件监听 + 仅在存在未终态调用时运行 3s 存活心跳）、`autoswarm.subscribeCounts`（供侧栏徽章使用的极轻量计数流）与 `autoswarm.getCallDetail`（按需加载事件流/消息/审批）。
3. **专用 Web 观测面板、最小 `// fork:` 钩子与 10 语言本地化（`apps/web/src/fork/autoswarm/` + `/swarm`）**：
   - 新增 `/swarm` 路由（`apps/web/src/routes/_chat.swarm.tsx`）与 `apps/web/src/fork/autoswarm/` 独立 UI 模块：对齐 Workflows 的 3 标签会话列表（`Needs you` / `Running` / `All`）、多环境切换、会话层级树 + Peer-to-Peer 消息时间线、复用了 `<ChatMarkdown>` 与全 16 Provider 徽标的 Worker 详情检查器（含审批/问答只读展示与 Phase 1 CLI 命令复制提示、事件流「加载更早记录」向后分页、以及针对 `capture:"auto"` 无 `events.jsonl` 的正常提示态）。
   - 接入最小 `// fork:` 入口钩子：侧栏底部工具栏带实时计数徽章的 Swarm 入口（仅在 ≥1 已连接环境开启时显示）、命令面板 `Open AutoSwarm observer`、Settings → Labs 开关与自定义路径配置（含 Settings 搜索接入），以及在 Fork 自有的右侧 Thread HUD（`ThreadHudSections.tsx`）中自动识别线程工具输出/回复里出现的 `call_<hex>` 并提供一键直达 `/swarm?env=...&call=...` 的轻量链接卡（零核心编排改动）。
   - 通过 `vp run i18n:generate` 更新并手工翻译全部 10 个非英语语言目录，通过 `vp run i18n:check`。
4. **预留 Phase 2 写操作演进接缝（仅文档与架构边界，Phase 1 不实现写操作）**：
   - 在 `design.md` 中明确 Phase 2 CLI 写操作（`approve` / `answer` / `cancel` / `send`）、独立能力位 `autoswarmControl` 与 `orchestration:operate` 权限边界，确保 Phase 1 保持严格只读。

## Capabilities

### New Capabilities

- `autoswarm-observer`: 环境级、默认关闭、纯 TypeScript 零 Sidecar 的只读 AutoSwarm 观测能力，覆盖双向能力协商、TCC 安全路径守卫、跨平台进程存活推导、会话树投影、16 Provider 事件规范化与向后字节分页、独立瘦 RPC/订阅以及 Web `/swarm` 面板与 HUD 线程关联链接。

### Modified Capabilities

- 无（严格不修改既有上游或 Fork OpenSpec 规格行为；对上游文件仅添加最小 `// fork:` 钩子）。

## Out of Scope

- **严禁写操作与 CLI 执行（Phase 2 范围）**：Phase 1 不执行任何 `autoswarm approve` / `answer` / `cancel` / `send` / `spawn` 子进程，也不向 `<AUTOSWARM_HOME>` 写入任何文件、目录或 `.lock`。
- **不引入 Python Sidecar 或原生 Node 插件**：服务端扫描器与规范化器保持 100% 纯 TypeScript + Node 内建模块，不依赖宿主机安装 `python3` 或 `autoswarm` 包。
- **不读取原生 Provider 私有会话日志来补全无 `events.jsonl` 的调用**：在 `capture: "auto"` 下，已退出的 `claude-code`/`codex`/`cursor`/`hermes`/`kimi`/`grok` 调用在磁盘上不保留 `events.jsonl`，Phase 1 将其诚实呈现为「流日志未保留」，不跨目录爬取各 Provider 原始 transcript。
- **不修改核心编排与热路径流**：严禁触碰 `Orchestrator`、`ProjectionStore`、`ShellStream`、`ThreadStream` 或 `orchestrationV2.ts` 契约。
- **不做 Mobile 原生页面与 Desktop 主进程改造**：Phase 1 仅交付 Web（含 Electron renderer）界面；Mobile 仅保证协议向后兼容解码不报错。
- **不改动历史归档/清理功能**：不提供在 UI 中删除或清理 `AUTOSWARM_HOME` 记录的能力。

## Assumptions

1. **权限级别选用 `orchestration:read`**：AutoSwarm 观测语义等价于 Workflows 列表/详情（`workflowsSubscribe` / `workflowsGet`）与会话扫描（`agentSessionsScan`），读取均使用 `AuthOrchestrationReadScope`；修改 `autoswarmObserver` 设置沿用 `server.updateSettings` 的 `AuthSettingsWriteScope`。
2. **默认侧栏入口按环境开启态按需显隐**：仅当至少 1 个已连接环境同时满足 `capabilities.autoswarmObserver === true` 且 `settings.autoswarmObserver.enabled === true` 时，才在侧栏底部工具栏和命令面板展示 AutoSwarm 入口，确保未开启用户零界面噪音。
3. **线程到 Swarm 链接在客户端 HUD 轻量提取**：为坚持零核心编排改动，`call_<hex>` 提取在 Fork 自有的 `ThreadHudSections.tsx` 中针对当前线程投影内可见工具摘要与回复文本执行，不扩展 SQLite 表或 `ShellStream`。
4. **单页会话列表规模上限**：单次快照默认最多扫描最近/活跃的 500 个调用、1000 个 Agent、每 Agent 200 条消息与每调用 200 条审批；超限时返回 `truncated: true` 与结构化 warning，避免超大规模目录拖慢服务端事件循环。

## 多面影响评估 (Surface Matrix)

| Surface       | 影响评估 | 说明                                                                                                                                                                                                                                                                                   |
| ------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Contracts** | **Yes**  | 新增 `packages/contracts/src/autoswarm.ts`；在 `settings.ts`、`environment.ts`、`rpc.ts`、`index.ts` 添加 opt-in 设置、双向能力位与 4 个只读 RPC 声明。                                                                                                                                |
| **Server**    | **Yes**  | 新增 `apps/server/src/fork/autoswarm/*` 纯 TS 只读服务；最小接线 `ServerEnvironment.ts`、`serverSettings.ts`、`RpcAuthorization.ts`、`server.ts`、`ws.ts`。                                                                                                                            |
| **Web**       | **Yes**  | 新增 `apps/web/src/routes/_chat.swarm.tsx` 与 `apps/web/src/fork/autoswarm/*`；最小 `// fork:` 钩子接入 `mainAppLocation.ts`、`SidebarChrome.tsx`、`CommandPalette.tsx`、`LabsSettingsPanel.tsx`、`settingsSearch.ts`、`useAvailableSettingsSearchItems.ts`、`ThreadHudSections.tsx`。 |
| **Desktop**   | **N/A**  | Electron renderer 直接复用 `apps/web`，不改动 `apps/desktop` 主进程、`preload.ts`、`boot.ts` 或打包内联配置（`deps.alwaysBundle` 不受影响）。                                                                                                                                          |
| **Mobile**    | **N/A**  | Phase 1 不新增原生移动端界面；新增的 `ServerSettings` 顶级字段与可选能力位保持完全向后兼容，旧/新 Mobile 客户端解码与连接零破坏。                                                                                                                                                      |
| **Providers** | **N/A**  | 不修改任何 T3 原生 Provider adapter 或 `packages/provider-*`；AutoSwarm 的 16 Provider 规范化与徽标映射完全收口在 `fork/autoswarm/` 内。                                                                                                                                               |
| **i18n**      | **Yes**  | `apps/web` 新增 UI 文案全部使用 `gt-react`（`<T>` / `gt()` / `msg()`），运行 `vp run i18n:generate` 并手工补齐全部 10 个非英语语言目录，通过 `vp run i18n:check`。                                                                                                                     |

## 上游同步冲突面

### 新增独立文件（零上游合并冲突）

- `packages/contracts/src/autoswarm.ts`（+ `autoswarm.test.ts`）
- `apps/server/src/fork/autoswarm/{paths,liveness,model,lens,streams,AutoswarmObserverService}.{ts,test.ts}`
- `apps/web/src/routes/_chat.swarm.tsx`
- `apps/web/src/fork/autoswarm/{autoswarmState,autoswarmProviders,autoswarmTurns.logic,AutoSwarmPage,AutoSwarmSessionTree,AutoSwarmMessageTimeline,AutoSwarmWorkerInspector,AutoSwarmStreamView,SidebarSwarmUtilityItem,AutoSwarmLabsSettingsRows,HudAutoSwarmLinksCard}.{ts,tsx}`（+ 单测/浏览器测试）

### 需加最小 `// fork:` 钩子的上游文件

- **Contracts / Client Runtime**：
  - `packages/contracts/src/index.ts`（+1 行导出）
  - `packages/contracts/src/environment.ts`（+1 能力常量、+1 能力字段）
  - `packages/contracts/src/settings.ts`（+`AutoswarmObserverSettings`、`ServerSettings.autoswarmObserver`、`ServerSettingsPatch.autoswarmObserver`）
  - `packages/contracts/src/rpc.ts`（+4 个 `WS_METHODS` 键、4 个 `Rpc.make`、4 个 `WsRpcGroup` 注册项）
  - `packages/client-runtime/src/connection/compatibility.ts`（+1 能力名；同步更新 `compatibility.test.ts` 与 `resolver.test.ts`）
  - `packages/client-runtime/src/rpc/client.ts`（+2 个订阅标签）
  - `packages/client-runtime/src/state/server.ts`（+3 个只读 Atom family：`autoswarmSessions`、`autoswarmCounts`、`autoswarmCallDetail`）
- **Server**：
  - `apps/server/src/environment/ServerEnvironment.ts`（+1 能力位 `autoswarmObserver: true`）
  - `apps/server/src/serverSettings.ts`（+`SettingsClient.autoswarmObserver` 裁剪与损坏回退默认值；同步 `serverSettings.test.ts`）
  - `apps/server/src/auth/RpcAuthorization.ts`（+4 行 `AuthOrchestrationReadScope` 映射）
  - `apps/server/src/server.ts`（+1 行提供 `AutoswarmObserverService.layer`）
  - `apps/server/src/ws.ts`（+1 行解析客户端能力位 + 4 个单行薄转发 handler）
- **Web**：
  - `apps/web/src/routeTree.gen.ts`（TanStack Router 自动生成）
  - `apps/web/src/components/sidebar/mainAppLocation.ts`（+1 行 `pathname === "/swarm"`）
  - `apps/web/src/components/sidebar/SidebarChrome.tsx`（+1 处 `<SidebarSwarmUtilityItem />`）
  - `apps/web/src/components/CommandPalette.tsx`（+1 项 `action:autoswarm`）
  - `apps/web/src/components/settings/LabsSettingsPanel.tsx`（+1 处 `<AutoSwarmLabsSettingsRows />`）
  - `apps/web/src/components/settings/settingsSearch.ts` & `useAvailableSettingsSearchItems.ts`（+2 条可搜索 Labs 设置项与能力过滤）
  - `apps/web/src/fork/hud/ThreadHudSections.tsx`（Fork 自有文件，+1 处 `<HudAutoSwarmLinksCard />`）
  - `apps/web/src/i18n/translations/*.json`（由 `vp run i18n:generate` 生成并翻译全部 10 个非英语 locale）
