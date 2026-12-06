# Lessons from Fork Work (`davidlokus/t3code-lmx`)

本 Fork 从返工、真机回归与 CI 故障中沉淀的规则，**动手改代码前先读**。

- 每条为 `### #<编号> <标题>` 加 `规则`、`守卫`、`Seen` 三行；`守卫` 只列存在的仓库文件，没有则写 `无（说明）`；格式由 `forkIdentity.guard.test.ts` 校验。
- 编号永久有效、永不复用；拆分的旧条目加字母后缀（如 `#9a`）。
- `Seen` 计拦截到违规的不同 PR 数：A 违规、B 拦截记一次（写 A → B）；同一 PR 多轮 Review、同一版本多次发版运行只记一次。
- `Seen ≥ 2` 升级为 `FORK.md` 硬条款，能自动化的再下沉为守卫测试；已升级或有守卫的条目缩为存根并写明守卫。
- 事件经过见 `git log -p -- LESSONS.md`。

## 打包与发版

### #1 打包入口内联工作区包

- 规则：`apps/desktop/vite.config.ts` 单独打包的入口（`boot.ts`、`compileCache.ts`、`serverCompileCache.ts`、`preload.ts` 等）新增 `@t3tools/*` 导入时，须检查该入口的 `deps.alwaysBundle`，并在真实包目录 `cwd` 下验证产物零外置 `@t3tools/` `require`。
- 守卫：`apps/desktop/scripts/main-process-bundle.test.mjs`、`packages/shared/src/forkIdentity.guard.test.ts`
- Seen：1（PR #2）

### #2 改桌面启动或打包须真机冒烟

- 规则：改桌面启动路径、身份隔离、协议或构建脚本后，不得只凭单测或 `T3CODE_DESKTOP_UNTRUSTED_BUNDLE=true` 的打包宣告完成，须跑 `bash fork/scripts/install-local-mac.sh <ver>` 或其三步手工流程。已是 `FORK.md`「本地开发与验证门禁」硬条款。
- 守卫：`fork/scripts/install-local-mac.sh`、`fork/scripts/verify-mac-dmg.sh`、`packages/shared/src/forkIdentity.guard.test.ts`
- Seen：1（PR #2）

### #12a Release preflight 完整安装

- 规则：`fork-release.yml` 的 `preflight` 在仓库根跑 `vp test run`，须完整工作区安装（复用 `pnpm-full-v1-*` store），禁用 `--filter=@t3tools/shared...`：根 `vite.config.ts` 会加载 web/mobile 测试配置及其依赖。
- 守卫：`packages/shared/src/forkIdentity.guard.test.ts`
- Seen：1（PR #18）

### #12b macOS 打包用 `macos-26`

- 规则：`build_mac_arm64` 须 `runs-on: macos-26`（Xcode 26，`build-apple-speech.mjs` 需 `-target arm64-apple-macos26.0`），显式安装 `--filter=@t3tools/web...` 并保存 macOS pnpm store 缓存。
- 守卫：`packages/shared/src/forkIdentity.guard.test.ts`
- Seen：1（PR #18）

### #12c Shell 内 unset `GITHUB_REPOSITORY`

- 规则：为免无签名 DMG 写入 `app-update.yml`，须在 `run:` Shell 内 `unset GITHUB_REPOSITORY T3CODE_DESKTOP_UPDATE_REPOSITORY`；step 级 `env: GITHUB_REPOSITORY: ""` 会被 Runner 忽略。
- 守卫：`packages/shared/src/forkIdentity.guard.test.ts`、`fork/scripts/verify-mac-dmg.sh`
- Seen：1（PR #19）

## CI 与上游同步

### #3 checkout 排除 `.repos/`

- 规则：Fork 每个 workflow 的 `actions/checkout` 须用 `sparse-checkout` 排除 `!/.repos/`，不带 `persist-credentials: false`（改用 job 级 `permissions: contents: read`）；`.repos/` 的孤立 gitlink 会让凭据清理步失败。
- 守卫：`packages/shared/src/forkIdentity.guard.test.ts`
- Seen：2（PR #1、PR #2 → PR #3）

### #11a Fork CI 双模式

- 规则：`fork-ci.yml` 保持 `plan` → `fast` / `sharded` 双模式，均汇总到 `protect-lmx-lab` 必过的 `Fork checks`：≤80 文件且未动 `vite.config.ts`、`package.json`、`pnpm-workspace.yaml`、`pnpm-lock.yaml` 走单机 `check:changed`，否则拆为 `Static & Typecheck` 与并行测试分片。
- 守卫：`packages/shared/src/forkIdentity.guard.test.ts`
- Seen：1（PR #15）

### #11b 同步时 lockfile 冲突回到上游版本

- 规则：上游同步中 `pnpm-lock.yaml` 冲突或合并后报 `ERR_PNPM_LOCKFILE_MISSING_DEPENDENCY` 时，先 `git checkout <target> -- pnpm-lock.yaml` 再 `vp i`。
- 守卫：无（已是 FORK.md「上游同步」第 3 步）
- Seen：1（PR #15）

### #11c 改共享注册表须跨包复验

- 规则：`check:changed` 只跑同目录测试；共享注册表、Provider 额度/用量元数据、RPC 握手或品牌名的已知跨包测试已登记在孪生表中按改动选跑，未登记的仍须跨包检索复验（改握手须同步 `omp_transcript.ndjson`）并补登记。已是 `FORK.md` 交付协议第 5 条。
- 守卫：`fork/ci-twins.json`、`fork/scripts/run-twins.mjs`、`fork/scripts/run-twins.test.mjs`、`packages/shared/src/forkIdentity.guard.test.ts`
- Seen：2（PR #15、PR #35）

### #11d typecheck 缺一包却无报错

- 规则：`Static & Typecheck` 显示 N-1/N 却无可见报错时，进入失败包（如 `apps/server`）执行 `vp exec effect-tsgo tsrs --noEmit --pretty false` 看真实错误（常见：测试替身缺上游新增的服务方法）。
- 守卫：无（排障方法）
- Seen：1（PR #44）

### #11e 上游可配置侧栏的默认值与 Hidden

- 规则：合并上游可配置侧栏时，布局解析器与设置编辑器须共用 `packages/client-runtime/src/threadRowLayout.ts` 的 `DEFAULT_STORED_LAYOUT`；渲染层不得把显式设为 Hidden 的项加回来。
- 守卫：`apps/web/src/components/Sidebar.browser.test.tsx`
- Seen：1（PR #44）

## 协作与本地验证

### #4 `gh` 锁仓库、基线与 SHA

- 规则：`gh pr create` 须带 `--repo davidlokus/t3code-lmx --base lmx-lab`，`gh pr merge` 须带 `--match-head-commit <reviewed_sha>`，发版前须跑 `node fork/scripts/release-preflight.mjs <version>`。
- 守卫：无（已是 FORK.md「Git、分支、Worktree 与 PR」与「自动化发版流程」硬条款）
- Seen：1（PR #4）

### #5b 强感知改动先真机试装

- 规则：UI / Provider 强感知改动提 PR 前，优先在功能 worktree 跑 `bash fork/scripts/install-local-mac.sh <ver>` 真机试装验收。
- 守卫：无（已是 FORK.md「本地开发与验证门禁」Dogfood Gate）
- Seen：1（PR #11 → PR #12）

### #8a 跨模型 Review 前先过本地门禁

- 规则：交给 `omp` 做 Group 3 只读跨模型 Review 前，Coordinator 须先跑通 `vp fmt --check`、`vp lint`、`vp run --filter <affected> typecheck` 与受影响单测，不让 Reviewer 充当编译器。
- 守卫：无（流程约定，见 handoff.md 的 Pre-Review Gate）
- Seen：1（PR #11）

### #8b 后台子会话用 `hc run --bg`

- 规则：`hc` 后台子会话用 `hc run --bg --name ...` 启动；没有 `hc spawn`。
- 守卫：`packages/shared/src/forkIdentity.guard.test.ts`、`.agents/skills/t3lab-dev/references/handoff.md`
- Seen：1（PR #10 → PR #13）

### #8c 已知上游 macOS 本地测试差异

- 规则：本地 macOS 遇到下列失败时，先在干净 `origin/lmx-lab` 上对照确认属于基线，严禁顺手改无关上游测试脚手架；以 Ubuntu `Fork CI` 为准（Linux CI 均绿）。
  - `apps/web/src/components/ChatView.browser.test.tsx` 的 `a shortcut conditioned on rightPanelOpen sees the thread's open right panel`：单跑通过、整文件连跑超时；`fakeEnvironment.ts` 的 `installFakeEnvironment` 不向有 5 分钟 `idleTTL` 的 `serverEnvironment.configProjection` 推送新 `keybindings`，Linux 的 `mod+t === ctrl+t` 掩盖了它。
  - `apps/server/src/usage/UsageService.test.ts` 部分路径断言：macOS 的 `/var/folders` 与 `/private/var/folders` 软链解析不同，报路径前缀不等。
  - `apps/server/src/provider/Drivers/AntigravityDriver.test.ts` 的 `refreshes the selected executable and limits form capabilities to chat`（`supportsTextGeneration` 为 `false`）与 `keeps catalog default thinking levels when a chat session selects another level`（超时）：驱动把真实 `$HOME/.gemini/config` 链入实例 profile，本机非空的 `hooks.json` / `mcp_config.json` 会泄入测试；纯上游代码同样失败，`HOME=<空目录>` 下通过。
- 守卫：无（流程约定）
- Seen：1（PR #11）

### #8d 先快循环，再跑一次重门禁

- 规则：迭代期先跑局部 `vp run --filter <pkg> typecheck` 与受影响单测，全绿后再跑一次 `fork-gates.md` 的推送前重门禁，不要每次小改都重跑完整 `check:changed`。
- 守卫：无（流程约定，见 fork-gates.md）
- Seen：1（PR #12）

## Provider 与外部数据源

### #5a 先抽样真实 Provider 载荷

- 规则：读取或展示 Provider 运行时数据（usage、cost、model options、tools、transcripts）前，须抽样 `omp`（`~/.omp/agent/sessions/*.jsonl`、`omp --mode rpc`）与至少 1 个上游 Provider 的真实载荷，把字段真值表写进 `design.md` 后再写夹具；严禁靠猜写 Fixture。
- 守卫：无（已是 FORK.md 交付协议第 4 条）
- Seen：2（PR #11 → PR #12、PR #25）

### #6 `omp` 会话目录不继承 `PI_*`

- 规则：`provider-omp` 的 `resolveOmpSessionsDir()` 只认 `OMP_CODING_AGENT_SESSION_DIR`、`OMP_CODING_AGENT_DIR`、实例 `--session-dir` 与默认 `~/.omp/agent/sessions`，严禁回退读 `PI_CODING_AGENT_DIR` / `PI_CODING_AGENT_SESSION_DIR`。
- 守卫：`packages/provider-omp/src/server/usage.test.ts`
- Seen：1（PR #12）

### #15a 外部日志按响应级 ID 去重

- 规则：扫描外部网关 / CLI 日志前先读上游写入方源码核实计费语义；只按响应级 ID（如 `response_id`）或整行内容哈希去重并保留无 ID 行，严禁按路由 / 尝试级 ID（如 Magpie `route_id` / `rid`）去重：已计费的失败尝试共享 `route_id` 且无 `response_id`，`route_id` 重启后还会碰撞。
- 守卫：`apps/server/src/usage/localSources/magpie.test.ts`
- Seen：1（PR #26）

### #15b 外部本地文件跟随软链

- 规则：读外部本地配置与缓存文件时，不得用 `lstat().isFile()` 或 `Dirent.isFile()` 拒绝 dotfiles 软链；用跟随软链的 `stat().isFile()`（`Dirent` 也接受 `isSymbolicLink()`），`ENOENT` 时用 `lstat` 区分断链并保持 fail-closed。
- 守卫：`apps/server/src/usage/localSources/claudeSwap.test.ts`
- Seen：1（PR #26）

### #15c 共享组织排重比对用户身份

- 规则：多账号活跃排重在双方都带 `organizationUuid` 时还须比对 `accountUuid` / `email`，不得仅凭组织相同误排共享组织内的其他席位。
- 守卫：`apps/server/src/usage/localSources/claudeSwap.test.ts`
- Seen：1（PR #26）

### #16a 异步工具墓碑跨回合保留

- 规则：Provider 异步工具的迟到进度墓碑（如 `omp` / `pi` 的 `endedToolCalls` / `endedToolCallIds`）须为连接或线程级并带有限容量 FIFO 淘汰，严禁在 `agent_start` / `agent_end` / `session_settled` 边界清空（`onDetachedToolUpdate` 会跨回合迟到）；跨回合子代理归属表只存轻量 ID / 序号，不钉住完整 `ActivePiTurn`。
- 守卫：`packages/provider-omp/src/server/protocol.test.ts`、`packages/provider-pi/src/server/adapter.test.ts`
- Seen：1（PR #31）

### #16b SDK 费用先核实累计还是单轮

- 规则：把 SDK 费用字段映射到每轮 `TurnTokenUsage.costUsd` 前，须查真实 SDK 类型与运行时行为（如 Claude Agent SDK 的 `SDKResultMessage.total_cost_usd` 是跨会话累计账本）；累计值只在有可信基线时按单调差值计入本轮，无基线的恢复首轮留空。
- 守卫：`apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.test.ts`、`apps/server/src/provider/TurnTokenUsage.test.ts`
- Seen：1（PR #32）

## UI 与多环境

### #7 Base UI 浮层内不嵌套 `<Popover>`

- 规则：已在 `<Popover>` 内的面板（如窄屏 `ThreadDetailsCard`）不得再嵌套 `<Popover>`；改用 `<Menu>` + `<MenuCheckboxItem variant="switch" closeOnClick={false}>`，并在外层卡片 `onOpenChange` 的点外 / 焦点外移守卫中放行该菜单的 `data-*` 容器属性。
- 守卫：`apps/web/src/fork/hud/hudUi.browser.test.tsx`
- Seen：1（PR #11）

### #9a 可选协议字段按回显与贡献源生效

- 规则：协议大版本（如 `USAGE_CONTRACT_VERSION`）不变而新增可选过滤 / 窗口字段时，前端须按服务端回显字段与去重后的 `contributingEnvironments` 判断生效范围（旧服会忽略新字段或拒绝 >24h 的 DST `Today`）；范围失败或全被旧服排除时不渲染伪 `$0`、预算或导出；`AsyncResult` 失败但保留 `previousSuccess` 时按环境 + 时间锚点钉住，防双查询键震荡。
- 守卫：`apps/web/src/state/usage.test.ts`、`apps/web/src/fork/usage/usageDashboard.browser.test.tsx`
- Seen：1（PR #14）

### #13a 覆写键基于全量舰队身份

- 规则：持久化账号级覆写键须基于未过滤全量舰队（`identityPresentations`）做规范身份消歧，用无碰撞 JSON 元组键，不用冒号拼接或首路由 key；「Reset defaults」只重置视图偏好，不清用户数据。
- 守卫：`packages/shared/src/usageLimitsIntelligence.test.ts`、`apps/web/src/fork/usage/usageLimitsIntelligence.browser.test.tsx`、`apps/web/src/fork/usage/usageDashboard.logic.test.ts`
- Seen：1（PR #20）

### #13b 稀疏额度读数只继承兼容字段

- 规则：稀疏流式更新、探测竞态与混合舰队合并时，仅当窗口 `kind`、时长、`unit`、`limitAmount`、`scopeLabel`、`category` 全部兼容才继承省略字段；不得把无单位数值与单位拼成伪货币数额，旧读数不得覆盖较新路由的显式清空（如 `balances: []`）。
- 守卫：`packages/provider-core/src/server/usageLimits.test.ts`、`packages/shared/src/usageLimitsIntelligence.test.ts`
- Seen：1（PR #20）

### #13c 纯日期按 UTC 渲染

- 规则：纯日期 `YYYY-MM-DD` 经 `Date.parse` 为 UTC 午夜，渲染日历须传 `timeZone: "UTC"`，否则负偏移时区早一天。
- 守卫：`apps/web/src/fork/usage/usageLimitsIntelligence.browser.test.tsx`
- Seen：1（PR #20）

### #14a 设置联合类型双向能力协商

- 规则：扩展持久化设置联合类型（如 `UsageLimitSourceConfig.kind`）须双向能力协商：客户端以 `clientCapabilities` 声明，服务端 `redactServerSettingsForClient` 按能力为旧客户端裁剪（否则旧客户端解码 `ServerSettings` 失败），并在 `ExecutionEnvironmentCapabilities` 广播支持位，前端连旧服时隐藏新选项。
- 守卫：`apps/server/src/serverSettings.test.ts`、`packages/client-runtime/src/connection/compatibility.test.ts`、`packages/client-runtime/src/connection/resolver.test.ts`、`apps/server/src/environment/ServerEnvironment.test.ts`
- Seen：1（PR #23）

### #14b 配额源随机 ID 与 `key` 重挂

- 规则：共享固定端点的独立账号源须分配不复用的随机 ID（防双标签页并发覆盖、删后重加继承旧覆写）；切换带 `SecretSourceInput` 的类型时用 `key` 重挂组件，清空未提交的 picker 状态。
- 守卫：`apps/web/src/components/settings/AddUsageLimitSourceDialog.logic.test.ts`、`apps/web/src/components/settings/AddUsageLimitSourceDialog.browser.test.tsx`
- Seen：1（PR #23）

### #17 来源筛选身份包含来源类型

- 规则：来源筛选的内部 ID 须包含来源类型与规范化 key，不得只用显示 key；真实 provider 名为 `custom`、`default` 或 `other` 时，仍须与同名回退类别独立计数、过滤和选择。
- 守卫：`apps/web/src/fork/model-picker/modelPickerNavigation.logic.test.ts`、`apps/web/src/fork/model-picker/modelPickerNavigation.browser.test.tsx`
- Seen：1（`feat/chat-model-picker-navigation` 合入前验收，尚未创建 PR）

### #18 浮层验收覆盖实际绘制边界

- 规则：新增浮层控件须同时验证遮盖顺序、窄屏弹层边界与全部控件可达；`inert` 不隔离绘制层级，工具栏的 min-content 也不得撑开受视口约束的弹层。
- 守卫：`apps/web/src/fork/model-picker/modelPickerNavigation.browser.test.tsx`
- Seen：1（`feat/chat-model-picker-navigation` 合入前验收，尚未创建 PR）

## 持久化、密钥与本机文件系统

### #9b 升级缓存版本同步旧文件名

- 规则：升级持久化缓存版本号（如 `usage-scan-cache-v*.json`）时，全局搜索旧文件名并同步更新所有升级测试断言。
- 守卫：`apps/server/src/usage/UsageService.test.ts`
- Seen：1（PR #14）

### #9c 与上游同号碰撞须继续递增

- 规则：上游同步若与上游同一缓存版本号、不同字段槽位碰撞，严禁沿用同号：继续递增，旧号移入 `LEGACY_SCAN_CACHE_FILE_NAMES`，按结构特征识别旧 Fork 缓存做无损迁移并补回归单测。已是 `FORK.md` 交付协议第 5 条。
- 守卫：`apps/server/src/usage/usageScanCache.test.ts`、`apps/server/src/usage/UsageService.test.ts`
- Seen：1（PR #35）

### #10 macOS 路径探测逐级 `readLink`

- 规则：为防 TCC 弹窗，macOS 服务端对用户目录做 `.git` 等探测时，不得只做词法前缀排除或固定深度截断，也不得跨扫描缓存“非符号链接”负结果；须从根由外向内逐级 `readLink`（只放行 `/var -> private/var`、`/tmp -> private/tmp`），超上限即 fail-closed，缓存只限单次扫描。
- 守卫：`apps/server/src/usage/usageProjectResolution.test.ts`
- Seen：1（PR #14）

### #14c 凭证请求校验 header 并关 tracer

- 规则：带凭证的出站请求在构造 Fetch `Headers` 前须拒绝控制字符与非 ISO-8859-1 字节，并用 `Effect.withTracerEnabled(false)` 阻止 HTTP 子 span 导出含密钥的异常。
- 守卫：`apps/server/src/usage/UsageLimitSources.test.ts`
- Seen：1（PR #23）

### #14d Secret 轮询分离可见快照与缓存

- 规则：含 `SecretResolver` 引用的轮询服务须把可见快照与按 `endpoint + authIdentity`（区分 `key:<sha256>`、`none`、`unresolved`）索引的 last-good 缓存分开；异步解析与 digest 在设置写锁外，最终校验有效配置、provider 绑定与 `SecretResolver.revision` 并发布在 `settingsService.withSettingsSnapshot` 原子段内；其他写者（如 `consumeResetCredit`）不得用缓存集合覆盖可见快照。
- 守卫：`apps/server/src/usage/UsageLimitSources.test.ts`
- Seen：1（PR #23）
