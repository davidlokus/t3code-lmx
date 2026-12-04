# Design: OMP 时间线与富内容展示精致化 (Wave 2A)

## 架构总览

遵循 Fork 隔离边界原则，所有新增的 OMP 富内容解析器与展示组件集中放置在 `apps/web/src/fork/timeline/`，原生子代理详情增强放置在既有的 `apps/web/src/fork/subagent/NativeSubagentInspectorPane.tsx`；对上游 `apps/web/src/components/chat/*` 文件只做最小、声明式、带 `// fork:` 注释的挂钩调用，方便后续与上游同步。

```
OrchestrationV2TurnItem / WorkLogEntry / OrchestrationV2Subagent
        │
        ▼ (防御性解析，零运行时异常)
apps/web/src/fork/timeline/ompPayloads.ts
  ├─ extractOmpReadMeta / extractOmpEvalMeta / extractOmpWaitMeta
  ├─ extractOmpDiagnosticsMeta / extractOmpSkillMeta
  ├─ extractOmpWebReadUrl / extractOmpSkillName
  ├─ extractReasoningHeadline / parseTodoPhasePrefix / parsePlanStructure
  ├─ splitSubagentTitleRole / formatSubagentUsageMetrics / aggregateSubagentUsage
  └─ formatSlowToolDuration / computeCompactionReductionPct
        │
        ▼ (组合式渲染，仅使用语义 Token 与既有 UI 原语)
apps/web/src/fork/timeline/
  ├─ TodoTimelineCard.tsx         (时间线内联 TODO 卡片 + V2ItemInspector 列表视图)
  ├─ ReasoningTimelineView.tsx    (折叠标题抽取 + 展开中性左轨视图)
  ├─ PlanBlueprintHeader.tsx      (状态胶囊 + 章节/条目统计 + 关联 TODO 进度 + 折叠 TOC)
  ├─ SubagentMetricsStrip.tsx     (Subagent 卡片/分组/详情通用用量指标条)
  ├─ OmpSkillClusterRow.tsx       (连续 skill:// 胶囊聚合行 + 展开检视)
  ├─ OmpToolCards.tsx             (eval Notebook 单元 / wait 后台任务 / lsp_diagnostics 面板)
  └─ QuestionAnswerCard.tsx       (ask Q&A 决策卡片)
```

## 设计准则与视觉令牌约束

1. **克制的高级感（Linear / Vercel 风格）**：
   - 使用中性边框与浅表面层级（`rounded-xl border border-border/65 bg-card/45` 或 `bg-muted/25`），禁止高饱和彩色整框或整条全高彩色左边框。
   - 仅使用 `apps/web/src/index.css` 语义令牌（`foreground`, `muted-foreground`, `secondary-label`, `icon-muted`, `card`, `muted`, `border`, `accent`, `primary`, `info`, `info-foreground`, `success`, `success-foreground`, `warning`, `warning-foreground`, `destructive`, `destructive-foreground`, `error`）以及 `<Badge>` 内置变体（`default | destructive | error | info | outline | secondary | success | warning | label`）。
   - 数值指标统一 `tabular-nums`，代码与路径统一 `font-mono text-(length:--font-size-code,var(--text-2xs))`。
   - 禁止持续重绘动画（无无限循环 `animate-pulse` / `animate-spin`）。
   - 图标统一从 `lucide-react` 引入，**严禁使用 `SparklesIcon`**（lint 规则 `t3code/no-sparkles-icon`），技能使用 `BookOpenIcon`。
2. **React Compiler 与代码卫生**：
   - 不手动写 `useMemo` / `useCallback`（`t3code/no-manual-memo`）。
   - 不使用原生 `title=` 属性（`t3code/no-native-title-tooltip`）。
   - 不修改 `apps/web/src/components/ui/*`（`shadcn/no-restyle`），不在 `<Badge>`/`<Button>` 上传入与变体冲突的颜色覆写类名。
   - 不嵌套 Base UI `<Popover>`。
   - 不残留未使用导出（确保 `vp run knip:check` 为 0）。

## 分模块详细设计

### 1. TODO 精致化 (`TodoTimelineCard.tsx`)

- **数据结构**：消费 `OrchestrationV2TurnItem` 中 `type === "todo_list"` 的 `steps` 与 `explanation`（无需任何契约变更）。
- **最新 vs 历史收敛**：
  - 在 `MessagesTimeline.logic.ts` 构造时间线行时，定位最后一个 `todo_list` 项的 ID（或在 `TimelineRowCtx` / `MessagesTimelineRow` 传递 `isLatestTodo?: boolean`）。
  - **最新 `todo_list` 快照**：默认展开为内联 `TodoTimelineCard`（`rounded-xl border border-border/65 bg-card/45 px-3 py-2.5`），顶部显示列表图标、标题与 `done/total` 进度胶囊（全完成时 `variant="success"`，其余 `variant="secondary"`）、`2px` 细进度条（`h-0.5 rounded-full bg-border/60` + `bg-info` 或 `bg-success` 填充）与收起按钮。
  - **历史 `todo_list` 快照**：默认折叠为单行紧凑条（显示图标、进度 `done/total`、当前步骤摘要、时间戳与展开箭头），点击展开后渲染同款 `TodoStepList`。
  - **阶段分组眉标**：`parseTodoPhasePrefix(step.text)` 识别 `[PhaseName] ...` 或 `Phase N: ...` 形式前缀，按连续相同阶段展示紧凑眉标（`text-3xs font-medium uppercase tracking-wide text-muted-foreground`），无前缀步骤直接平铺不造假分组。
  - **清除 `<pre>`**：`V2ItemInspector.tsx` 中 `item.type === "todo_list"` 分支改为渲染 `<TodoStepList steps={item.steps} explanation={item.explanation} />`，彻底移除原始 `StructuredValue` 字符列表。

### 2. Thinking / Reasoning 分层 (`ReasoningTimelineView.tsx`)

- **标题抽取 (`extractReasoningHeadline`)**：
  - 匹配开头的 Markdown 独立加粗标题（例如 `**Checking GitHub URL**\n...` 或 `**Analyzing schema**: ...`），长度限制 2–120 字符；不含标题时返回 `headline: null`，回退至现有 `thoughtPreviewMarkdown`。
- **折叠态**：
  - 在 `TimelineWorkEntryRow.tsx` 中，折叠态推理行前置克制的微胶囊（`Thought` / `Thinking`，`text-3xs text-muted-foreground rounded-sm bg-muted/60 px-1.5 py-0.5`），随后显示抽取的加粗标题（`font-medium text-foreground/75`）或截断预览，一眼与工具行及最终回复区分。
- **展开态**：
  - `ReasoningTraceContent`（及 `V2ItemInspector.tsx` 中 `item.type === "reasoning"`）改为渲染带中性 2px 左轨（`border-l-2 border-border/70 pl-3`）的次级文本容器，Markdown 继承 `text-xs leading-relaxed text-muted-foreground`，与 `AssistantTimelineRow` 的标准正文字号和 `text-foreground` 形成清晰视觉层级。

### 3. Plan 蓝图卡片升级 (`PlanBlueprintHeader.tsx` + `ProposedPlanCard.tsx`)

- **状态与关联 TODO 注入**：
  - `ProposedPlanTimelineRow` 向 `ProposedPlanCard` 传递 `status={row.proposedPlan.status}`，并从当前线程投影的活跃 `todo_list`（via `environmentThreadDetails` selector 或既有 `useAtomValue`）读取 `{ done, total }` 作为 `linkedTodoProgress`（可选，无活跃 TODO 时不展示）。
- **蓝图头部 (`PlanBlueprintHeader`)**：
  - 保留既有 `Plan` 胶囊、标题与操作菜单（Copy / Download / Save to workspace），补充语义状态胶囊：
    - `draft` -> `Badge variant="secondary"` (`Draft`)
    - `active` -> `Badge variant="info"` (`Active`)
    - `completed` -> `Badge variant="success"` (`Completed`)
    - `superseded` -> `Badge variant="outline"` (`Superseded`)
  - 副标题元信息条展示解析自 `parsePlanStructure(planMarkdown)` 的统计信息：章节数（`N sections`）、清单条目数（`N items`），以及可选的关联任务进度胶囊（`done/total tasks`）。
  - **折叠式目录（TOC）**：当解析出 `>= 3` 个 H2/H3 标题时，显示轻量的 `Outline` 切换按钮，展开后展示层级缩进的章节概览列表；点击条目可自动展开被折叠的长 Plan 卡片，不破坏 `data-thread-find-text` / `data-thread-find-fold` 搜索定位契约。

### 4. Subagent 卡片、分组头与详情面板升级 (`SubagentMetricsStrip.tsx` + `V2LifecycleRow.tsx` + `TimelineV2EventRow.tsx` + `NativeSubagentInspectorPane.tsx`)

- **标题与角色拆分 (`splitSubagentTitleRole`)**：
  - 识别 OMP 常见模式如 `Explore: Audit auth middleware`、`[researcher] Inspect API`、`reviewer — Check diff`，将角色前缀拆为轻量 `<Badge size="sm" variant="outline">{role}</Badge>`，主体标题更清晰；不匹配时保持原标题不变。
- **指标格式化 (`formatSubagentUsageMetrics` / `aggregateSubagentUsage`)**：
  - 从 `OrchestrationV2Subagent.usage` 读取：
    - `toolUses` -> `N tools`
    - `totalTokens`（或 `inputTokens + outputTokens`）-> 紧凑格式（如 `48.2k` / `1.2M`）
    - `costUsd` -> `$0.04`（`< 0.01` 时显示 `<$0.01`）
    - `contextPct`（`Math.round((contextTokens / contextWindow) * 100)`，区间 `0–100%`）-> `>= 90%` 用 `text-destructive`，`>= 75%` 用 `text-warning`，其余 `text-muted-foreground`
- **单卡升级 (`SubagentTimelineLink`)**：
  - 将扁平 `rounded-md px-2 py-1.5` 升级为克制卡片 `rounded-xl border border-border/65 bg-card/45 px-2.5 py-2 transition-colors`，悬浮态 `hover:border-border hover:bg-card/80`。
  - 第一行：Title + Role 胶囊（可选）+ Model 胶囊（`Badge size="sm" variant="secondary"`）+ 远端环境标签。
  - 第二行：当前 progress / result 摘要（保留 `MiddleTruncate` 路径截断逻辑）。
  - 第三行（当 `agent?.usage` 有任意非空指标时）：`<SubagentMetricsStrip usage={agent.usage} compact />`。
- **分组头 (`V2SubagentGroup`)**：
  - 聚合组内所有 live subagents 的 `usage`（工具总数、总 token、总费用），在分组副标题后以 `·` 分隔补充紧凑统计。
- **详情面板 (`NativeSubagentInspectorPane.tsx`)**：
  - 在 Header 的状态/模型/耗时行下方，当 `agent.usage` 存在有效指标时展示结构化 `<SubagentMetricsStrip usage={agent.usage} />`（工具调用次数、Token 总量、上下文占比、预估费用）。

### 5. OMP 专属工具精致展示 (`OmpSkillClusterRow.tsx`, `OmpToolCards.tsx`, `QuestionAnswerCard.tsx`)

- **连续 `skill://` 胶囊聚合 (`OmpSkillClusterRow.tsx`)**：
  - 在 `WorkGroupSection`（展开工具组或单列连续段）及 `ExpandedWorkGroupEntries` 中：将连续 `>= 2` 条成功/进行中的 `skill://` 读取条目合并为单个聚合项渲染（保留非连续条目或失败条目单独显示，不隐藏任何失败！）。
  - 显示 `BookOpenIcon` + `Loaded N skills` + 横向换行的可点击技能胶囊（如 `openviking-memory`、`firecrawl`）；点击某个技能胶囊可展开对应的 `V2ItemInspector` 检视该技能详情，再次点击收起。
  - 单条 `skill://` 读取在 `TimelineWorkEntryRow` 中展示技能名紧凑胶囊。
- **可点击 `https://` 链接与安全域名标签**：
  - 当读取条目的路径经 `parseOmpUri` 识别为 `kind === "web"` 且通过 `resolveExternalWebLinkHref` 校验为安全 `http:`/`https:` URL 时，在行内将目标渲染为可点击外部链接（复用 `useOpenLink` + `resolveLinkTarget`，`onClick` 阻止冒泡避免仅触发展开），附带本地安全域名胶囊（不向第三方请求 favicon，避免隐私泄露）。
- **Intent-first 行标签**：
  - 在 `MessagesTimeline.logic.ts` 的 `workEntryDisplayLabel` 中，对 `dynamic_tool` 与 `command_execution` 检查 `extractToolIntent(input)`（即 OMP `args.i` / `eval` 的 `args.title`）；存在语义意图时作为主标签展示，展开后的 `V2ItemInspector` 仍完整展示原始命令（`ShellCommandBlock`）和参数。
- **`eval` Notebook Cell 卡片 (`OmpEvalNotebookCard`)**：
  - 在 `V2ItemInspector.tsx` 中，对 `dynamic_tool` 满足 `toolName === "eval"` 或含 `structuredContent.ompEval` 时渲染 Notebook 风格卡片：顶部栏显示语言胶囊（如 `python`/`typescript`/`bash`）、可选标题、执行状态/耗时；代码区使用 `getSyntaxHighlighterPromise` + `RenderErrorBoundary` + `Suspense` 做安全语法高亮（降级纯文本）；下方分隔区显示输出文本与图片附件；多 cell 时逐 cell 渲染。
- **`wait` 后台任务状态芯片 (`OmpWaitJobsCard`)**：
  - 在 `V2ItemInspector.tsx` 中，对 `toolName === "wait"` 或含 `structuredContent.ompWait` 时渲染任务芯片/列表：每个 job 显示语义状态点（`completed` 绿 / `running` 蓝 / `failed` 红 / `cancelled` 灰）、label、类型胶囊、tabular `durationMs` 及错误信息；`interrupted: true` 时展示提示条。
- **`lsp_diagnostics` 诊断胶囊与面板 (`OmpDiagnosticsCard`)**：
  - 行尾（`TimelineWorkEntryRow`）：当为 `lsp_diagnostics` 工具时显示紧凑语义胶囊（例如 `3 diagnostics`，有错误/告警时用 `warning` 或 `error` 变体）。
  - 展开态（`V2ItemInspector`）：展示 LSP server 胶囊、摘要与按严重级别着色的诊断消息列表。
- **`ask` Q&A 决策卡片 (`QuestionAnswerCard`)**：
  - 替换 `TimelineWorkEntryRow.tsx` 中原有的 `QuestionAnswerHistory` 纯文本堆叠为 `rounded-lg border border-border/65 bg-card/45 p-2.5` 结构化卡片：问题标题明确、已选答案放入醒目但不刺眼的 `rounded-md bg-muted/55 px-2 py-1 text-foreground font-medium` 区域，保留图片/文件附件预览。
- **失败退出码 `exit N` 胶囊与慢操作（`>= 5s`）耗时标签**：
  - 在 `TimelineWorkEntryRow.tsx` 行尾 `trailing` 区域：
    - `command_execution` 且 `exitCode !== undefined && exitCode !== 0` 时渲染 `<Badge size="sm" variant="error">exit {exitCode}</Badge>`。
    - 终态（`completed` / `failed`）工具条目具备 `startedAt` 与 `completedAt` 且耗时 `>= 5_000ms` 时，渲染安静的 `text-3xs text-muted-foreground tabular-nums` 耗时标签（如 `12.4s`）。
- **压缩与切模型分割线精修**：
  - `ContextCompactionTimelineRow`：采用 `rounded-full border border-border/60 bg-card/50 px-2.5 py-0.5` 细胶囊容器，当 `tokenCounts.before > tokenCounts.after > 0` 时附加缩减比例（如 `-64%`，`text-success-foreground`）。
  - `ModelSwitchRow`：为 `TimelineSystemDivider` 补充 `ArrowRightLeftIcon`，提升视觉识别度。

## 四象限防御矩阵

| 维度            | 约束 / 防御点                                                                                                                        | 实现手段与验证                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| **边界输入**    | 空/恶意 `structuredContent`、超长 `eval` 代码、非 `http(s)` URL、空 `todo_list` steps、缺失 `usage` 字段、`contextWindow === 0` 除零 | `ompPayloads.ts` 全量 `unknown` 防御性收窄，URL 必过 `resolveExternalWebLinkHref`，`contextWindow <= 0` 跳过百分比，全覆盖单元测试 |
| **多端与兼容**  | 非 OMP provider（Claude/Codex/Cursor/Pi）时间线无回归；ThreadFind 搜索折叠与 Citation 引用不失效；LegendList 虚拟列表高度稳定        | 仅识别明确 OMP 字段与语义动作，普通工具零改动；保留 `data-thread-find-text`/`data-thread-find-fold`；展开态切换调用 `syncLayout()` |
| **性能与内存**  | 禁止 GPU 持续重绘动画；避免每行订阅高变动全局 store；React Compiler 无多余重渲染                                                     | 无无限 CSS 动画；`ProposedPlanTimelineRow` 仅用细粒度原子选择器读最新 TODO 进度；无手动 `useMemo`/`useCallback`                    |
| **i18n 与合规** | 全量新增文案接入 `gt`/`<T>`/`msg` 并完成 10 语言翻译；严禁原始 Tailwind 颜色、`SparklesIcon`、`title=`、未使用导出                   | `vp run i18n:check`、`vp run lint`、`vp run knip:check`、`vp run check:changed` 全部清零                                           |

## 文件所有权围栏 (File Ownership Fence)

- **新建目录与文件（全部归属本 Wave）**：
  - `apps/web/src/fork/timeline/ompPayloads.ts`
  - `apps/web/src/fork/timeline/ompPayloads.test.ts`
  - `apps/web/src/fork/timeline/TodoTimelineCard.tsx`
  - `apps/web/src/fork/timeline/TodoTimelineCard.browser.test.tsx`
  - `apps/web/src/fork/timeline/ReasoningTimelineView.tsx`
  - `apps/web/src/fork/timeline/PlanBlueprintHeader.tsx`
  - `apps/web/src/fork/timeline/SubagentMetricsStrip.tsx`
  - `apps/web/src/fork/timeline/OmpSkillClusterRow.tsx`
  - `apps/web/src/fork/timeline/OmpToolCards.tsx`
  - `apps/web/src/fork/timeline/OmpToolCards.browser.test.tsx`
  - `apps/web/src/fork/timeline/QuestionAnswerCard.tsx`
- **允许修改的既有文件（最小 `// fork:` 挂钩 + 测试 + Web i18n）**：
  - `apps/web/src/fork/subagent/NativeSubagentInspectorPane.tsx` & `.browser.test.tsx`
  - `apps/web/src/components/chat/V2ItemInspector.tsx`
  - `apps/web/src/components/chat/TimelineWorkEntryRow.tsx`
  - `apps/web/src/components/chat/TimelineWorkGroupRows.tsx`
  - `apps/web/src/components/chat/V2LifecycleRow.tsx` & `V2LifecycleRow.browser.test.tsx`
  - `apps/web/src/components/chat/TimelineV2EventRow.tsx`
  - `apps/web/src/components/chat/ProposedPlanCard.tsx` & `ProposedPlanCard.browser.test.tsx`
  - `apps/web/src/components/chat/TimelineAssistantRows.tsx`
  - `apps/web/src/components/chat/MessagesTimeline.tsx`
  - `apps/web/src/components/chat/MessagesTimeline.logic.ts` & `MessagesTimeline.logic.test.ts`
  - `apps/web/src/components/chat/timelineRowContext.ts` (仅在必要时增加可选字段)
  - `apps/web/src/i18n/translations/*.json` (全量 10 语言)
- **严禁修改**：`packages/*`、`apps/server/*`、`apps/mobile/*`、`apps/desktop/*`、`apps/web/src/components/ui/*`。
