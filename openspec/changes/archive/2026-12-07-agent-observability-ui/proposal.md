# Proposal: T3 Lab Agent Observability & Context Grid UI (`agent-observability-ui`)

- **设计参考**：Marked `0d4b4eb7-3299-575d-a1c4-0cf9cad9e9fc`（_An agent trace timeline with a context grid_ by Chris Nijhof）
- **协作分工**：Lead / Coordinator `agy`（Gemini 4 Neon XHigh）× Parallel Co-Developer `mcode`（Minimax Code `0.8.4`，`Auto | ✦ M4 · Effort max | Context 400K`），通过本地 Orca CLI 隔离 worktree 并行开发，严格执行非重叠文件归属围栏与异构 **Author ≠ Reviewer** 交叉审查。

## Why

T3 Lab 已在 `apps/web/src/fork/` 与 `packages/contracts/` 中采集了完整的上下文分桶、请求级 TTFT/TPS、提示词缓存命中与多代理运行态数据，但当前呈现较为扁平：`ComposerContextCard` 仅展示 `7px` 细条且自动压缩阈值不直观；会话统计弹层缺少一眼可读的模型/单轮性能概览卡；右侧 `HudActivityCard` 仅有平铺列表而无多代理并行泳道与因果连接；`NativeSubagentInspectorPane` 缺少只读 `Raw` 原始载荷/重试错误视图及右对齐语义结果摘要。本次在不新增协议字段、不引入常驻重绘动画、不侵入上游核心文件的前提下，将上述高价值可观测性模式落地到既有 Fork 表面。

## What Changes

### Phase 1（P0 — 上下文华夫格与单轮性能概览）

- **Context Window Waffle Grid + 显式压缩阈值**：
  - 新增 `apps/web/src/fork/telemetry/ContextWaffleGrid.tsx`（Track A `mcode`），将 `ComposerContextCard` 中的 `7px` 细条升级为 20×8（160 格）圆角华夫格，按比例填充各类 token 桶（`messages`、`systemPrompt`、`systemBase`、`compactionBase`、`tools`、`mcpTools`、`skills`、`subagents`、`rules`、`plugins`、`memories`、`custom`、`unspecified`、`free`）。
  - 保留格子 ↔ 图例行双向悬浮联动高亮与子桶展开能力。
  - 当 `autoCompactTickPercent` 非空时，在华夫格对应行位绘制水平琥珀色虚线阈值线（`border-warning/85`），对阈值之后的空闲格施加柔和暖色区分，并在底部将 `Compaction starts at ~<tokens>` 提示与 `Compact now` 操作按钮成对呈现。
  - 在 `composerContextCard.logic.ts` 中新增纯函数 `buildContextWaffleGrid`（最大余数法保证 160 格精确守恒、微小非零活跃桶至少保留 1 格、`maxTokens`/`autoCompactTickPercent` 为 `null` 时安全降级）并输出 `autoCompactThresholdTokens`。
  - 严格保留全部语义色 token（`shadcn/no-raw-colors`）及弹层无中点 `·` 约定（`ComposerTelemetryControl.browser.test.tsx`）。

- **Model / Turn Performance Telemetry Summary Card**：
  - 新增 `apps/web/src/fork/telemetry/ModelTurnTelemetryCard.tsx`（Track A `mcode`）与 `apps/web/src/fork/telemetry/turnTelemetrySummary.logic.ts`（Track B `agy`）。
  - 集成于 `ComposerSessionStatsCard` 顶部（同时服务 `ComposerTelemetryControl` 的「Session stats」标签与 `ComposerSpeedControl` 速度表弹层），尊重 `2026-12-06-hud-prune-context-session` 的决策，不在右侧 HUD 重新堆叠重复的 `hud-session-card`。
  - 卡片结构：头部展示活跃模型名 + 阶段徽章（如 `Latest turn` / `Final answer` / `Running` / `Session`）；4 列 `tabular-nums` KPI；单条 3 段胶囊占比条（`Input` / `Cached` / `Output`，带 `2px` 间隙）+ 紧凑图例。
  - **多 Provider 优雅降级**：当 TTFT 与 tok/s 可用（如 Antigravity 或具备完整耗时/首字延迟的轮次）时展示 `First token` / `Speed` / `Output` / `Cost`；缺失 TTFT/TPS 时自动降级为 `Duration` / `Input` / `Output` / `Cost`（或 `Est. cost`），绝不伪造 `$0` 或满屏空破折号。

### Phase 2（P1 — 多代理泳道与子代理三视图）

- **Multi-Agent / Subagent Swimlane Trace View**：
  - 新增 `apps/web/src/fork/hud/SwimlaneTraceView.tsx`（Track A `mcode`）与 `apps/web/src/fork/hud/swimlaneTrace.logic.ts`（Track B `agy`）。
  - 在右侧 HUD `HudActivityCard` 头部新增轻量 `List | Trace` 视图切换（默认 `List`，保持现有紧凑密度与测试兼容），支持按轮次筛选（`Latest` / `All` / 指定 Turn）与长空闲间隙压缩（静态断点标记，保证短工具调用不被长等待挤压成不可见像素）。
  - 泳道结构：主线程泳道 + 每个 Subagent / 子线程一条语义色泳道（循环使用 `info` / `guest` / `warning` / `success` / `primary`）；区分 `Thinking`（中性实心）、`Tool / Active`（泳道语义色）、`Waiting`（静态 SVG 45° 斜线阴影，零动画）、`Failed`（柔和红色描边 + `×`）、`Response`（浅色收尾胶囊）。
  - 虚线垂直连接线 + 圆点锚标表示子代理 fork / join 回到主线程的因果关系。
  - 使用 Base UI `<Tooltip>`（严禁在可能处于 `<Popover>` 内的右栏再嵌套 `<Popover>`，遵循 `LESSONS.md #7`）呈现富悬浮卡：名称、可选重试标记、简明摘要与单行微指标（时长 / tokens / 费用）。
  - 点击子代理块沿用既有导航（打开 `NativeSubagentInspectorPane`、`openSideThread` 或远端链接）；点击主线程块定位并滚动到主聊天区对应的 `[data-message-id]` / `[data-timeline-row-id]`。

- **Subagent Inspector 三向视图（`Result / Steps / Raw`）与语义行摘要**：
  - 新增 `apps/web/src/fork/subagent/subagentInspector.logic.ts`，扩展 `apps/web/src/fork/subagent/NativeSubagentInspectorPane.tsx`。
  - 将 OMP 子代理的 `Result | Process` 升级为 `Result | Steps | Raw`；非 OMP 原生子代理开放只读 `Result | Raw`（若父投影无 `ompCapabilities` 仍**严格零 OMP RPC、零写操作控件**，并同步更新隔离测试断言）。
  - `Steps` 行支持右对齐语义结果摘要芯片（基于真实时间戳增量计算耗时、真实超时/错误识别如红色 `Timed out after 2.3s`、无歧义的行数/JSON 数组行数摘要，绝不杜撰数字）与可折叠正文/Thinking。
  - `Raw` 标签提供只读格式化 JSON 与一键复制，并集中展示子代理记录、原始过程消息（OMP）以及 `retryErrors` / 错误工具结果诊断（Antigravity 会话可用时附带重试错误）。

## Assumptions

- 尊重 `2026-12-06-hud-prune-context-session`，Model / Turn Telemetry Summary Card 收口在 `ComposerSessionStatsCard` 顶部（覆盖 Composer 遥测弹层与速度表弹层），不恢复右侧 `hud-context-card` / `hud-session-card`。
- `HudActivityCard` 默认展示 `List` 模式，有时间跨度数据时可一键切换 `Trace` 泳道模式，避免挤压右栏默认高度并保持现有浏览习惯。
- `ComposerTelemetryControl` 弹层宽度从 `md`（320px）微调至 `lg`（384px，受 `max-w-[calc(100vw-2rem)]` 约束），`ComposerSpeedControl` 从 `296px` 调至 `w-[356px] max-w-[calc(100vw-2rem)]`，确保 20×8 华夫格与 4 列 KPI 在窄屏与桌面端均不溢出、不拥挤。
- 主机未全局安装 `openspec` 二进制（`~/github/02-harness-skills/OpenSpec` 未构建 `dist/`），本变更按 `openspec/schemas/t3lab-light/schema.yaml` 手工生成并保持完整结构一致。

## Out of Scope

- **不做 `0.5x / 1x / 2x` 动画回放拖动条**（违反 `AGENTS.md` 禁止持续重绘动画规定，且实用性不如点击跳转）。
- **不做全屏接管仪表盘**（保持交互式编码客户端定位，所有视图留在 Composer 弹层、右侧 HUD 与 Inspector 内）。
- **不新增重复审批栏**（复用既有 `ComposerPendingApprovalActions.tsx` / `ChildThreadApprovals.tsx`）。
- 不改动 `packages/contracts`、`apps/server`、`apps/mobile`、`apps/mobile-nitro`、`apps/desktop` 或任何上游核心组件文件。
- 不提交 `.agents/mcp_config.json`、`.omp/mcp.json` 或外部 handoff 文档；未经用户确认不推送分支、不开 PR。

## 文件归属围栏（File Ownership Fences）

| Track       | Agent                                         | Worktree / Branch                           | 独占可写路径                                                                                                                                                                                                                                                                                                                                               |
| ----------- | --------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Track A** | `mcode` (`Auto \| ✦ M4 · Effort max \| 400K`) | Orca child worktree (`obs-visual`)          | `apps/web/src/fork/telemetry/ContextWaffleGrid.tsx`、`apps/web/src/fork/telemetry/ModelTurnTelemetryCard.tsx`、`apps/web/src/fork/hud/SwimlaneTraceView.tsx`                                                                                                                                                                                               |
| **Track B** | `agy` (Gemini 4 Neon XHigh)                   | 主 worktree (`feat/agent-observability-ui`) | `openspec/changes/agent-observability-ui/**`、所有 `*.logic.ts` 与 `*.test.*`、`NativeSubagentInspectorPane.tsx`；审阅合并 Track A 后集成 `ComposerContextCard.tsx`、`ComposerSessionStatsCard.tsx`、`ComposerTelemetryControl.tsx`、`ComposerSpeedControl.tsx`、`HudActivityCard.tsx`、`ThreadHudSections.tsx` 与 `apps/web/src/i18n/translations/*.json` |
| **Track C** | Fresh read-only `mcode` + `agy`               | 只读审查                                    | 无写权限（`agy` 审 Track A；全新只读 `mcode` 审 `git diff <PLAN_SHA>`）                                                                                                                                                                                                                                                                                    |

## 上游同步冲突面

- **新增独立文件**：
  - `openspec/changes/agent-observability-ui/{.openspec.yaml,proposal.md,tasks.md}`
  - `apps/web/src/fork/telemetry/ContextWaffleGrid.tsx`
  - `apps/web/src/fork/telemetry/ModelTurnTelemetryCard.tsx`
  - `apps/web/src/fork/telemetry/turnTelemetrySummary.logic.ts`
  - `apps/web/src/fork/telemetry/turnTelemetrySummary.logic.test.ts`
  - `apps/web/src/fork/hud/SwimlaneTraceView.tsx`
  - `apps/web/src/fork/hud/swimlaneTrace.logic.ts`
  - `apps/web/src/fork/hud/swimlaneTrace.logic.test.ts`
  - `apps/web/src/fork/subagent/subagentInspector.logic.ts`
  - `apps/web/src/fork/subagent/subagentInspector.logic.test.ts`
- **修改现有 Fork 独立文件**：
  - `apps/web/src/fork/telemetry/{composerContextCard.logic.ts,composerContextCard.logic.test.ts,ComposerContextCard.tsx,ComposerSessionStatsCard.tsx,ComposerTelemetryControl.tsx,ComposerSpeedControl.tsx,ComposerCards.browser.test.tsx,ComposerTelemetryControl.browser.test.tsx}`
  - `apps/web/src/fork/hud/{HudActivityCard.tsx,ThreadHudSections.tsx,hudUi.browser.test.tsx}`
  - `apps/web/src/fork/subagent/{NativeSubagentInspectorPane.tsx,NativeSubagentInspectorPane.browser.test.tsx}`
  - `apps/web/src/i18n/translations/*.json`
- **上游文件最小 `// fork:` 钩子**：无（完全零上游核心文件改动）。

## Payload Truth Table & 4-Quadrant Defense Matrix

### 1. 既定 Wire Contract 载荷真值表（核验自 `packages/contracts/src/`）

| Provider / Source             | Contract 文件                                    | 关键字段与类型                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 空值 / `0` / 未开始 / 错误行为                                                                                                                                                                    | 更新 cadence           |
| ----------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Antigravity Session Telemetry | `packages/contracts/src/antigravityTelemetry.ts` | `context.{usedTokens,maxTokens,usedPercent,inputTokens,cacheReadTokens,outputTokens,compactedPending,categories[]}`; `stats.{turnCount,stepCount,totalTokens,inputTokens,cacheReadTokens,outputTokens,cacheHitPercent,tps,latestTps,avgTtftMs,lastTtftMs,modelTimeMs,toolTimeMs,retryCount}`; `recentRequests[]`（上限 64，`kind`, `model`, `inputTokens`, `cacheReadTokens`, `outputTokens`, `ttftMs`, `durationMs`, `tps`, `retries`, `retryErrors[]`, `error`）                                                                                                                | `available: false` 时 `context`/`stats` 为 `null`、`recentRequests` 为 `[]`；`maxTokens`/`ttftMs`/`tps` 可为 `null`；辅助请求 `kind: "compaction" \| "checkpoint"` 须排除出生成速率与单轮性能摘要 | 弹层打开时 `refresh()` |
| OrchestrationV2 Projection    | `packages/contracts/src/orchestrationV2.ts`      | `providerTurns[]`（`id`, `ordinal`, `status`, `model`, `startedAt`, `completedAt`, `tokenUsage`, `turnTokenUsage`）；`turnItems[]`（`id`, `type`, `status`, `startedAt`, `completedAt`, `updatedAt`, `providerTurnId`, `nodeId`, `input`, `output`, `exitCode`, `outputIndicatesFailure`, `fileName`, `pattern`, `patterns`, `toolName`, `messageId`）；`subagents[]`（`id`, `origin`, `driver`, `status`, `title`, `model`, `executedModel`, `prompt`, `progress`, `result`, `usage`, `startedAt`, `completedAt`, `updatedAt`, `childThreadId`, `remoteChild`, `nativeTaskRef`） | `startedAt`/`completedAt` 可为 `null`；`usage` 可为 `undefined`；`exitCode !== 0` 或 `outputIndicatesFailure === true` 视为失败；`promptDropped` 轮次须忽略                                       | WS 实时投影推送        |
| OMP Subagent Transcript       | `packages/contracts/src/ompLiveControls.ts`      | `OmpSubagentMessageEntry`: `{ role: "user" \| "assistant" \| "toolResult" \| "system", text: string, thinking?: string, toolName?: string, isError?: boolean, timestamp?: number }`                                                                                                                                                                                                                                                                                                                                                                                               | `thinking`/`toolName`/`isError`/`timestamp` 均为可选；纯空白且无 `thinking` 的条目在 `Steps` 过滤掉，在 `Raw` 原样保留供排障；非 `omp` driver 禁止发起 RPC                                        | 点击标签 / 手动刷新    |

### 2. 四象限防御检查

| 象限                                    | 设计与测试约束                                                                                                                                                                                                            |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. 旧服 / 非 Antigravity 缺可选字段** | `autoCompactTickPercent`/`maxTokens`/`ttftMs`/`tps`/`cost`/`timestamp` 均允许 `null`/`undefined`；缺失时优雅降级为 `summary` KPI 或隐藏阈值线，绝不伪造 `$0` 或虚假耗时                                                   |
| **2. 失败 / 错误态保留与诊断**          | 失败命令（`status === "failed"`、`exitCode !== 0`、`outputIndicatesFailure`）与超时/报错 `toolResult` 在泳道与 `Steps` 中显式标红，`Raw` 展示原始载荷与 `retryErrors`；OMP 查询失败保留友好空态与刷新按钮                 |
| **3. 多实例 / 多 Provider 隔离**        | 非 `omp` 子代理不构造 `ompCapabilities` / `ompSubagentMessages` atom；非 `antigravity` 线程不发 Antigravity telemetry RPC；子代理泳道按规范 `id` 去重，主线程与子代理指标不重复累加                                       |
| **4. 持久化存储与浮层边界**             | 不修改 `hudOptionsStore` 存储版本（无新增持久化键碰撞）；`HudActivityCard` 的泳道悬浮卡使用 `<Tooltip>` 而非嵌套 `<Popover>`（守卫 `LESSONS.md #7`）；所有弹层受 `max-w-[calc(100vw-2rem)]` 约束（守卫 `LESSONS.md #18`） |

## Surface Matrix

| Surface   | Status   | Notes                                                                             |
| --------- | -------- | --------------------------------------------------------------------------------- |
| Web       | Affected | 升级 Composer 上下文华夫格、单轮性能卡、HUD 多代理泳道、子代理三向视图            |
| Desktop   | Indirect | Electron 壳直接复用 `apps/web`，不改动主进程或打包入口                            |
| Mobile    | N/A      | 本次未改动 `apps/mobile` / `apps/mobile-nitro`                                    |
| Server    | N/A      | 全部复用既有 `antigravityTelemetry`、`ompLiveControls` 与投影事件                 |
| Contracts | N/A      | 零协议字段变更                                                                    |
| Providers | Indirect | 纯前端多 Provider 优雅降级（Antigravity / OMP / Claude / Codex / Replay）         |
| i18n      | Affected | 新增 `gt-react` 文案并同步 `apps/web/src/i18n/translations/*.json`（11 语言目录） |
