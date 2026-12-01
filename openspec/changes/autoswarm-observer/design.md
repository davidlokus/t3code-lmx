# Design: AutoSwarm Observer Panel (Phase 1 · Read-Only)

## 1. 架构总览

Phase 1 将 AutoSwarm 观测能力设计为**严格环境归属（Per-Environment）、默认关闭（Opt-in）、纯 TypeScript 零 Sidecar、完全旁路核心编排**的独立子系统：

```mermaid
flowchart LR
    subgraph WebClient["Web / Electron Renderer (apps/web)"]
        Sidebar["SidebarChrome · 轻量计数徽章"]
        SwarmPage["/swarm · AutoSwarmPage\n3-Tab + Tree + P2P Timeline + Inspector"]
        HudCard["Thread HUD · call_<hex> 快捷跳转"]
        Labs["Settings → Labs · Opt-in 开关与路径"]
    end

    subgraph Runtime["packages/client-runtime"]
        ServerAtoms["serverEnvironment:\nautoswarmCounts / autoswarmSessions / autoswarmCallDetail"]
        Compat["compatibility.ts · clientCapabilities += autoswarmObserver"]
    end

    subgraph HostServer["Target Environment Server (apps/server)"]
        WS["ws.ts · 4 Thin RPC Handlers\n(Auth: orchestration:read)"]
        Service["AutoswarmObserverService (Effect Service)\npaths + liveness + model + lens + streams"]
        Disk[("<AUTOSWARM_HOME>\nconfig.json · agents/* · calls/*\n严格只读，零写入")]
    end

    Sidebar -->|"autoswarm.subscribeCounts"| ServerAtoms
    SwarmPage -->|"autoswarm.subscribeSessions\nautoswarm.getCallDetail (on-demand)"| ServerAtoms
    HudCard -->|"复用 autoswarmSessions (仅当存在 call_ 引用)"| ServerAtoms
    Labs -->|"server.updateSettings"| ServerAtoms
    ServerAtoms -->|"Authenticated WS RPC"| WS
    Compat -.->|"能力协商"| WS
    WS --> Service
    Service -->|"TCC Guard + lstat + UTF-8 Paging"| Disk
```

### 关键架构不变量

1. **绝不膨胀 `ShellStream` / `ThreadStream`**：所有 AutoSwarm 状态与详情走独立 RPC 通道；未打开 `/swarm` 时仅存在极轻量的 `autoswarm.subscribeCounts`（或零订阅），打开 `/swarm` 时拉取不含 `events.jsonl` 的摘要树，选中某个 Worker 时才按需调用 `autoswarm.getCallDetail`。
2. **关闭即零开销**：当环境设置 `autoswarmObserver.enabled === false` 时，`AutoswarmObserverService` 不建立文件系统监听、不启动存活心跳、不对 `AUTOSWARM_HOME` 执行任何 `stat`/`readdir` 调用。
3. **远端透明一致**：所有路径解析、TCC 防护、进程存活探针、JSON/JSONL 读取都在**目标环境服务端**运行，Web 客户端只需切换 `environmentId` 即可观测本机、Tailscale、SSH 或远端主机上的 AutoSwarm 集群。
4. **严格只读（Phase 1）**：服务端不调用 `mkdir`、`writeFile`、`open(w/a)`，不创建任何 `.lock` 文件，也不拉起 `autoswarm` CLI 写子进程。

---

## 2. 真实载荷真值表（Payload Truth Table）

以下字段形状均基于 `/Users/liamx/github/02-harness-skills/AutoSwarm`（`local/custom-agents` `@6194f72`）源码核验，并对照本机实盘 `/Users/liamx/Library/Application Support/autoswarm`（只读抽样 64 个 `agent.json`、44 个 `calls/call_*`、127 个审批、10 条消息、21 个 `events.jsonl`、0 软链、0 解析错误）确认（遵守 `FORK.md` / `LESSONS.md #5`）：

### 2.1 `AUTOSWARM_HOME` 路径解析顺序与磁盘目录树

解析优先级（`src/autoswarm/records.py:26-35`）：

1. 环境设置 `settings.autoswarmObserver.homePath`（非空时展开 `~` 并 `path.resolve`）；
2. 服务端环境变量 `AUTOSWARM_HOME`（非空时展开 `~` 并 `path.resolve`）；
3. 平台默认路径：
   - **macOS (`darwin`)**：`~/Library/Application Support/autoswarm`（非 TCC 受保护目录）
   - **Linux / 其他 POSIX**：`${XDG_STATE_HOME || ~/.local/state}/autoswarm`
   - **Windows (`win32`)**：`${LOCALAPPDATA || ~/AppData/Local}/autoswarm`

### 2.2 核心 JSON 记录真值与已验证陷阱

| 文件                                                                                      | 必填字段                                                                                                                                                                                                                                  | 可选/可空字段与实盘差异                                                                                                                                                                                                                       | 实盘陷阱与解析守卫                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `config.json`                                                                             | 无（文件可缺失）                                                                                                                                                                                                                          | `events?: { capture?: true\|false\|"auto", max_call_mb?: number }`, `approvals?: { delegate_to_parent?: boolean }`, `providers?: Record<string, ...>`                                                                                         | 默认 `delegate_to_parent = true`；实盘 `capture = "auto"`；文件 mode 0600。                                                                                                                      |
| `agents/<id>/agent.json`                                                                  | `agent_id`, `call_id: string\|null`, `owner_id: string\|null`                                                                                                                                                                             | `parent?: ParentBinding\|null`, `desk_controller?: boolean`, `created_at?`, `name?: string\|null`, `title?`, `idle?`, `peers?`, `rules?`, `permission?`, `permissions?`                                                                       | 历史调用可能缺失 `agent.json` → 合成 `{ agent_id: call_id, call_id, owner_id: null, name: null, peers: [] }`；实盘 29/29 `main_*` 的 `parent` 为 `null`。                                        |
| `calls/<id>/task.json`                                                                    | `call_id`, `provider`, `prompt`, `workspace`, `created_at`, `command[]`, `provider_args[]`, `native_options`, `return_mode`, `message_only`                                                                                               | 可空：`parent`, `native_session_id`, `model`, `effort`, `previous_call`, `delegate_approvals`；可选：`agent_id`, `controller_id`, `communication`, `attachments`, `attachment_dirs`, `native_transport`, `skill`, `permission`, `permissions` | 锚点文件（缺失/损坏即跳过该 call）；实盘 44/44 `parent: null`，14/44 缺失 `attachments`；`provider` 必须保持开放字符串。                                                                         |
| `calls/<id>/handle.json`                                                                  | `pid`, `identity: string\|null`, `runner_lock`, `started_at`, `native_session_id: string\|null`, `phase`, `account`                                                                                                                       | `child_pid?`, `native_capabilities?`, `endpoint?`, `native_version?`, `diagnostic?`, `permission_unavailable?`, `images_as_paths?`                                                                                                            | **macOS 实盘陷阱**：`identity` 混有中文 `LC_TIME`（`六 11月/28 07:18:39 2026`）与英文（`Mon Nov 23 07:12:24 2026`），绝不能只靠字符串全等判活！                                                  |
| `calls/<id>/result.json`                                                                  | `call_id`, `agent_id`, `controller_id: string\|null`, `provider`, `native_session_id: string\|null`, `outcome: "completed"\|"failed"\|"cancelled"`, `content`, `error: string\|null`, `artifacts[]`, `finished_at`, `requested_selection` | `exit_code?: number\|null`, `error_code?`, `finish_reason?`, `permission_denials?`, `diagnostics?`                                                                                                                                            | 存在即终态（跳过存活探针）；磁盘永不写 `"interrupted"`；实盘 `exit_code` 含负数 `-15`（7/44，POSIX 信号终止正常值）。                                                                            |
| `calls/<id>/delivery.json` & `received.json` & `cancel.json` & `communication-error.json` | `delivery`: `state`, `continued`, `call_id`, `at`; `cancel`: `call_id`, `at`                                                                                                                                                              | `received` 双形态：`{call_id, at}` 或 `{at, mechanism:"claude_stop_hook"}`（无 `call_id`）；`communication-error` 双形态：`{at, code, detail}` 或 `{at, error}`                                                                               | 必须兼容两种 JSON 形态，不可将 `call_id` 或 `error` 设为严格必填。                                                                                                                               |
| `calls/<id>/approvals/<aid>/{request,decision,resolution}.json`                           | `request`: `kind` (`approval_required`\|`interaction_required`), `call_id`, `request_id`, `provider`, `native_request_id`, `native_turn`, `native_request`, `workspace`, `scopes[]`, `delegate_to_parent`, `created_at`, `request_file`   | `interaction_required` 附加 `response_format`, `response_help`, `user_required`；`decision` 双形态：权限 `{decision:"allow"\|"deny", scope, message}` vs 问答 `{response: Record}`；`resolution`: `{state, at}`；邻接可选 `reply-error.json`  | **实盘陷阱**：`native_request_id` 为 `string \| number`（116 条 Claude Code 字符串 + 11 条 ACP Grok/Cursor 整数）！Schema 必须接受 `Schema.Union([Schema.String, Schema.Number])` 并规范化展示。 |
| `agents/<id>/messages/<mid>/{message,delivery}.json`                                      | `message`: `kind` (`agent_message`\|`user_message`\|`communication_issue`), `message_id`, `from`, `to`, `content`, `interrupt`, `reply_to: string\|null`, `created_at`                                                                    | `delivery.json` 可缺失（实盘 1/10 缺失 → 默认 `state: "queued"`）；`delivery.state`: `queued\|submitted\|delivered\|needs_attention`；`communication_issue` 的 `content` 为 JSON 字符串                                                       | 缺失 `delivery.json` 不得视为错误；支持展示 `communication_issue` 结构化摘要。                                                                                                                   |

### 2.3 全部 16 种 Provider 真值矩阵与 `events.jsonl` 磁盘现实

实盘核验（`capture: "auto"`）：`capture.NATIVE_RECORDS` 仅包含 13 个上游 Provider，因此 **`agy`（3/3）、`pi`（2/2）、`omp`（5/5）始终持久化 `events.jsonl`**，而近期 `claude-code`、`codex`、`cursor`、`hermes`、`kimi`、`grok` 仅在运行期写 `live.jsonl` 并在退出后删除。UI 必须将 `stream.available === false` 视为正常状态（展示 Prompt / Result / Approvals / Messages + 温和说明）。

| Canonical ID       | 别名（`canonicalProvider`）                              | 显示名           | 协议 / Lens 族                   | `capture:"auto"` 退出后留存 `events.jsonl` | T3 图标复用与 Lens 要点                                                                                                                                                                                                              |
| ------------------ | -------------------------------------------------------- | ---------------- | -------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `claude-code`      | `claude`, `claude_code`                                  | Claude Code      | Claude stream-json               | 否（运行期 `live.jsonl`）                  | 复用 `claudeAgent` 图标；维护页内 `state[mid]=index` 关联 `content_block_start`/delta；静默 `system`/`rate_limit_event`/`control_response`。                                                                                         |
| `codex`            | —                                                        | Codex            | Codex JSON-RPC                   | 否                                         | 复用 `codex` 图标；处理 `item/*/delta`、`item/{started,completed}`、`turn/plan/updated`、`thread/tokenUsage/updated`、`turn/completed`、`error`。                                                                                    |
| `muse`             | `muse-code`, `meta-muse-code`                            | Muse             | Muse MSP（共享 Codex 族）        | 否（旧调用有）                             | 复用 `muse` 图标；**实盘降噪**：静默 `session/contextUsage`、`session/tokenUsage`、`turn/modelAttemptStarted` 与 `hookRun`/`reminderChild` 等高频噪音，避免 356/400 行沦为 `notice`。                                                |
| `opencode`         | —                                                        | OpenCode         | 双态：ACP（v2）或 HTTP SSE（v1） | ACP: 否 / HTTP: 是                         | 复用 `opencode` 图标；解包 `payload` 并按 `sessionID` 过滤；含 `session/update` 或 `result.stopReason` 转交 ACP Lens，否则走 HTTP SSE 分支。                                                                                         |
| `cursor`           | `cursor-agent`                                           | Cursor           | ACP                              | 否                                         | 复用 `cursor` 图标；统一 ACP Lens（`agent_message_chunk`、`agent_thought_chunk`、`user_message_chunk`、`tool_call`/`tool_call_update` 去反引号标题、`plan`、`usage_update`、`result.stopReason`）；静默 `_`-前缀厂商通知与控制事件。 |
| `copilot`          | `github-copilot`                                         | Copilot CLI      | ACP                              | 否                                         | Monogram 徽标；ACP Lens。                                                                                                                                                                                                            |
| `codebuddy`        | `codebuddy-code`                                         | CodeBuddy        | ACP                              | 否                                         | Monogram 徽标；ACP Lens（静默 `_codebuddy.ai/*`）。                                                                                                                                                                                  |
| `hermes`           | `hermes-agent`                                           | Hermes           | ACP                              | 否                                         | Monogram 徽标；ACP Lens。                                                                                                                                                                                                            |
| `nanobot`          | `nanobot-ai`                                             | Nanobot          | ACP bridge                       | 否                                         | Monogram 徽标；ACP Lens。                                                                                                                                                                                                            |
| `dsh`              | `deepseek-harness`                                       | DeepSeek Harness | ACP                              | 视 Py zstd 而定                            | Monogram 徽标；ACP Lens。                                                                                                                                                                                                            |
| `grok`             | `grok-build`, `grok_build`                               | Grok Build       | ACP                              | 否（旧调用有）                             | 复用 `grok` 图标；ACP Lens（静默 `_x.ai/*`）。                                                                                                                                                                                       |
| `kimi`             | `kimi-code`, `kimi-cli`                                  | Kimi Code        | ACP                              | 否                                         | Monogram 徽标；ACP Lens。                                                                                                                                                                                                            |
| `jiuwen`           | `jiuwenswarm`, `jiuwen-swarm`, `workswarm`, `openjiuwen` | JiuwenSwarm      | ACP bridge                       | 否                                         | Monogram 徽标；ACP Lens。                                                                                                                                                                                                            |
| **`agy`** _(fork)_ | `antigravity`, `antigravity-cli`                         | Antigravity      | ACP                              | **是**                                     | 复用 `antigravity` 图标；ACP Lens（实盘 3 个调用已验证 `usage_update`/`agent_message_chunk`/`tool_call`/`result.stopReason`）。                                                                                                      |
| **`pi`** _(fork)_  | `pi-agent`, `pi-coding-agent`                            | Pi               | Pi JSONL RPC                     | **是**                                     | 复用 `pi` 图标；`message_update` (`text_delta`/`thinking_delta`)、`message_end`、`tool_execution_start`/`end`、`agent_settled` → `turn`、`response` 错误；静默 17 种生命周期事件。                                                   |
| **`omp`** _(fork)_ | `oh-my-pi`                                               | Oh-My-Pi         | Pi JSONL RPC                     | **是**                                     | 复用 `omp` 图标；同 Pi RPC + `agent_end`（`willContinue !== true && willRetry !== true` → `turn`）；**实盘降噪与防卡死**：静默 `prompt_result`/`session_settled`，支持 556 KB 超大单行向后跳过与 64 MB `capture_truncated` 标记。    |
| _(未知未来值)_     | 任意开放字符串                                           | 原始值首字母大写 | 回退 `notice`                    | 视文件存在性                               | 通用 Bot Monogram 徽标，绝不因未知 Provider 报错。                                                                                                                                                                                   |

Tool kind 规范化（`lens.py:4`）：小写并移除 `_` 后映射：`read|readfile` → `"read"`，`glob|grep|ls|websearch` → `"search"`，`edit|write|applypatch|patch` → `"edit"`，`bash|shell|command` → `"execute"`，`webfetch` → `"fetch"`，`todowrite` → `"think"`，其余 → `"other"`。

---

## 3. 冻结契约签名（Frozen Effect Schema Contracts）

### 3.1 `packages/contracts/src/autoswarm.ts`（新建）

Wave 2 所有 Worker（`contracts` / `backend` / `frontend`）必须严格按以下冻结签名实现与消费：

```ts
import * as Schema from "effect/Schema";
import { IsoDateTime, NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

// Strict filesystem-safe record IDs (validated at RPC boundary and before path.join).
export const AutoswarmCallId = Schema.String.check(Schema.isPattern(/^call_[a-f0-9]{1,64}$/));
export type AutoswarmCallId = typeof AutoswarmCallId.Type;

export const AutoswarmAgentId = Schema.String.check(
  Schema.isPattern(/^(?:call|main)_[a-f0-9]{1,64}$/),
);
export type AutoswarmAgentId = typeof AutoswarmAgentId.Type;

export const AutoswarmApprovalId = Schema.String.check(
  Schema.isPattern(/^approval_[a-f0-9]{1,64}$/),
);
export type AutoswarmApprovalId = typeof AutoswarmApprovalId.Type;

export const AutoswarmMessageId = Schema.String.check(Schema.isPattern(/^msg_[a-f0-9]{1,64}$/));
export type AutoswarmMessageId = typeof AutoswarmMessageId.Type;

export const AutoswarmCallState = Schema.Literals([
  "running",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
export type AutoswarmCallState = typeof AutoswarmCallState.Type;

export const AutoswarmNodeState = Schema.Literals([
  "running",
  "waiting",
  "delegated",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
export type AutoswarmNodeState = typeof AutoswarmNodeState.Type;

export const AutoswarmWarningCode = Schema.Literals([
  "home_rejected_tcc",
  "home_rejected_forbidden",
  "home_unreadable",
  "symlink_skipped",
  "corrupt_json",
  "scan_truncated",
  "oversized_line_skipped",
  "capture_truncated",
]);
export type AutoswarmWarningCode = typeof AutoswarmWarningCode.Type;

export const AutoswarmObserverWarning = Schema.Struct({
  code: AutoswarmWarningCode,
  message: Schema.String,
  target: Schema.optionalKey(Schema.String),
});
export type AutoswarmObserverWarning = typeof AutoswarmObserverWarning.Type;

export const AutoswarmParentBinding = Schema.Struct({
  host: Schema.String,
  sessionId: Schema.String,
  endpoint: Schema.optionalKey(Schema.NullOr(Schema.String)),
  mode: Schema.optionalKey(Schema.String),
  hostInstance: Schema.optionalKey(Schema.String),
  workspace: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
});
export type AutoswarmParentBinding = typeof AutoswarmParentBinding.Type;

export const AutoswarmStateCounts = Schema.Struct({
  running: NonNegativeInt,
  waiting: NonNegativeInt,
  delegated: NonNegativeInt,
  completed: NonNegativeInt,
  failed: NonNegativeInt,
  cancelled: NonNegativeInt,
  interrupted: NonNegativeInt,
  total: NonNegativeInt,
});
export type AutoswarmStateCounts = typeof AutoswarmStateCounts.Type;

export const AutoswarmMessageDeliveryState = Schema.Literals([
  "queued",
  "submitted",
  "delivered",
  "needs_attention",
]);
export type AutoswarmMessageDeliveryState = typeof AutoswarmMessageDeliveryState.Type;

export const AutoswarmMessageKind = Schema.Literals([
  "agent_message",
  "user_message",
  "communication_issue",
]);
export type AutoswarmMessageKind = typeof AutoswarmMessageKind.Type;

export const AutoswarmMessageSummary = Schema.Struct({
  messageId: AutoswarmMessageId,
  agentId: Schema.String,
  kind: AutoswarmMessageKind,
  from: Schema.String,
  to: Schema.String,
  contentPreview: Schema.String,
  /** Full content (capped at 32 KiB) for timeline & worker detail inspection. */
  content: Schema.String,
  contentTruncated: Schema.Boolean,
  interrupt: Schema.Boolean,
  replyTo: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  deliveryMode: Schema.optionalKey(Schema.String),
  deliveryState: AutoswarmMessageDeliveryState,
  deliveryAt: Schema.optionalKey(Schema.String),
  deliveryMechanism: Schema.optionalKey(Schema.String),
  deliveryCallId: Schema.optionalKey(Schema.String),
  errorCode: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
});
export type AutoswarmMessageSummary = typeof AutoswarmMessageSummary.Type;

export const AutoswarmApprovalKind = Schema.Literals(["approval_required", "interaction_required"]);
export type AutoswarmApprovalKind = typeof AutoswarmApprovalKind.Type;

export const AutoswarmApprovalSummary = Schema.Struct({
  requestId: AutoswarmApprovalId,
  callId: AutoswarmCallId,
  agentId: Schema.String,
  kind: AutoswarmApprovalKind,
  provider: Schema.String,
  nativeRequestId: Schema.Union([Schema.String, Schema.Number]),
  nativeTurn: Schema.Number,
  workspace: Schema.String,
  scopes: Schema.Array(Schema.String),
  delegateToParent: Schema.Boolean,
  userRequired: Schema.Boolean,
  pending: Schema.Boolean,
  needsUser: Schema.Boolean,
  createdAt: Schema.String,
  summary: Schema.String,
  responseFormat: Schema.optionalKey(Schema.String),
  responseHelp: Schema.optionalKey(Schema.String),
  /** Bounded JSON snapshot of native_request (stringified <= 4 KiB) for safe display. */
  nativeRequestPreview: Schema.optionalKey(Schema.String),
  decision: Schema.optionalKey(
    Schema.Struct({
      actor: Schema.String,
      decision: Schema.optionalKey(Schema.String),
      scope: Schema.optionalKey(Schema.String),
      message: Schema.optionalKey(Schema.String),
      responsePreview: Schema.optionalKey(Schema.String),
      at: Schema.String,
    }),
  ),
  resolution: Schema.optionalKey(
    Schema.Struct({
      state: Schema.String,
      at: Schema.String,
    }),
  ),
  replyError: Schema.optionalKey(
    Schema.Struct({
      error: Schema.String,
      at: Schema.String,
      action: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type AutoswarmApprovalSummary = typeof AutoswarmApprovalSummary.Type;

export const AutoswarmCallSummary = Schema.Struct({
  callId: AutoswarmCallId,
  agentId: Schema.String,
  controllerId: Schema.NullOr(Schema.String),
  provider: Schema.String,
  canonicalProvider: Schema.String,
  state: AutoswarmCallState,
  model: Schema.NullOr(Schema.String),
  effort: Schema.NullOr(Schema.String),
  workspace: Schema.String,
  createdAt: Schema.String,
  startedAt: Schema.NullOr(Schema.String),
  finishedAt: Schema.NullOr(Schema.String),
  exitCode: Schema.NullOr(Schema.Number),
  finishReason: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  promptPreview: Schema.String,
  resultPreview: Schema.NullOr(Schema.String),
  hasEventsStream: Schema.Boolean,
  hasLiveStream: Schema.Boolean,
  pendingApprovalCount: NonNegativeInt,
  needsUserCount: NonNegativeInt,
  totalApprovalCount: NonNegativeInt,
});
export type AutoswarmCallSummary = typeof AutoswarmCallSummary.Type;

export interface AutoswarmNodeSummary {
  readonly id: string;
  readonly name: string;
  readonly peerName: string | null;
  readonly ownerId: string | null;
  readonly controllerId: string | null;
  readonly external: boolean;
  readonly missingOwner: boolean;
  readonly externalBinding?: AutoswarmParentBinding;
  readonly state: AutoswarmNodeState;
  readonly latestCallId: AutoswarmCallId | null;
  readonly provider: string | null;
  readonly canonicalProvider: string | null;
  readonly model: string | null;
  readonly effort: string | null;
  readonly workspace: string | null;
  readonly updatedAt: string;
  readonly calls: ReadonlyArray<AutoswarmCallSummary>;
  readonly pendingApprovalCount: number;
  readonly needsUserCount: number;
  readonly messageCount: number;
  readonly children: ReadonlyArray<AutoswarmNodeSummary>;
}

export const AutoswarmNodeSummary: Schema.Codec<AutoswarmNodeSummary> = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  peerName: Schema.NullOr(Schema.String),
  ownerId: Schema.NullOr(Schema.String),
  controllerId: Schema.NullOr(Schema.String),
  external: Schema.Boolean,
  missingOwner: Schema.Boolean,
  externalBinding: Schema.optionalKey(AutoswarmParentBinding),
  state: AutoswarmNodeState,
  latestCallId: Schema.NullOr(AutoswarmCallId),
  provider: Schema.NullOr(Schema.String),
  canonicalProvider: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  effort: Schema.NullOr(Schema.String),
  workspace: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
  calls: Schema.Array(AutoswarmCallSummary),
  pendingApprovalCount: NonNegativeInt,
  needsUserCount: NonNegativeInt,
  messageCount: NonNegativeInt,
  children: Schema.Array(Schema.suspend(() => AutoswarmNodeSummary)),
});

export const AutoswarmSessionSummary = Schema.Struct({
  sessionId: Schema.String,
  root: AutoswarmNodeSummary,
  external: Schema.Boolean,
  controllerId: Schema.NullOr(Schema.String),
  counts: AutoswarmStateCounts,
  updatedAt: Schema.String,
  done: Schema.Boolean,
  /** Chronological peer/user/issue messages across all agents belonging to this session. */
  messages: Schema.Array(AutoswarmMessageSummary),
  /** Pending approvals/interactions across all members of this session (for Needs-You surface). */
  pendingApprovals: Schema.Array(AutoswarmApprovalSummary),
});
export type AutoswarmSessionSummary = typeof AutoswarmSessionSummary.Type;

export const AutoswarmCounts = Schema.Struct({
  enabled: Schema.Boolean,
  exists: Schema.Boolean,
  revision: NonNegativeInt,
  needsYou: NonNegativeInt,
  running: NonNegativeInt,
  total: NonNegativeInt,
});
export type AutoswarmCounts = typeof AutoswarmCounts.Type;

export const AutoswarmSessionsSnapshot = Schema.Struct({
  enabled: Schema.Boolean,
  /** Resolved path (omitted or empty when disabled). */
  homePath: Schema.String,
  exists: Schema.Boolean,
  revision: NonNegativeInt,
  scannedAt: IsoDateTime,
  truncated: Schema.Boolean,
  counts: AutoswarmCounts,
  sessions: Schema.Array(AutoswarmSessionSummary),
  assistants: Schema.Array(AutoswarmNodeSummary),
  warnings: Schema.Array(AutoswarmObserverWarning),
});
export type AutoswarmSessionsSnapshot = typeof AutoswarmSessionsSnapshot.Type;

export const AutoswarmToolKind = Schema.Literals([
  "read",
  "search",
  "edit",
  "execute",
  "fetch",
  "think",
  "other",
]);
export type AutoswarmToolKind = typeof AutoswarmToolKind.Type;

export const AutoswarmStreamEventKind = Schema.Literals([
  "message",
  "thought",
  "user",
  "tool",
  "plan",
  "usage",
  "turn",
  "error",
  "notice",
]);
export type AutoswarmStreamEventKind = typeof AutoswarmStreamEventKind.Type;

export const AutoswarmNormalizedEvent = Schema.Struct({
  seq: Schema.String,
  kind: AutoswarmStreamEventKind,
  id: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(Schema.String),
  replace: Schema.optionalKey(Schema.Boolean),
  title: Schema.optionalKey(Schema.String),
  toolKind: Schema.optionalKey(AutoswarmToolKind),
  status: Schema.optionalKey(Schema.String),
  input: Schema.optionalKey(Schema.String),
  output: Schema.optionalKey(Schema.String),
  outputDelta: Schema.optionalKey(Schema.Boolean),
  truncated: Schema.optionalKey(Schema.Boolean),
  limitBytes: Schema.optionalKey(NonNegativeInt),
  usage: Schema.optionalKey(
    Schema.Struct({
      inputTokens: Schema.optionalKey(NonNegativeInt),
      outputTokens: Schema.optionalKey(NonNegativeInt),
      cachedTokens: Schema.optionalKey(NonNegativeInt),
      costUsd: Schema.optionalKey(Schema.Number),
    }),
  ),
  /** Only populated when includeRaw=true, truncated to <= 2048 chars. */
  raw: Schema.optionalKey(Schema.String),
});
export type AutoswarmNormalizedEvent = typeof AutoswarmNormalizedEvent.Type;

export const AutoswarmStreamPage = Schema.Struct({
  available: Schema.Boolean,
  source: Schema.Literals(["events", "live", "none"]),
  events: Schema.Array(AutoswarmNormalizedEvent),
  /** Byte offset to pass as `before` for loading older events; 0 means beginning/replay boundary reached. */
  before: NonNegativeInt,
  /** Byte offset of the end of this page. */
  end: NonNegativeInt,
  /** Total stream file size in bytes when read. */
  size: NonNegativeInt,
  captureTruncated: Schema.Boolean,
  oversizedLinesSkipped: NonNegativeInt,
  replayedBoundaryHit: Schema.Boolean,
});
export type AutoswarmStreamPage = typeof AutoswarmStreamPage.Type;

export const AutoswarmCallDetail = Schema.Struct({
  call: AutoswarmCallSummary,
  prompt: Schema.String,
  promptTruncated: Schema.Boolean,
  command: Schema.Array(Schema.String),
  returnMode: Schema.String,
  previousCall: Schema.NullOr(Schema.String),
  nativeSessionId: Schema.NullOr(Schema.String),
  nativeTransport: Schema.optionalKey(Schema.String),
  parent: Schema.NullOr(AutoswarmParentBinding),
  handle: Schema.NullOr(
    Schema.Struct({
      pid: Schema.Number,
      childPid: Schema.optionalKey(Schema.Number),
      phase: Schema.String,
      startedAt: Schema.String,
      account: Schema.String,
      nativeVersion: Schema.optionalKey(Schema.String),
      endpoint: Schema.optionalKey(Schema.String),
      diagnostic: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
  result: Schema.NullOr(
    Schema.Struct({
      outcome: Schema.Literals(["completed", "failed", "cancelled"]),
      content: Schema.String,
      contentTruncated: Schema.Boolean,
      error: Schema.NullOr(Schema.String),
      errorCode: Schema.optionalKey(Schema.String),
      exitCode: Schema.NullOr(Schema.Number),
      finishReason: Schema.NullOr(Schema.String),
      finishedAt: Schema.String,
    }),
  ),
  delivery: Schema.NullOr(
    Schema.Struct({
      state: Schema.String,
      continued: Schema.Boolean,
      at: Schema.String,
      mechanism: Schema.optionalKey(Schema.String),
      error: Schema.optionalKey(Schema.String),
    }),
  ),
  cancelledAt: Schema.NullOr(Schema.String),
  communicationError: Schema.NullOr(
    Schema.Struct({
      at: Schema.String,
      code: Schema.optionalKey(Schema.String),
      message: Schema.String,
    }),
  ),
  approvals: Schema.Array(AutoswarmApprovalSummary),
  messages: Schema.Array(AutoswarmMessageSummary),
  stream: AutoswarmStreamPage,
  warnings: Schema.Array(AutoswarmObserverWarning),
});
export type AutoswarmCallDetail = typeof AutoswarmCallDetail.Type;

export const AutoswarmListSessionsInput = Schema.Struct({});
export type AutoswarmListSessionsInput = typeof AutoswarmListSessionsInput.Type;

export const AutoswarmSubscribeSessionsInput = Schema.Struct({});
export type AutoswarmSubscribeSessionsInput = typeof AutoswarmSubscribeSessionsInput.Type;

export const AutoswarmSubscribeCountsInput = Schema.Struct({});
export type AutoswarmSubscribeCountsInput = typeof AutoswarmSubscribeCountsInput.Type;

export const AutoswarmGetCallDetailInput = Schema.Struct({
  callId: AutoswarmCallId,
  before: Schema.optionalKey(NonNegativeInt),
  maxLines: Schema.optionalKey(PositiveInt),
  includeRaw: Schema.optionalKey(Schema.Boolean),
});
export type AutoswarmGetCallDetailInput = typeof AutoswarmGetCallDetailInput.Type;

export const AutoswarmObserverErrorReason = Schema.Literals([
  "disabled",
  "home_rejected",
  "call_not_found",
  "invalid_id",
  "read_failed",
]);
export type AutoswarmObserverErrorReason = typeof AutoswarmObserverErrorReason.Type;

export class AutoswarmObserverError extends Schema.TaggedError<AutoswarmObserverError>()(
  "AutoswarmObserverError",
  {
    reason: AutoswarmObserverErrorReason,
    detail: TrimmedNonEmptyString,
    callId: Schema.optionalKey(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}
```

### 3.2 Settings & 双向能力协商契约扩展

- `packages/contracts/src/environment.ts`:
  - `export const AUTOSWARM_OBSERVER_CAPABILITY = "autoswarmObserver";`
  - `ExecutionEnvironmentCapabilities` 新增 `autoswarmObserver: Schema.optionalKey(Schema.Boolean)`。
- `packages/contracts/src/settings.ts`:
  - 新增 `AutoswarmObserverSettings`（`enabled: boolean` 默认 `false`，`homePath: TrimmedString` 默认 `""`）。
  - `ServerSettings` 新增 `autoswarmObserver: AutoswarmObserverSettings.pipe(Schema.withDecodingDefault(Effect.succeed({ enabled: false, homePath: "" })))`。
  - `ServerSettingsPatch` 新增 `autoswarmObserver: Schema.optionalKey(Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean), homePath: Schema.optionalKey(TrimmedString) }))`。
- `packages/client-runtime/src/connection/compatibility.ts`:
  - `appendOrchestrationProtocol` 在 `clientCapabilities` 列表追加 `AUTOSWARM_OBSERVER_CAPABILITY`（同步更新 `compatibility.test.ts` 与 `resolver.test.ts`）。
- `apps/server/src/environment/ServerEnvironment.ts`:
  - `capabilities` 新增 `autoswarmObserver: true`。
- `apps/server/src/serverSettings.ts`:
  - `SettingsClient` 新增 `readonly autoswarmObserver?: boolean`。
  - `redactServerSettingsForClient` 在 `!client.autoswarmObserver` 时将 `autoswarmObserver` 重置为 `{ enabled: false, homePath: "" }`，防止将宿主机自定义路径暴露给旧客户端，同时保持 `ServerSettings` 编码有效且不破坏旧客户端回传的其他设置字段。
  - `decodeSettingsFile` 损坏配置回退对象显式包含 `autoswarmObserver: { enabled: false, homePath: "" }`，保证损坏恢复时 opt-in 能力严格关闭。

---

## 4. RPC 方法与授权表（含 Phase 2 演进接缝）

### 4.1 Phase 1（本次实现 · 严格只读）

| `WS_METHODS` Key             | Wire Method Tag                 | 模式   | Auth Scope (`RpcAuthorization.ts`) | 客户端 Atom (`client-runtime/state/server.ts`)                                                                                                                               |
| ---------------------------- | ------------------------------- | ------ | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `autoswarmListSessions`      | `"autoswarm.listSessions"`      | Unary  | `AuthOrchestrationReadScope`       | —（按需单次查询）                                                                                                                                                            |
| `autoswarmSubscribeSessions` | `"autoswarm.subscribeSessions"` | Stream | `AuthOrchestrationReadScope`       | `serverEnvironment.autoswarmSessions({ environmentId, input: {} })`                                                                                                          |
| `autoswarmSubscribeCounts`   | `"autoswarm.subscribeCounts"`   | Stream | `AuthOrchestrationReadScope`       | `serverEnvironment.autoswarmCounts({ environmentId, input: {} })`                                                                                                            |
| `autoswarmGetCallDetail`     | `"autoswarm.getCallDetail"`     | Unary  | `AuthOrchestrationReadScope`       | `serverEnvironment.autoswarmCallDetail({ environmentId, input })`（`before === undefined` 时由活跃调用的 `revision` 触发 `refreshTrigger`，终态调用设置 `isFinal` 停止刷新） |

- `ws.ts` 中 4 个 handler 均严格保持单行薄转发（遵守 `docs/internals/02_effect-services.md`），仅调用 `autoswarmObserver.*` 并透传/映射 `AutoswarmObserverError`。
- Phase 1 不向 `CLIENT_GUARDED_RPC_SCOPES` 添加任何只读方法（与 `workflowsSubscribe` / `workflowsCounts` / `workflowsGet` 保持一致，服务端 `RpcAuthorization.ts` 始终权威校验 `AuthOrchestrationReadScope`）。

### 4.2 Phase 2 扩展接缝（本阶段不实现写调用）

Phase 2 将引入受控 CLI 写能力，按以下接缝无破坏演进：

- **独立能力位**：`ExecutionEnvironmentCapabilities.autoswarmControl?: boolean`（服务端探测 `autoswarm` CLI 可用性后广播），与 Phase 1 `autoswarmObserver` 解耦。
- **独立执行层**：在 `apps/server/src/fork/autoswarm/AutoswarmCliController.ts` 通过 `ProcessLauncher` 执行显式参数数组（无 shell）：
  - `autoswarm.approveRequest` → `autoswarm approve <requestId> --allow|--deny [--scope ...] [--message ...]`
  - `autoswarm.answerInteraction` → `autoswarm answer <requestId> --json ...`
  - `autoswarm.cancelCall` → `autoswarm cancel <callId>`
  - `autoswarm.sendMessage` → `autoswarm send <agentId> ...`
- **强权限门禁**：全部写入 RPC 均要求 `AuthOrchestrationOperateScope`，并在 `packages/contracts/src/clientRpcPermissions.ts` 的 `CLIENT_GUARDED_RPC_SCOPES` 登记，前端用 `permissionAtom` 门控按钮；永不直接从 Node 改写 `<AUTOSWARM_HOME>` JSON/锁文件。
- **Phase 1 UI 铺垫**：审批/问答卡片在 Phase 1 明确标注只读，并提供「复制 CLI 命令」按钮（如 `autoswarm approve <request_id> --allow`），让用户零阻塞完成操作并自然过渡到 Phase 2 的一键操作按钮。

---

## 5. macOS TCC 安全路径守卫与纯 TS 服务端服务设计（`apps/server/src/fork/autoswarm/`）

服务端模块严格遵循 `docs/internals/02_effect-services.md`（命名空间导入 `effect/*`、`Effect.fn("AutoswarmObserver.*")`、`Schema.TaggedError`、`Effect.catchTags`）：

### 5.1 `paths.ts` — 路径解析、macOS TCC 防护与软链围栏

1. **路径解析**：`resolveAutoswarmHome({ configuredHomePath, env, home, platform })` 按 `configuredHomePath > env.AUTOSWARM_HOME > platform default` 解析，展开 `~` 并校验无 `\0` 且为绝对路径。
2. **硬性禁区拒绝（全平台）**：
   - 规范化比对 `path.join(home, ".t3", "userdata")` 及服务端自身 `ServerConfig.stateDir`（含任意子路径），命中即 fail-closed 返回 `home_rejected_forbidden`。
3. **macOS 全祖先最外层 `readLink` TCC 守卫（`LESSONS.md #10`）**：
   - 保护目录列表（剥离可选 `/System/Volumes/Data` 前缀，不区分大小写）：`~/Desktop`、`~/Documents`、`~/Downloads`、`~/Movies`、`~/Music`、`~/Pictures`、`~/Library/Mail`、`~/Library/Messages`、`~/Library/Safari`、`~/Library/Calendars`、`~/Library/Contacts`、`~/Library/Reminders`、`~/Library/Photos`、`~/Library/CloudStorage`、`~/Library/Mobile Documents`、`/Volumes`。
   - **自根向外到内（outermost-first）** 逐段检查 `isProtectedPath(segment)`，再调用 `fileSystem.readLink(segment)`；祖先层数超过 128 层直接 fail-closed；仅放行 `/var -> private/var` 与 `/tmp -> private/tmp`，若命中非白名单软链，解析目标后同样先过 `isProtectedPath` 才允许放行（绝不先 `stat`/`realpath` 穿透到 TCC 目录）；祖先检查缓存严格限定在**单次扫描作用域**内（绝不跨扫描持久缓存负结果）。
4. **目录内硬隔离**：
   - 拼接任意 `callId` / `agentId` / `approvalId` / `messageId` 前先通过 `AutoswarmCallId` 等严格正则校验；
   - 扫描 `calls/`、`agents/`、`approvals/`、`messages/` 及读取每个 JSON/JSONL 文件前均用 `lstat` 核验 `!isSymbolicLink()`（发现软链跳过并记录 `symlink_skipped` warning）；
   - 通过 `realpath` 校验目标路径严格位于 `canonicalHome + path.sep` 内；
   - 单次 JSON 读取上限 **2 MiB**（超限跳过并记录 warning），Windows 上对 `EBUSY`/`EACCES` 做 `3 × 10ms` 瞬时重试。

### 5.2 `liveness.ts` — 零 Sidecar 跨平台存活探针

仅在 `result.json` 缺失时触发，永不创建 `runner.lock`：

- **Linux**：
  1. 若 `runner.lock` 为普通文件（`lstat` 非软链），读取 `/proc/locks` 匹配 `FLOCK` 且 `<major>:<minor>:<ino>` 与 `stat` 匹配 → 存活（跨 PID namespace、零子进程）；
  2. 回退读取 `/proc/<pid>/stat`，截取 `lastIndexOf(")") + 2` 后字段：`fields[0] === "Z"` 判死，否则比对 `fields[19] === handle.identity`。
- **Windows**：
  1. 对已存在的 `runner.lock` 以只读模式打开并尝试读取 byte 0（`fs.open(..., "r")` + 1 字节读）：若抛 `EBUSY`/`EACCES`（`ERROR_LOCK_VIOLATION`）则证明 runner 仍持有 `msvcrt` 强制锁 → 存活；
  2. 无 `runner.lock` 时回退 `process.kill(pid, 0)`。
- **macOS (`darwin`)**：
  1. 快速预检 `process.kill(pid, 0)`：`ESRCH` 立即判死（<0.1ms）；
  2. 调用 `execFile("ps", ["-p", String(pid), "-o", "lstart=", "-o", "stat="], { timeout: 500 })`（无 shell）：末段 `stat` 以 `Z` 开头判死；先精确比对 `lstart === handle.identity`；
  3. **macOS `LC_TIME` 本地化回退**：若精确比对失败，再以 `env: { ...baseEnv, LC_ALL: "C" }` 执行 `ps -p <pid> -o lstart= -o stat= -o command=`，确认 `stat` 非 `Z`、`|Date.parse(lstartC) - Date.parse(handle.started_at)| <= 5000` 且命令包含 `autoswarm` 或 `python`。
- **竞态闭合**：若探针返回 `!alive`，**强制二次复读 `result.json` 一次**；若已落盘则采用 `result.outcome`，否则才标为 `"interrupted"`。

### 5.3 `model.ts`、`lens.ts`、`streams.ts`

- `model.ts`：完整实现 `@payload-auditor` 验证的 6 步投影算法（`desk_controller` / `assistantIds` 拆分、`nativeAgents` 别名归一防重复根会话、`taskTitle` 提取与 60 字符截断、`visited` 环检测、`needsUser` 判定、`done` 排除 `"interrupted"`、3 标签计数与 `updatedAt DESC` 排序、每会话汇总 `messages[]` 与 `pendingApprovals[]`）。
- `lens.ts`：纯函数规范化 16 种 Provider，含 Claude `state[mid]` 块索引、Codex、Muse（静默高频遥测与 hook/reminder 噪声）、OpenCode（ACP / HTTP 双分支）、ACP 族（含 `agy`、`grok`、`cursor` 等，静默 `_`-前缀厂商通知）、Pi / OMP（Pi JSONL RPC + `agent_end` + 静默 `prompt_result`/`session_settled`）及未知 Provider 回退 `notice`。
- `streams.ts`：
  - 基于 **UTF-8 `Buffer` 字节偏移** 向后分页（`PAGE_BYTES = 524_288`，`PAGE_LINES = 400`）；
  - 当 `start > 0` 且分块内无 `0x0a`（如实盘 `omp` 556 KB `agent_end` 单行）时，按块向前搜寻前一个 `0x0a`（上限 **4 MiB**），将该超大单行折叠为单条 `notice`（`oversized_line_skipped`）并推进 `before = prevNewlineOffset`，彻底消除分页死循环；
  - 截断尾部半行（`lastIndexOf(0x0a) + 1`），防写入期半行 JSON/UTF-8 崩溃；
  - 识别 `autoswarm: "prompt"` 重置页内前置回放并将 `before` 置 `0`；识别 `autoswarm: "capture_truncated"` 透传 `captureTruncated: true`；
  - 默认剥离 `raw` 字段（`includeRaw: true` 时单条截断 ≤ 2048 字符），确保单页 RPC 载荷始终受控。

### 5.4 `AutoswarmObserverService.ts` — 订阅、防抖监听与活跃心跳

- 通过 `ServerSettingsService` 订阅 `autoswarmObserver` 配置变化（`enabled` / `homePath`）。
- 仅在 **至少有 1 个活跃订阅者**（`subscribeSessions` 或 `subscribeCounts`）且 **`enabled === true`** 时启动监听纤程：
  - 使用现有 `watchDirectoryPath` / `NodeFS.watch` 监听 `<AUTOSWARM_HOME>`（及其 `calls/`、`agents/`）变更，经 **150ms 防抖** 触发一次单飞（single-flight）重扫；
  - 当且仅当当前快照存在至少 1 个无 `result.json` 的活跃调用时，附带 **3s 周期存活检查** 捕捉静默崩溃为 `interrupted` 的进程；全部调用均终态或无目录时，自动停止定时心跳，空闲 CPU 为 0；
  - 快照内容按稳定结构对比（忽略 `scannedAt`），仅在实质变化时递增 `revision` 并推送给订阅者。

---

## 6. 四象限防御矩阵（4-Quadrant Defense Matrix）

| 象限                                                    | 威胁 / 故障场景                                                                                                                                                                                                                                    | 实盘/协议依据                                                                                                                   | 强制设计与测试断言                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Q1. 缺省 / 未配置 / 旧服混合舰队**                    | 1. 设置默认关闭；2. `AUTOSWARM_HOME` 不存在或缺少 `calls/`/`agents/`；3. 新前端连接未广播 `capabilities.autoswarmObserver` 的旧服；4. 旧客户端连接新服                                                                                             | 实盘新机无 `autoswarm` 目录；多机环境可混跑旧版 Server / Mobile（`LESSONS.md #9, #14`）                                         | 1. 设置关闭时零 FS I/O，`listSessions` 返回 `{ enabled: false, exists: false, sessions: [], ... }`，`getCallDetail` 返回 `AutoswarmObserverError(reason: "disabled")`；2. 目录不存在返回 `exists: false` 且永不建目录；3. 前端按 `capabilities.autoswarmObserver === true` 门控 Labs 设置、侧栏、命令面板与 `/swarm`；4. 服务端 `redactServerSettingsForClient` 对无能力位客户端将 `autoswarmObserver` 脱敏为默认值。 |
| **Q2. 损坏载荷 / 形态漂移 / 异步失败态保真**            | 1. 损坏/非对象 JSON；2. 缺 `agent.json`/`attachments`/`delivery.json`；3. `native_request_id: string\|number`、双形态 `received.json`/`decision.json`/`communication-error.json`、负 `exit_code: -15`；4. 未知未来 Provider；5. 刷新失败不闪烁清空 | 实盘：11 条整型 `native_request_id`、14 缺 `attachments`、1 缺消息 `delivery.json`、7 条 `exit_code: -15`、44 条 `parent: null` | 1. 安全 JSON 读取器遇坏文件返回 `null` + `corrupt_json` warning，永不中断整次扫描；2. 所有双形态与开放 Provider 均有单测覆盖；3. 前端对 `AsyncResult` 瞬态失败保留上一次成功快照并显示非阻断提示条，且固定查询键（`[environmentId, callId, before]`）避免重查震荡。                                                                                                                                                   |
| **Q3. 并发竞态 / 存活探针 / macOS Locale / 多环境隔离** | 1. Runner 写完 `result.json` 并释放锁的瞬间被扫描；2. 正在写入的 `live.jsonl` 尾部半行；3. macOS `ps lstart` 中英文 `LC_TIME` 混用；4. 多环境同时开启观测                                                                                          | 实盘 macOS `handle.identity` 同时存在 `六 11月/28 ...` 与 `Mon Nov 23 ...`；`live.jsonl` 退出瞬间可能残存                       | 1. `!runnerAlive` 后必做一次 `result.json` 二次复读再判 `interrupted`；2. 流切片强制截到 `lastIndexOf(0x0a) + 1`；3. macOS `ps` 先精确比对再 `LC_ALL=C` + `started_at` ±5s + 命令名回退，并拒绝 `Z` 僵尸进程；4. 状态按 `environmentId` 彻底隔离，绝不混并两台机器的 `callId`/会话树。                                                                                                                                |
| **Q4. 规模边界 / 安全越界 / macOS TCC / 缓存失效**      | 1. 67 MB `events.jsonl` 触及 `capture_truncated`；2. 556 KB 单行 `agent_end` > 512 KiB 页宽；3. 自定义 `homePath` 或软链指向 TCC 目录（`~/Documents` 等）或 `~/.t3/userdata`；4. 环形 `owner_id` 图；5. `homePath` 切换后旧缓存残留                | 实盘：`call_025aa45c`/`call_64b1037f` = 67.1 MB、`call_746cac67` = 20.5 MB 含 556 KB 单行；`LESSONS.md #10`                     | 1. 严格 ID 正则 + `lstat` 拒斥内部软链 + 全祖先最外层 `readLink`（每扫隔离缓存，超 128 层 fail-closed）+ 禁区拦截（TCC 与 `~/.t3/userdata`）；2. `listSessions` 绝不读 `events.jsonl`，`getCallDetail` 4 MiB 超大单行跳过 + 默认剥离 `raw`；3. 树构建带 `visited` 环检测；4. `homePath`/`enabled` 变更即时失效旧缓存、重建 watcher 并递增 `revision`。                                                                |

---

## 7. Web UI 设计与前端规范守卫（`apps/web/src/fork/autoswarm/`）

### 7.1 页面布局与交互流（`/swarm`）

- **路由与 URL 状态**（`apps/web/src/routes/_chat.swarm.tsx`）：
  - Search params：`{ env?: string, session?: string, call?: string, tab?: "needs-you" | "running" | "all", view?: "stream" | "messages" | "approvals" }`（所有参数长度裁剪并白名单校验，参考 `_chat.workflows.tsx`）。
- **页面骨架**（`AutoSwarmPage.tsx`）：
  - `<SidebarInset>` + `<WorkspacePageHeader>`（面包屑 `AutoSwarm`、只读 `<Badge variant="secondary">Read-only</Badge>`、多环境 `<Select>`、刷新按钮、`Settings → Labs` 入口）。
  - 4 种明确空态：未连接任何环境 / 目标环境旧服不支持 / 目标环境未开启（直达 `/settings/labs#autoswarm-observer`） / `AUTOSWARM_HOME` 尚未生成（显示解析路径并注明只读零写入）。
  - **左栏（会话列表）**：Workflows 风格 3 标签（`Needs you` / `Running` / `All` + 计数徽标）+ 搜索框 + 可折叠 `Assistants` 分组（仅当 `assistants.length > 0`）+ 会话卡片（Provider 图标组、主状态点、成员统计、相对时间）。
  - **中/右栏（选中会话）**：
    - 顶栏会话元信息 + 切换视图（`Hierarchy & Worker` / `Messages (<n>)` / `Approvals (<n>)`）；
    - **会话树**（`AutoSwarmSessionTree.tsx`）：层级缩进展示 Root Controller/External 与子 Worker 节点、16 Provider 徽标、状态徽章、耗时、待确认审批红/琥珀提示、Peer 消息数；
    - **Peer-to-Peer 消息时间线**（`AutoSwarmMessageTimeline.tsx`）：按时间序展示 `from → to`、`agent_message`/`user_message`/`communication_issue`、投递状态徽标（`queued`/`submitted`/`delivered`/`needs_attention`）与 `reply_to` 关联；
    - **Worker 详情检查器**（`AutoSwarmWorkerInspector.tsx` + `AutoSwarmStreamView.tsx`）：复用 `<ChatMarkdown>`（与 `NativeSubagentInspectorPane.tsx` 保持一致的排版、代码高亮与链接安全策略），展示 Provider/Model/Effort/PID/ExitCode/Workspace、可折叠 Prompt、审批与问答只读列表（附 `Copy CLI command` 按钮）、折叠后的归一化回合流（支持「Load older events」向后分页、显示 `capture_truncated` / `oversized_line` / `stream.available === false` 说明），以及终态 Result Markdown + Copy 按钮。
- **可选线程到 Swarm 跳转（零核心编排修改）**：
  - `extractAutoSwarmCallIdsFromProjection(projection)` 在纯逻辑模块 `autoswarmTurns.logic.ts` 扫描线程当前投影中工具条目与回复文本引用的 `call_<hex>`（去重上限 10 个）；
  - `HudAutoSwarmLinksCard.tsx` 挂载于 Fork 自有的 `apps/web/src/fork/hud/ThreadHudSections.tsx`，仅当环境启用了 AutoSwarm Observer 且检测到 `call_<hex>` 引用时显示紧凑卡片，点击直达 `/swarm?env=<envId>&call=<callId>`。

### 7.2 必守 Web Lint 与 React Compiler 红线

- 严禁使用 `useMemo`、`useCallback`、`"use memo"`（`t3code/no-manual-memo`）；严禁无 Hook 的 `use*` 函数（`t3code/no-hookless-use-function`）；组件/Hook 内避免 `try...finally` 或 `try` 内 `throw`，确保 `reactCompilerCoverage.test.ts` 零跳过。
- 严禁原生 `title` 属性提示（`t3code/no-native-title-tooltip`），统一使用 `<SharedTooltipTrigger>` 或 `<Tooltip>`。
- 严禁原生 Tailwind 调色板类（`shadcn/no-raw-colors`），仅使用语义 token（`bg-info/12`, `bg-warning/15`, `bg-error/15`, `bg-success/15`, `text-*-foreground`）；严禁通过 `className` 覆盖 `components/ui` 视觉样式（`shadcn/no-restyle`）。
- 严禁在已有 `<Popover>`（如窄屏 `ThreadDetailsCard`）内嵌套第二个 `<Popover>`（`LESSONS.md #7`）。
- 所有文案直接从 `gt-react` 导入 `<T>`、`gt()`、`msg()`（绝不经本地 barrel 重导出），浏览器测试统一使用 `await using screen = await render(...)`。

---

## 8. 公开导出边界（Public Export Boundary · `knip:check:exports`）

为确保 `vp run check:changed` 中的 `knip:check:exports` 零失败，严格区分对外导出与模块内部私有 helper：

- **`packages/contracts/src/autoswarm.ts`**（经 `packages/contracts/src/index.ts` 重导出）：仅导出第 3.1 节列出的被 Server / Client Runtime / Web 实际消费的 Schema 与类型；纯内部正则、临时中间 Schema 不得 `export`。
- **`packages/client-runtime/src/state/server.ts`**：在 `createServerEnvironmentAtoms` 返回对象中新增 `autoswarmSessions`、`autoswarmCounts`、`autoswarmCallDetail` 三个属性，不新增未消费的独立包导出。
- **`apps/server/src/fork/autoswarm/*`**：
  - `AutoswarmObserverService.ts`：按 `02_effect-services.md` 导出 `AutoswarmObserverService`（Tag）与 `layer`（供 `server.ts` 和 `ws.ts` 消费）；`make` 仅在单测或内部需要时保留非多余导出（或使用静态 `layerTest` 供测试，避免无生产消费方的多余 export！）。
  - `paths.ts` / `liveness.ts` / `model.ts` / `lens.ts` / `streams.ts`：仅导出被 `AutoswarmObserverService.ts` 直接调用的函数与类型；仅用于同文件或仅用于 `*.test.ts` 的 helper 严禁 `export`。
- **`apps/web/src/fork/autoswarm/*`**：仅导出被跨文件组件（`_chat.swarm.tsx`、`SidebarChrome.tsx`、`CommandPalette.tsx`、`LabsSettingsPanel.tsx`、`ThreadHudSections.tsx` 及 `fork/autoswarm/` 内部模块）实际导入的组件与函数；纯文件内常量与子组件保持非导出。

---

## 9. Wave 2 并行分工 DAG 与排他文件归属围栏（File Ownership Fences）

Wave 2 在当前隔离 worktree `/Users/liamx/github/fork/t3code-lmx-autoswarm-observer`（分支 `feat/autoswarm-observer`）内按两阶段 DAG 执行：

```mermaid
flowchart LR
    W2A["Wave 2A · contracts\n(packages/contracts + packages/client-runtime)"]
    W2B1["Wave 2B · backend\n(apps/server/**)"]
    W2B2["Wave 2B · frontend\n(apps/web/**)"]
    W2C["Wave 2C · verifier\n(Fresh Read-Only Audit + Gates + QA)"]

    W2A --> W2B1
    W2A --> W2B2
    W2B1 --> W2C
    W2B2 --> W2C
```

> **并行安全保证**：`contracts` 完成后，`backend` 与 `frontend` 可**同时并行开发**，二者文件写集 100% 互斥零重叠；`verifier` 严禁修改任何业务代码，保持独立只读审计（Author ≠ Reviewer）。

| Worker          | 阶段                          | 排他可写路径（File Ownership Fence）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 严禁触碰                                                                                              | 完成门禁                                                                                                                                                                                                                                                                                                                                                                      |
| --------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`contracts`** | Wave 2A                       | • `packages/contracts/src/autoswarm.ts`（新建）<br>• `packages/contracts/src/autoswarm.test.ts`（新建）<br>• `packages/contracts/src/index.ts`<br>• `packages/contracts/src/environment.ts`<br>• `packages/contracts/src/settings.ts`<br>• `packages/contracts/src/rpc.ts`<br>• `packages/client-runtime/src/connection/compatibility.ts`<br>• `packages/client-runtime/src/connection/compatibility.test.ts`<br>• `packages/client-runtime/src/connection/resolver.test.ts`<br>• `packages/client-runtime/src/rpc/client.ts`<br>• `packages/client-runtime/src/state/server.ts`<br>• `openspec/changes/autoswarm-observer/tasks.md`（仅勾选 Group 1）                | `apps/server/**`、`apps/web/**`、`apps/desktop/**`、`apps/mobile/**`、`packages/shared/**`            | `vp run --filter @t3tools/contracts --filter @t3tools/client-runtime typecheck` + `vp test run packages/contracts/src/autoswarm.test.ts packages/client-runtime/src/connection/compatibility.test.ts packages/client-runtime/src/connection/resolver.test.ts` + `vp lint` / `vp fmt --check`                                                                                  |
| **`backend`**   | Wave 2B（与 `frontend` 并行） | • `apps/server/src/fork/autoswarm/**`（新建服务、模块与全部单测）<br>• `apps/server/src/environment/ServerEnvironment.ts`<br>• `apps/server/src/serverSettings.ts`<br>• `apps/server/src/serverSettings.test.ts`<br>• `apps/server/src/auth/RpcAuthorization.ts`<br>• `apps/server/src/server.ts`<br>• `apps/server/src/ws.ts`<br>• `openspec/changes/autoswarm-observer/tasks.md`（仅勾选 Group 2，与 `frontend` 错开或交由 Coordinator 汇总）                                                                                                                                                                                                                       | `packages/**`、`apps/web/**`、`apps/server/src/orchestration-v2/**`、活体 `~/.t3/userdata`            | `vp run --filter @t3tools/server typecheck` + `vp test run apps/server/src/fork/autoswarm/ apps/server/src/serverSettings.test.ts` + `vp lint` / `vp fmt --check`                                                                                                                                                                                                             |
| **`frontend`**  | Wave 2B（与 `backend` 并行）  | • `apps/web/src/fork/autoswarm/**`（新建 UI、纯逻辑、单测与浏览器测试）<br>• `apps/web/src/routes/_chat.swarm.tsx`（新建）<br>• `apps/web/src/routeTree.gen.ts`（路由生成）<br>• `apps/web/src/fork/hud/ThreadHudSections.tsx`<br>• `apps/web/src/components/sidebar/mainAppLocation.ts`<br>• `apps/web/src/components/sidebar/SidebarChrome.tsx`<br>• `apps/web/src/components/CommandPalette.tsx`<br>• `apps/web/src/components/settings/LabsSettingsPanel.tsx`<br>• `apps/web/src/components/settings/settingsSearch.ts`<br>• `apps/web/src/components/settings/useAvailableSettingsSearchItems.ts`<br>• `apps/web/src/i18n/translations/*.json`（唯一 i18n 写者） | `packages/**`、`apps/server/**`、`apps/desktop/**`、`apps/mobile/**`、`apps/web/src/components/ui/**` | `vp run --filter @t3tools/web typecheck` + `vp test run apps/web/src/fork/autoswarm/ apps/web/src/reactCompilerCoverage.test.ts` + `vp run i18n:check` + `vp lint` / `vp fmt --check`                                                                                                                                                                                         |
| **`verifier`**  | Wave 2C（独立只读）           | **无写权限（严格只读）**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 严禁编辑任何代码或提交/推送/归档                                                                      | 1. 核对 `openspec-verify-change autoswarm-observer` 与 Payload Truth Table / 4-Quadrant Matrix / File Fences；<br>2. 校验全量门禁：`vp run check:changed origin/lmx-lab`、`vp test run packages/shared/src/forkIdentity.guard.test.ts`、`vp run i18n:check`；<br>3. 输出 `CRITICAL`/`WARNING`/`SUGGESTION` 审查结论与 `Broken by hand` 证伪清单（真机视觉 QA 由主代理执行）。 |

> 注：为避免并行期 `backend` 与 `frontend` 同时编辑 `tasks.md` 造成覆盖，Wave 2B 期间两个并行 Worker 仅向协调者汇报已完成的任务编号，由协调者在汇总阶段统一勾选 `tasks.md` 复选框。
