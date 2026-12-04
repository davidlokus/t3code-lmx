# Epic: omp-rich-presentation（OMP 内容展示全链路精致化）

- **状态**：Archived（Wave 1A / 1B / 2A / 2B / 3 全部验收合流至 `feat/omp-live-controls-ui`，3 份能力 Spec 已同步至 `openspec/specs/`，5 份变更已归档至 `openspec/changes/archive/2026-12-04-*`）
- **总览目标**：把 T3 Lab (Extend) 中 `omp`（oh-my-pi v19.4.3+）会话的时间线与右侧面板展示，从“平铺灰字日志”全面升级为具备 4 档清晰视觉层级（退后工具层 / 轻轨思考层 / 结构化 TODO & Subagent 卡片层 / Plan 蓝图卡层）、完整语义映射与原生交互能力的精致工作台体验。
- **非目标**：不重构无关上游 T3 Code 基础设施，不破坏非 OMP Provider（Claude/Codex/Cursor/Pi/Agy）的现有展示与回放测试，不强行伪造 OMP RPC 不支持的 `PlanMode` 开关（继续保持 `showInteractionModeToggle: false`），不触碰正式版 `~/.t3/userdata`，不引入持续重绘的 GPU 动画。
- **关键架构不变量**：
  - **零契约破坏（Wave 1 & 2A）**：Wave 1A/1B 与 Wave 2A 100% 复用既有 `OrchestrationV2TurnItem` / `OrchestrationV2PlanArtifact` / `OrchestrationV2Subagent` 契约字段；Wave 2B 新增的 OMP 19.4.3 实时交互控制（`get_subagent_messages`、`steer_subagent`、`cancel_subagent`、`set_todos`、`goal`）必须走可选契约扩展 + 双向能力协商，旧服/旧客户端静默降级。
  - **边界收口与低冲突二开**：OMP 专属工具投影、URI 解析与前端卡片全部收口到 `packages/provider-omp/src/server/toolProjection.ts`、`packages/shared/src/ompUri.ts`、`apps/web/src/fork/{timeline,subagent}/`；上游文件仅保留最小通用 `// fork:` 钩子。
  - **真实载荷驱动（`FORK.md #4` / `LESSONS.md #5a`）**：所有投影解析与夹具严格对齐本机 100 条真实 `~/.omp/agent/sessions/*/*.jsonl` 采样与 `omp 19.4.3` 源码真值，严禁凭猜造 Fixture。
  - **克制统一的工具风审美**：严格使用 `apps/web/src/index.css` 声明的语义 token（零 raw Tailwind 色板，过 `shadcn/no-raw-colors`），中性细线轨道 + 细腻排版层级，不堆砌花哨彩色边框，兼顾浅/深色主题与 `LegendList` 虚拟列表性能。
  - **写审异构（`Author ≠ Reviewer`）**：每个 Wave 的实现任务由 Herdr (`hc`) 驱动 `mcode`（`minimax/MiniMax-M4 · effort=xhigh`）在独立 worktree 执行，由 Coordinator 独立验测、跨模型只读审查并执行 `Broken by hand` 证伪。

## 1. 冻结契约与共享接口（Wave 1 锁定，Wave 2 只消费不破坏）

- **Wave 1A（`packages/provider-omp` + 最小通用 `packages/provider-pi` 钩子）**：
  - `packages/provider-omp/src/server/toolProjection.ts`：纯投影模块，将 OMP 原生工具载荷映射为标准 V2 投影帧：
    - `edit`（hashline/patch `{ input, i }`、`details.path`/`diff`/`perFileResults`）→ `file_change`（含解析的 `additions`/`deletions`/`changes` 及 `diagnostics` 保留）
    - `grep` / `glob` / `find` → `file_search`（含结构化 `results`）
    - `web_search`（`args.query`、`details.response.sources`）→ `web_search`（含结构化 `results`）
    - `write` / `edit` 写入 `local://PLAN.md`（或 `local://*_PLAN.md` / `local://*-plan.md`）成功 → `t3.proposed_plan_update` → `plan.updated(kind: "proposed_plan")` + `turn_item.updated(type: "proposed_plan")`
    - `bash` / `write` / `read` / `eval` / `wait` / `learn` / `manage_skill` → 保留 `args.i`（Intent）、`async`/`name`/`wallTimeMs`、`diagnostics`、`isDirectory`/`finalUrl`、`cells`/`language`、`jobs[]` 等结构化信息
    - 成功的非 `view` `todo`/`todo_write`、成功产生活跃子代理的 `task`、成功经由交互弹窗完成的 `ask`：通过通用抑制标记避免再生成冗余裸 `dynamic_tool` 行（失败态永不抑制！）
  - `packages/provider-pi/src/server/adapter.ts`（最小通用 `// fork:` 钩子）：处理 `t3.tool_item_projection`（透传标准化 `file_change` / `file_search` / `web_search` / `command_execution` / `dynamic_tool`）与 `t3.proposed_plan_update`，零 OMP 专属业务逻辑。
- **Wave 1B（`packages/shared/src/ompUri.ts` + `packages/client-runtime/src/work-log/presentation.ts` + `apps/web/src/filePathDisplay.ts`）**：
  - `@t3tools/shared/ompUri` 对外稳定导出：`hasUriScheme`、`parseOmpUri`、`classifyOmpSpecialTool`、`extractToolIntent`、`OmpUriKind`、`ParsedOmpUri`、`OmpSpecialToolKind`
  - `formatWorkspaceRelativePath` 放行任意 `^[a-z][a-z0-9+.-]*://` URI，彻底消除 `liamx/skill://` 与 `liamx/https://` 误拼接
  - `ToolGroupAction` 新增语义动作并穷尽同步 Web (`TimelineWorkEntryRow.logic.ts`)、Mobile (`thread-work-log.tsx`) 与全量 10 语言翻译目录：`skill-load`、`web-fetch`、`dir-read`、`code-eval`、`bg-wait`、`memory`

## 2. Wave DAG 与 PR 拆解

| Wave | PR / 分支                        | OpenSpec 档位       | 文件归属围栏（Exclusive Ownership）                                                                                                                                                                                                                                                                                                                                                                                                                                    | 依赖         | 状态 / PR / SHA     |
| ---- | -------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ------------------- |
| 1A   | `feat/omp-rich-projection`       | L2 Full Spec        | `openspec/epics/omp-rich-presentation.md`、`openspec/changes/omp-rich-projection/**`、`packages/provider-omp/src/server/{toolProjection,protocol,orchestration,adapter}*.ts`、`packages/provider-pi/src/server/adapter{,.test}.ts`（最小通用 `// fork:` 钩子）                                                                                                                                                                                                         | 无           | Done (`3142137b8a`) |
| 1B   | `feat/omp-uri-tool-semantics`    | L1+ (`t3lab-light`) | `openspec/changes/omp-uri-tool-semantics/**`、`packages/shared/{package.json,src/{ompUri,toolActivity,toolActivityCopy}*.ts}`、`packages/client-runtime/src/work-log/{presentation,itemDetail}*.ts`、`apps/web/src/{filePathDisplay,components/chat/TimelineWorkEntryRow.logic,components/chat/TimelineToolActivityIcon}*.{ts,tsx}`、`apps/mobile/src/features/threads/thread-work-log.tsx`、`apps/{web,mobile}/src/i18n/translations/*.json`（Wave 1 唯一 i18n 写者） | 无           | Done (`454a91652a`) |
| 2A   | `feat/omp-timeline-ui-craft`     | L2 Full Spec        | `openspec/changes/omp-timeline-ui-craft/**`、`apps/web/src/fork/timeline/**`、`apps/web/src/fork/subagent/**`、`apps/web/src/components/chat/{TimelineWorkEntryRow,TimelineWorkGroupRows,V2ItemInspector,V2LifecycleRow,TimelineV2EventRow,ProposedPlanCard,TimelineAssistantRows,MessagesTimeline,MessagesTimeline.logic}*.{ts,tsx}`、`apps/web/src/i18n/translations/*.json`（Wave 2 唯一 i18n 写者）                                                                | Wave 1A + 1B | Done (`9bfaa11fa0`) |
| 2B   | `feat/omp-live-controls-backend` | L2 Full Spec        | `openspec/changes/omp-live-controls-backend/**`、`packages/contracts/src/**`、`packages/provider-omp/src/server/{liveControls,adapter}*.ts`、`packages/provider-omp/src/server.ts`、`apps/server/src/**`、`packages/client-runtime/src/state/server*.ts`（0 Web / i18n 改动）                                                                                                                                                                                          | Wave 1A      | Done (`62d2ba6b7b`) |
| 3    | `feat/omp-live-controls-ui`      | L1+ (`t3lab-light`) | `openspec/changes/omp-live-controls-ui/**`、`apps/web/src/fork/{subagent,timeline}/**`、`apps/web/src/components/{ChatView,chat/ChatComposer,chat/TimelineWorkEntryRow}.tsx`、`apps/web/src/i18n/translations/*.json`、`FORK-LEDGER.md`、Dogfood DMG                                                                                                                                                                                                                   | Wave 2A + 2B | Done (integrated)   |

## 3. 并行低冲突合流约定

- **i18n 单写者**：Wave 1 仅 `1B` 编辑 `translations/*.json`；Wave 2 仅 `2A` 编辑 `translations/*.json`；Wave 3 由 `3` 独占。
- **Epic Charter 单写者**：Wave 1 仅 `1A` 创建与提交 `openspec/epics/omp-rich-presentation.md`。
- **共享台账推迟**：`FORK-LEDGER.md` 与 `LESSONS.md` 推迟至 Wave 收尾更新。
- **Dogfood 门禁**：Wave 2A 完成主视觉后执行一次本地试装验收；Wave 3 全量收口再执行最终 `bash fork/scripts/install-local-mac.sh <ver>` 真机冒烟。
