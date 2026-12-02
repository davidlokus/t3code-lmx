# Tasks: AutoSwarm Observer Panel (Phase 1 · Read-Only)

> 所有任务均在隔离 worktree `/Users/liamx/github/fork/t3code-lmx-autoswarm-observer`（分支 `feat/autoswarm-observer`）内执行，严禁修改主 clone 或触碰 `~/.t3/userdata`。

## Group 1: Contracts, Bidirectional Capability Negotiation & Client Runtime (`contracts` Worker · Wave 2A)

- [x] 1.1 新建 `packages/contracts/src/autoswarm.ts` 并按 `design.md` §3.1 冻结签名定义全部 Effect Schema（严格 ID 正则、状态枚举、会话树、审批/消息、归一化事件、向后分页与 `AutoswarmObserverError`），在 `packages/contracts/src/index.ts` 添加 1 行 `// fork:` 导出；补齐 `packages/contracts/src/autoswarm.test.ts` 覆盖边界解码（整型/字符串 `native_request_id`、负 `exit_code`、非法 ID 拒绝、递归树编解码）。
  - 验证：`vp test run packages/contracts/src/autoswarm.test.ts`
- [x] 1.2 在 `packages/contracts/src/environment.ts` 新增 `AUTOSWARM_OBSERVER_CAPABILITY = "autoswarmObserver"` 与 `ExecutionEnvironmentCapabilities.autoswarmObserver`；在 `packages/contracts/src/settings.ts` 新增默认关闭的 `AutoswarmObserverSettings`、`ServerSettings.autoswarmObserver` 与 `ServerSettingsPatch.autoswarmObserver`；在 `packages/contracts/src/rpc.ts` 注册 4 个只读 RPC（`autoswarmListSessions`、`autoswarmSubscribeSessions`、`autoswarmSubscribeCounts`、`autoswarmGetCallDetail`）并加入 `WsRpcGroup`。
  - 验证：`vp run --filter @t3tools/contracts typecheck`
- [x] 1.3 更新 `packages/client-runtime/src/connection/compatibility.ts` 广播 `AUTOSWARM_OBSERVER_CAPABILITY`（同步更新 `compatibility.test.ts` 与 `resolver.test.ts`），在 `packages/client-runtime/src/rpc/client.ts` 将 `autoswarmSubscribeSessions` 与 `autoswarmSubscribeCounts` 加入 `EnvironmentSubscriptionRpcTag`，并在 `packages/client-runtime/src/state/server.ts` 暴露 `autoswarmSessions`、`autoswarmCounts` 与 `autoswarmCallDetail`（含活跃调用 `refreshTrigger` 与终态 `isFinal`）。
  - 验证：`vp run --filter @t3tools/contracts --filter @t3tools/client-runtime typecheck && vp test run packages/contracts/src/autoswarm.test.ts packages/client-runtime/src/connection/compatibility.test.ts packages/client-runtime/src/connection/resolver.test.ts && vp lint packages/contracts/src/autoswarm.ts packages/contracts/src/environment.ts packages/contracts/src/settings.ts packages/contracts/src/rpc.ts packages/client-runtime/src/connection/compatibility.ts packages/client-runtime/src/rpc/client.ts packages/client-runtime/src/state/server.ts`

## Group 2: Pure-TS Server Effect Service & RPC Wiring (`backend` Worker · Wave 2B)

- [x] 2.1 实现 `apps/server/src/fork/autoswarm/paths.ts` 与 `paths.test.ts`：实现 `AUTOSWARM_HOME` 三级解析、`~` 展开、macOS 全祖先最外层 `readLink` TCC 守卫（128 层上限 fail-closed、单次扫描缓存、仅放行 `/var`/`/tmp` 良性软链）、硬性拒绝 `~/.t3/userdata` 与服务端 `stateDir`、严格 ID 正则校验、内部软链 `lstat` 拒斥与根目录逃逸拦截，以及 2 MiB JSON 安全读取器（含 Windows `EBUSY`/`EACCES` 3×10ms 重试）。
  - 验证：`vp test run apps/server/src/fork/autoswarm/paths.test.ts`（须含 16+ 层深祖先软链指向 `~/Documents`、二次扫描目录替换为软链、指向 `~/.t3/userdata`、内部软链跳过回归用例）
- [x] 2.2 实现 `apps/server/src/fork/autoswarm/liveness.ts` 与 `liveness.test.ts`：实现纯 Node/TS 跨平台存活探针（Linux `/proc/locks` FLOCK + `/proc/<pid>/stat`、Windows byte-0 只读试探、macOS `kill(0)` + 精确/C-locale `ps` ±5s 回退 + `Z` 僵尸进程拒绝）以及 `!alive` 后二次复读 `result.json` 消竞态逻辑。
  - 验证：`vp test run apps/server/src/fork/autoswarm/liveness.test.ts`（须含 macOS 中文/英文 `LC_TIME` 混用、`Z` 僵尸进程、以及探针死亡瞬间 `result.json` 已落盘不误判 `interrupted` 的回归用例）
- [x] 2.3 实现 `apps/server/src/fork/autoswarm/model.ts` 与 `model.test.ts`：按 `design.md` §2.2 & §5.3 实现 `desktop/renderer/model.mjs` 等价会话树投影（`desk_controller` / `assistants` 拆分、`nativeAgents` 别名归一、`taskTitle` 标题提取、`visited` 环检测、`needsUser` 判定、`done` 不含 `interrupted`、双形态 `received`/`decision`/`communication-error` 与缺 `delivery.json` 默认 `queued`、扫描上限截断告警）。
  - 验证：`vp test run apps/server/src/fork/autoswarm/model.test.ts`
- [x] 2.4 实现 `apps/server/src/fork/autoswarm/lens.ts`、`streams.ts` 及对应单测：覆盖全部 16 种 Provider（含 `agy`/`pi`/`omp` + `muse`/`omp` 噪声静默 + 未知 Provider 回退）和 UTF-8 字节偏移向后分页（512 KiB / 400 行、尾部半行截断、556 KB 超大单行 4 MiB 上限向后跳过不死循环、`autoswarm:"prompt"` 回放剥离、`capture_truncated` 标记、`raw` 默认剥离与 2 KiB 截断、无 `events.jsonl` 正常降级）。
  - 验证：`vp test run apps/server/src/fork/autoswarm/lens.test.ts apps/server/src/fork/autoswarm/streams.test.ts`
- [x] 2.5 实现 `apps/server/src/fork/autoswarm/AutoswarmObserverService.ts` 与 `AutoswarmObserverService.test.ts`：严格使用 `Effect.fn("AutoswarmObserver.*")` 与 `Effect.catchTags`，实现设置关闭零 FS I/O、目录缺失零写入、防抖 (~150ms) 文件监听、仅活跃调用存在时运行的 3s 存活心跳、快照内容去重递增 `revision`、`homePath`/`enabled` 切换即时失效旧缓存。
  - 验证：`vp test run apps/server/src/fork/autoswarm/AutoswarmObserverService.test.ts`
- [x] 2.6 最小接线服务端入口：`ServerEnvironment.ts` 广播 `autoswarmObserver: true`；`serverSettings.ts` 增加 `SettingsClient.autoswarmObserver` 脱敏裁剪与损坏回退默认值（补单测到 `serverSettings.test.ts`）；`RpcAuthorization.ts` 为 4 个 RPC 声明 `AuthOrchestrationReadScope`；`server.ts` 装配 `AutoswarmObserverService.layer`；`ws.ts` 解析客户端能力位并注册 4 个单行薄转发 handler。
  - 验证：`vp run --filter @t3tools/server typecheck && vp test run apps/server/src/fork/autoswarm/ apps/server/src/serverSettings.test.ts && vp lint apps/server/src/fork/autoswarm/ apps/server/src/environment/ServerEnvironment.ts apps/server/src/serverSettings.ts apps/server/src/auth/RpcAuthorization.ts apps/server/src/server.ts apps/server/src/ws.ts`

## Group 3: Web UI, Minimal Hooks, Thread HUD Link & i18n (`frontend` Worker · Wave 2B)

- [x] 3.1 实现 `apps/web/src/fork/autoswarm/` 纯逻辑与状态层：`autoswarmState.ts`、`autoswarmProviders.ts`（全 16 Provider 显示名/别名/图标映射 + 未知回退，仅用语义颜色 token）、`autoswarmTurns.logic.ts`（回合折叠、3 标签分组筛选、搜索筛选与 `extractAutoSwarmCallIdsFromProjection`）及单元测试 `autoswarmTurns.logic.test.ts`。
  - 验证：`vp test run apps/web/src/fork/autoswarm/autoswarmTurns.logic.test.ts`
- [x] 3.2 实现 `/swarm` 路由与观测面板组件：`apps/web/src/routes/_chat.swarm.tsx`（重新生成 `apps/web/src/routeTree.gen.ts`）与 `apps/web/src/fork/autoswarm/{AutoSwarmPage,AutoSwarmSessionTree,AutoSwarmMessageTimeline,AutoSwarmWorkerInspector,AutoSwarmStreamView}.tsx`：3 标签列表（Needs you / Running / All）、多环境切换、层级树 + Peer 消息时间线、复用 `<ChatMarkdown>` 的 Worker 检查器、只读审批/问答卡片含 CLI 命令复制、事件流向后分页与 `stream.available === false` / `capture_truncated` 友好提示；严格遵守 React Compiler 与 `shadcn/no-raw-colors` / `shadcn/no-restyle` / `t3code/no-native-title-tooltip`。
  - 验证：`vp run --filter @t3tools/web typecheck`
- [x] 3.3 实现入口组件与最小 `// fork:` 钩子：`SidebarSwarmUtilityItem.tsx` 接入 `SidebarChrome.tsx` + `mainAppLocation.ts`（`pathname === "/swarm"`）；`CommandPalette.tsx` 接入 `action:autoswarm`；`AutoSwarmLabsSettingsRows.tsx` 接入 `LabsSettingsPanel.tsx` + `settingsSearch.ts` + `useAvailableSettingsSearchItems.ts`（严格按 `capabilities.autoswarmObserver` 能力门控）；`HudAutoSwarmLinksCard.tsx` 接入 `apps/web/src/fork/hud/ThreadHudSections.tsx`。
  - 验证：`vp test run apps/web/src/reactCompilerCoverage.test.ts apps/web/src/components/settings/settingsSearch.test.ts`
- [x] 3.4 补齐浏览器交互测试 `apps/web/src/fork/autoswarm/autoswarmObserver.browser.test.tsx`（使用 `await using screen = await render(...)` 覆盖 3 标签切换、树节点点击加载 Worker 详情与向后分页、审批只读与 CLI 复制、缺失流日志提示、旧服不支持/关闭态降级、Labs 开关与自定义路径保存）。
  - 验证：`vp test run apps/web/src/fork/autoswarm/autoswarmObserver.browser.test.tsx`
- [x] 3.5 运行 `vp run i18n:generate` 并手工翻译全部 10 个非英语语言目录（`de`、`es`、`fr`、`ja`、`ko`、`pl`、`pt-BR`、`ru`、`sv`、`zh`），确保所有文案直接从 `gt-react` 导入并通过 `vp run i18n:check`。
  - 验证：`vp run i18n:check && vp lint apps/web/src/fork/autoswarm/ apps/web/src/routes/_chat.swarm.tsx`

## Group 4: Independent Verification, `Broken by hand` Falsification, Visual QA & Fork Gates (`verifier` + Coordinator · Wave 2C)

- [x] 4.1 **Pre-Review Gate（本地全检）**：运行 `vp fmt --check`、`vp lint`、全受影响包 `typecheck`、全部新增单元与浏览器测试、`vp run i18n:check`、`vp run check:changed origin/lmx-lab`（含 `knip:check:exports`）与 `vp test run packages/shared/src/forkIdentity.guard.test.ts`。
  - 验证：全部命令退出码 0（若 macOS 本地遇到 `LESSONS.md #8` 已知上游基线差异，须核对确认而非改动上游测试脚手架）。
- [x] 4.2 **全新只读跨模型审查（Author ≠ Reviewer）**：由独立只读 `verifier` 对照 `openspec/changes/autoswarm-observer/*`、`git diff` 与 Payload Truth Table / 4-Quadrant Matrix / File Ownership Fences 执行审查，修复所有 `CRITICAL`/`WARNING` 直至 `VERDICT: PASS`。
  - 验证：审查报告明确给出 `VERDICT: PASS`。
- [x] 4.3 **`Broken by hand` 手工证伪与缺陷复现闭环**：
  - `5dde09b3b8`：临时回退 `lens.ts` 与 `autoswarmProviders.tsx` 后重跑 `lens.test.ts` 与 `autoswarmTurns.logic.test.ts`，3 条新增守卫用例真实 `FAIL`（`devin` 退回 `iconKind: "bot"`，`devin` 与 `future-acp-agent` 的 ACP 事件退回原始 `notice` JSON），恢复后全绿；
  - Round 1 独立只读审查（`be25b64b70`、`46eb6245f8`）与真实磁盘 `ego-browser` 视觉 QA（`2b8cf4aa84`）累计复现并闭环 10 项真实缺陷（含 `getCallDetail` 中间路径软链/TCC 逃逸、macOS `/private/var` 禁用 `stateDir` 别名绕过、`reconcileWatcher` 并发泄漏、单数日双空格 `ps lstart` 与 Linux `dev_t` 掩码、续跑父节点 `needsUser` 对齐与 `lens.ts` 载荷上限/`cost.total`、跨回合工具 ID 冲突与多块 `message_end` 覆写，以及 4 项前端作用域/排版/P2P 标识/审批历史折叠缺陷），全部补齐回归单测与浏览器测试。
  - 验证：证伪用例与 10 项回归缺陷均先复现后闭环，恢复/修复后全绿。
- [x] 4.4 **隔离实机视觉 QA（Light + Dark）与本地真机 DMG 试装冒烟**：在 worktree 内启动隔离 dev server（`vp run dev --no-seed`，绝不触碰 `~/.t3/userdata`，只读观测真实 `AUTOSWARM_HOME` 数据集），使用 `ego-browser` 走查 Settings → Labs 开关与自定义路径、Sidebar 计数徽章、Command Palette、`/swarm` 3 标签列表、树形层级、Peer 消息时间线、Worker 详情检查器（含 Markdown、`omp`/`agy`/`pi` 徽标、向后分页、审批只读态）的 Light 与 Dark 主题渲染与响应式布局；并完成本地 macOS arm64 DMG 试装验收（`0.1.14-lab.5`，`verify-mac-dmg.sh` 9/9 PASS，`smoke-desktop-app.ts` PASS，覆写安装并成功拉起运行）。
  - 验证：Light/Dark 布局、层级、滚动与对比度无瑕疵；`0.1.14-lab.5` 真机安装与冒烟全绿。
- [x] 4.5 **OpenSpec 归档、台账更新与三段式审计交付**：同步 `openspec/specs/autoswarm-observer/spec.md`（含 `5dde09b3b8` 的 17 Provider `devin` 与通用 ACP 自动回退），归档至 `openspec/changes/archive/2026-12-01-autoswarm-observer/`，更新 `FORK.md`「分叉改动台账」，复盘确认无新增 `LESSONS.md` 教训（本次 Round 1 与 QA 缺陷均对应既有 `#5`/`#7`/`#10`/`#14` 规则），整理 `Verified` / `Broken by hand` / `Not tried` 三段式审计证据并执行推送前门禁与 Fork PR 合入。
  - 验证：`openspec validate autoswarm-observer --type spec --strict`、`vp run check:changed origin/lmx-lab`、`vp test run packages/shared/src/forkIdentity.guard.test.ts`、`vp run i18n:check`、`vp run knip:check` 全绿且 `git status -sb` 干净。
