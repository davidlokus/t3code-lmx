# Design: 会话 Agent + 模型选择器的多来源导航

动机与范围见 `proposal.md`，可观测行为契约见 `specs/fork-chat-model-picker/spec.md`。本文只写「怎么做」以及为什么这样做。

> 第 2 轮修订（回应独立评审 R1–R6）：D4（计数与 legacy 口径、收藏组内排前）、D3/D5（全局范围与来源筛选互斥）、D2 与 §3（陈旧筛选持久失效机制）、D7（通用身份消歧，`ModelListRow` 纳入围栏）、D3/D9（相关性排序措辞与「Agent / source」文案），以及 `tasks.md` 的验证节奏与审查归属。

## 1. Context

基线：`feat/chat-model-picker-navigation` @ `14ed2427eb`（= `origin/lmx-lab`）。以下为本次规划在该基线上逐行核对的现状：

- `apps/web/src/components/chat/ModelPickerContent.tsx`
  - `flatModels`：对 `modelOptionsByInstance` 一次遍历，经 `shouldIncludeModelPickerOption` 过滤，按 `modelPickerModelKey(instanceId, slug)`（实例 ID 长度前缀编码 + 完整 slug）去重。条目已携带 `subProvider`，但**不携带 `isCustom`**（`ModelEsque` 无该字段，而调用方实际传入的 `AppModelOption` 有）。
  - 来源分组只在 `entry.snapshot.subProviders` 存在时启用（`subProvidersByInstance` → `groupModelsBySubProvider`），因此 OMP / Pi / OpenCode（适配器源码确认都不上报 `subProviders`）始终平铺。上游分组分支直接用 `filteredModels` 填组，**组内包含 legacy 行且不使用「显示更多」**；`legacySection` 只在平铺分支生效。
  - `isSearching` 时：`showSidebar = !isSearching && …` 隐藏左侧导航；`filteredModels` 直接对**全部实例**（仅按锁定 Provider 过滤）调用 `rankModelPickerSearch`；分组与 legacy 区一律不显示（legacy 行直接出现在搜索结果中）。
  - 列表为 `LegendList` 虚拟化；`filteredItemKeys` 同时喂给 `Combobox.filteredItems` 与 `LegendList.data`；跳转快捷键取自 `visibleModels`；分组头复用 `modelPickerSubProviderSectionKey` 作为可导航项，Enter/点击只切换展开。
  - 展开状态 `expandedSubProviderKeys` 初值 = 当前模型 `subProvider` 对应组；上一/下一 Provider 快捷键会 `setSearchQuery("")`；`tallestTabUnits` 对 `driverKind === "omp"` 的行按两行高度计。
- `ModelListRow.tsx`（PR #43 fork 钩子，`:45-46`、`:88-111`）：`sourceLabel = resolveModelSourceLabel(model, driverKind)`；只有 `driverKind === "omp"` 时以第二行（`whitespace-normal break-all`）显示完整 slug，其他驱动在名称后行内显示 `subProvider`。因此 Pi / OpenCode 同一来源内同名不同 slug 的两行在视觉上无法区分。行组件为 `memo`。名称截断时用原生 `title`（上游既有，不扩展）。
- `packages/client-runtime/src/modelSearch.ts`：精确名称匹配得分 `-1000`（`:13-14`、`:70-74`），非精确收藏加权 `24`（`:96`），最终按「相关性得分 → 收藏并列优先 → 原顺序」排序（`:123-125`）。即非收藏精确匹配可以排在模糊收藏之前。
- `ModelPickerSidebar.tsx`：只有图标 + tooltip + 实例徽标，无可读文字名称。
- `ProviderModelPicker.tsx`：docked 模式参数列由 `DockedPickerContext` 只拿到 `modelLabel`（已选模型短名）；`ComposerModelEffort.tsx` 的 `ComposerEffortColumn` 标题只渲染这个字符串。已有 `data-model-picker-option-menu` 的 `Menu` 先例，`lockBackgroundScroll` 已放行该属性。
- `resolveModelSourceLabel` 与 `groupModelsBySubProvider` 同时被 mobile 消费，本次不改。
- `apps/web/src/fork/settings/providerSettingsUx.logic.ts`：`resolveModelSourceGroup`、`groupModelsBySource`、`resolveExpandedSourceGroups` 等；`modelSourceLabel` 位于 `ProviderModelSourceGroupHeader.tsx`。`ProviderModelsSection.tsx` 不直接 import 将要迁移的符号。
- 隐藏模型在调用方 `getAppModelOptionsForInstance`（`apps/web/src/modelSelection.ts`）中已过滤；刷新后丢失的已选运行时模型由 `appendUnavailableDynamicModelSelection` 以 `isUnavailable` 行保留。
- 渲染期调整自身状态的仓库先例：`apps/web/src/components/chat/ChatComposer.tsx:2769-2771`（`if (composerMenusClosed && isComposerModelPickerOpen) setIsComposerModelPickerOpen(false)`）。
- 上游测试 `apps/web/src/components/ChatView.handoffCompaction.browser.test.tsx:104-106` 依赖「在 Claude 标签页输入即跨 Agent 搜到 GPT-5.4」的旧默认。

## 2. Provider Payload Truth Table

全部为只读、非生成式目录命令；未发起任何会话/推理请求，未读取凭据文件，未触碰 `~/.t3/userdata`。原始输出只存放在会话 scratchpad，下表只记录脱敏后的身份/形状字段；用户自定义网关名以 `private-gw-*` 代替。**「实测」**与**「源码确认」**分列，二者不混用。

| Provider                            | 命令 / 来源                                                                                                                                         | 实测（runtime observation）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 源码确认的 T3 映射（source inference，非实测）                                                                                                                                                                                                                                                                                      | 空 / 失败 / 未登录行为                                                                               | 轮询 / 节奏                                                                        |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| **OMP `19.4.1`**（Fork 自有）       | `omp models --json --no-extensions`（与 `packages/provider-omp/src/server/status.ts` `readOmpModels` 使用的同一目录命令；先读 `omp models --help`） | 顶层 `{ models: [...] }`，502 条，全部 `kind: "chat"`；每条均有 `provider`、`id`、`name`、`selector`、`thinking`、`reasoning`、`input`、`contextWindow`、`maxTokens`、`cost`、`pricingStatus`、`compat`（未输出取值）。15 个 provider（`anthropic` 21、`commandcode` 107、`cursor` 96、`deepseek` 4、`devin` 58、`kimi-code` 6、`magpie` 106、`moonshot` 19、`muse-code` 7、`openai-codex` 8、`opencode-go` 32、`xai-oauth` 12、`zai` 21、`private-gw-a` 2、`private-gw-b` 3）。`provider`/`id` 空白 0 条；`selector === provider + "/" + id` 502/502；187 个 `id` 含 `/`（`commandcode` 深度 2 ×81、`magpie` 深度 2 ×74 / 深度 3 ×32）。`name` 仅 355 个不同值；67 个名称被 ≥ 2 个 provider 共用（最多 5 个）；**同一 provider 内同名不同 `id` 5 组**；13 条 `name === id`。`thinking`：字符串数组 428 条（取值 `minimal/low/medium/high/xhigh/max`）或 `null` 74 条；`reasoning` 布尔 | `parseOmpModels`：`slug = provider + "/" + id`、`subProvider = provider`、`name ?? slug`、`isCustom: false`，跳过 `kind === "image"` 与空白 provider/id，按 slug 去重；前置别名 `default`（`name: "omp default"`，无 `subProvider`）；`providerModelsFromSettings` 追加设置中的自定义模型；**不设置** `ServerProvider.subProviders` | 目录命令非 0 退出 → `parseOmpModels` 不执行，只剩 `default` + 自定义（源码）；本次 exit 0、stderr 空 | 打开选择器时一次 `modelCatalogOnly` 刷新（`ProviderModelPicker` 既有）；本次不新增 |
| **Pi `1.7.0`**（上游既有 Provider） | `pi --no-extensions --list-models`（`pi --help` 文档化的只读列表；T3 实际经 RPC `get_available_models` 发现，本次**未**启动 RPC 会话）              | 文本表头 `provider / model / context / max-out / thinking / images`；114 行、7 个 provider（`kimi-coding` 6、`magpie` 74、`meta` 7、`openai-codex` 10、`xai` 4、`zai` 8、`zai-coding-cn` 5）；74 个 model id 含 `/`（全部为 `magpie`）；4 个 model id 被 ≥ 2 个 provider 共用；`thinking` 列 yes 109 / no 5。**未观测**：显示名 `name`、RPC 载荷形状、加载扩展后的目录差异                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `parseDiscoveredModels`（上游 `origin/main` 同形）：`slug = provider + "/" + id`、`subProvider = provider`、`name ?? slug`、`isCustom: false`；任一条 provider/id 空白则整次发现失败（`Invalid model identity`）；前置别名 `default`（`"Pi default"`）；不设置 `subProviders`                                                       | 发现失败时沿用既有 `modelsRetained` / 警告语义（源码），本次不改                                     | 同上                                                                               |
| **fx**（上游）                      | 未实测（本机无 `fx` 可执行文件）                                                                                                                    | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `fxSubProviders`：每个 backend 一条 `{ name }`，未登录时附 `unavailableReason`；未登录 backend 的模型被省略；模型 `subProvider = backend.name`；前置 `isDefault` 默认模型                                                                                                                                                           | 未登录 backend → 零模型的不可用组                                                                    | —                                                                                  |
| **OpenCode**（上游）                | 未实测（按协调者指示不追加第三个 Provider）                                                                                                         | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `subProvider` = Provider 显示名（v1）或 `providerName ?? providerID`（v2），与 `"OpenCode"` 相同时省略；`slug = providerID + "/" + modelID`；有 legacy 标记                                                                                                                                                                         | —                                                                                                    | —                                                                                  |

设计结论（全部来自上表）：真实 500+ 目录不带 `subProviders`；只能从 `subProvider`/slug 前缀推断来源；同名跨来源与同来源内同名都真实存在（OMP 实测），而 Pi/OpenCode 的显示名未实测——**未观测到不等于不会冲突**，因此身份消歧必须对所有驱动通用；嵌套路径（深度 3）不能截断；`thinking` 是逐模型能力描述，参数列必须继续只读已选模型的能力。

**合成测试数据约定**：Pi/OpenCode 同来源同名用例、600 条规模用例使用明确标注 `synthetic` 的夹具，严格按已核实的 T3 归一化契约构造（`ServerProviderModel`：`slug = <provider>/<id>`、`subProvider`、`name`、`isCustom`、可选 `isLegacy`），不冒充外部实测载荷；测试文件内以注释注明来源为「按契约合成」。

## 3. 4-Quadrant Defense Matrix

| 象限                           | 设计与测试断言                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. 旧服缺可选字段**          | 只消费既有可选字段 `ServerProviderModel.subProvider` 与 `ServerProvider.subProviders`，不加新协议字段，因此不需要能力协商。`subProvider` 缺失/空白 → slug 前缀兜底；`subProviders` 缺失 → 纯推断且不显示任何可用/不可用徽标（缺元数据不当作状态证据）。测试：`modelPickerNavigation.logic.test.ts` 覆盖无 `subProviders` 的 600 条合成目录、空白 `subProvider`、嵌套路径、显式不可用来源。                                                                                                                                                                                                                                                                                                                                                               |
| **2. 刷新/探测失败与陈旧状态** | 目录刷新可能移除来源或已选模型。**来源筛选持久失效**：渲染时若 `sourceFilter` 不在当前浏览实例的来源集合中，立即在同一渲染中 `setSourceFilter(null)`（React「渲染期依据新输入调整自身状态」模式，仓库先例 `ChatComposer.tsx:2769-2771`；不用 effect，避免先提交一帧陈旧视图）。从目录数据到 `sourceFilter` 只有「→ `null`」这一条单向转移，非空值只能由用户事件写入，因此来源重新出现不会复活筛选，也不存在往返震荡。**已选模型**：依赖既有 `appendUnavailableDynamicModelSelection` 的不可用行，并按 slug 前缀归回原来源组；任何刷新路径都不调用选择回调。展开集合中残留的已消失分组键无害（只影响展开，不收窄结果）。测试：浏览器用例 `rerender` 依次「移除来源 → 重新加入」，断言两次之后均无激活筛选、`onInstanceModelChange` 未被调用、参数列不变。 |
| **3. 多实例隔离防双计**        | 行身份 = `modelPickerModelKey(instanceId, slug)`；分组头键 = `modelPickerSubProviderSectionKey(instanceId, sourceKey)`（实例限定）；来源筛选只属于当前浏览实例，切换实例或切到 All Agents 时清除；来源计数只统计当前浏览实例，从不跨实例累加；收藏沿用 `providerModelKey(instanceId, slug)`；跨实例同名行显示实例名（D7）；多环境由调用方按环境传入条目（`deriveProviderEntriesByEnvironment` 既有）。测试：同名模型跨来源、跨两个 OMP 实例分别提交正确实例 + slug；两个实例的同名来源计数互不影响。                                                                                                                                                                                                                                                     |
| **4. 缓存/存储版本**           | 无新持久化：全部视图状态为组件内状态，选择器关闭即复位；收藏、隐藏模型、排序复用既有设置；无 localStorage 键、无缓存文件，故无版本号。i18n 目录为内容哈希，迁移 `modelSourceLabel` 后哈希不变，由 `vp run i18n:check` 验证无新增/丢失键。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

## 4. Provider 决策矩阵

| Provider                                                                    | 本次行为                                                                                                           |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| OMP、Pi、OpenCode（≥ 2 个 provider 类来源时）                               | 推断分组 + 来源筛选；OMP 行保持完整 slug 第二行；所有驱动同名行按 D7 显示完整身份                                  |
| fx（显式 `subProviders`）                                                   | 显式分组，保留顺序与 `unavailableReason`（含零模型不可用组），与上游一致；额外推断组只在出现未列出的前缀来源时追加 |
| Codex、Claude、Cursor、Grok、Kiro、Muse、Antigravity、ACP Registry 等单来源 | 不分组、不显示来源控件；获得搜索范围、浏览身份与 D7 同名消歧                                                       |
| 单来源 + 别名/自定义（如 Pi 只连一个 provider）                             | 不分组（别名/自定义不计为 provider 来源）；同名消歧仍适用                                                          |

## 5. Goals / Non-Goals

**Goals**：对 §1 现状做最小增量；所有导航变换落在同一份 item 投影上；浏览与选择严格分离；任何驱动的同名行都可凭可见文本区分；设置页行为零变化。

**Non-Goals**：不做组内 slug 前缀剥离（`formatModelSlugInGroup` 留给设置页）；不引入新的排序/搜索算法；不改 `packages/client-runtime`、mobile 与 `@` 提及菜单；不改上游名称截断时的原生 `title` 行为。

## 6. Decisions

### D1. 共享来源判定抽到 `apps/web/src/fork/models/modelSource.ts`

把 `ModelSourceDescriptor`、`resolveModelSourceGroup`、`modelSourceLabel` 原样迁入新模块；`isCustom` 参数改为可选（`undefined` 等同 `false`）。设置页 4 个 fork 文件只改 import；设置专属逻辑留在原处。`modelSourceLabel` 的 `msg` 文案与 context 不变。

- 备选 A：会话直接 import `fork/settings/*`。拒绝：依赖方向错误，且任务要求不让会话消费管理专属状态/UI。
- 备选 B：会话另写一套判定。拒绝：两套规则必然漂移。

`ModelEsque` 增加可选 `isCustom`（纯类型 `// fork:` 一行），`flatModels` 透传，使会话能区分 custom 与 other。

### D2. 状态模型（最小、可预测）

| 状态                                          | 类型                         | 初值                         | 写入者                                                                                                                   | 复位                                                           |
| --------------------------------------------- | ---------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| `selectedInstanceId`（既有，语义 = 浏览目标） | 实例 ID \| `"favorites"`     | 既有规则                     | 导航栏点击、上一/下一 Provider 快捷键                                                                                    | 关闭选择器                                                     |
| `searchScopeOverride`（新）                   | `"browsed" \| "all" \| null` | `null`                       | 范围切换、空结果「Search all Agents」（两者都只在有查询词时可用）                                                        | 查询词被清空（搜索框 `onChange` 处理器内）、浏览目标变化、关闭 |
| `sourceFilter`（新）                          | 来源 key \| `null`           | `null`                       | 来源列表选择；清除按钮、空结果「Clear source filter」、切到 All Agents 置 `null`；渲染期发现来源消失置 `null`（D2 末段） | 浏览目标变化、关闭                                             |
| `isSourceChooserOpen`（新）                   | `boolean`                    | `false`                      | 来源入口、选择、Escape；切到 All Agents 置 `false`                                                                       | 浏览目标变化、关闭                                             |
| `expandedSubProviderKeys`（既有，泛化）       | 实例限定分组键集合           | 每个已选模型所在来源的分组键 | 分组头点击/Enter                                                                                                         | 关闭                                                           |

派生值：有效范围 = `searchScopeOverride ?? (浏览目标 === "favorites" ? "all" : "browsed")`。

范围是「本次搜索」的属性：All Agents 只在查询词非空时存在，清空查询词即回到浏览目标的默认范围。

不变量：**`sourceFilter !== null` ⇒ 浏览目标是实例且有效范围为 `browsed`**。由三个处理器共同维持：切到 All Agents（范围控件或空结果动作）同时清除筛选并关闭来源列表；清空查询词复位范围覆盖；切换浏览目标同时清除两者。来源入口只在有效范围为 `browsed` 的实例页出现（D5），因此不存在「全局范围下选择来源」的路径。

陈旧筛选：来源集合在渲染期由投影一次求出；若 `sourceFilter` 不在其中，则在同一渲染调用 `setSourceFilter(null)`（只调整本组件自身状态，条件在下一次渲染即为假，收敛一次）。这是「持久失效」而不是「暂时派生为空」：第 1 轮只做派生会在来源重新出现时复活筛选，已被评审 R4 指出并废弃。备选 effect 重置：违反 `t3code/no-unreasoned-state-sync` 且先提交一帧陈旧结果；备选墓碑集合：多一份状态、无额外收益。

搜索/筛选期间不渲染分组，因此不存在「搜索期展开状态」，清空即原样恢复浏览期折叠（满足「搜索态不得覆盖非筛选态」而无需设置页那种双 overrides）。

### D3. 搜索范围与排序

- Agent 页：默认只搜浏览实例；有查询词时浏览栏显示范围分段 `[<实例名> | All Agents]`；查询为空时浏览栏显示浏览身份（实例图标 + 名称）。浏览身份始终由左侧导航与该分段的第一段表达，和全局范围是两回事：切到 All Agents 不改变导航选中项。
- 收藏页：默认 All Agents，分段为 `[Favorites | All Agents]`；收藏页从不显示来源控件。理由：有收藏时选择器默认打开在收藏页，「打开即输入」是最常见路径。
- 全局范围（All Agents）= 上游既有全局搜索（含锁定 Provider 过滤），且按 D2 不变量不携带任何来源筛选；此时浏览栏不显示来源入口、来源 chip 或计数。
- 浏览范围 + 有效来源筛选时，候选再按来源收窄。
- **排序**：所有范围的搜索结果都只经既有 `rankModelPickerSearch`（相关性得分 → 收藏并列优先 → 原顺序，含既有收藏加权），不在其后追加任何「收藏置顶」排序；因此非收藏精确匹配仍排在模糊收藏之前。未搜索时收藏页布局不变。
- 匹配字段沿用 `rankModelPickerSearch`：名称、短名、`subProvider`、驱动、实例显示名、完整 slug；`subProvider` 缺失时以推断来源 `rawLabel` 填入该字段，使前缀来源可被搜到。
- 导航栏在搜索时保持可见（去掉 `!isSearching`）；Shift+Tab / 空查询 ← 进入导航栏的既有规则不变。
- 切换浏览目标保留查询词；上一/下一 Provider 快捷键不再清空查询词，与点击一致（上游行为变化，已列入冲突面与测试）。

### D4. 投影、计数与 legacy 口径

`deriveModelPickerSourceView` 为浏览实例产出一次来源摘要与视图投影；输入为经过既有隐藏模型、实例可见性与锁定约束过滤，并按 `sortProviderModelItems` 排好序的目录可见模型。`getModelDisabledReason` 只控制行的可选择性，不从目录投影中删除该行；既有不可用当前模型保留行同样保留。本文计数与候选集合中的「可选 / eligible」均指目录可见，而不是能够提交选择。

- **来源计数**：每个来源（provider 类来源，以及作为独立筛选项的 Default / Custom / Other）= 浏览实例中该来源目录可见模型数，含收藏、legacy、禁用原因行及不可用当前模型保留行。所有来源计数之和 = 浏览实例目录模型行总数（来源列表「All sources」行显示此总数），不包含组头。
- **未筛选平铺浏览**（单来源实例）：与上游完全一致，收藏在前，legacy 在「显示更多」之后。这是 legacy 开关唯一保留的位置。
- **未筛选分组浏览**（多来源实例）：顶部为非 provider 类来源的行（别名/默认、自定义、其他，不带组头，保持输入顺序）；其后各来源组，显式 `subProviders` 按上报顺序在前（含零模型不可用组），推断来源按标签不区分大小写字母序在后。每组包含该来源**全部目录可见模型**（收藏在组内排前、legacy 留在组内，沿用上游分组分支语义），所以组头计数 = 展开后的组内模型行数 = 该来源计数。默认只展开含已选模型的组。
- **来源筛选**（收窄视图）：平铺列出该来源全部目录可见模型（收藏在前、legacy 直接可见、无显示更多），逻辑模型行数 = 该来源计数；禁用原因行仍可见但不可选择。
- **查询**：平铺排名结果，legacy 直接可见（上游既有）；若显示匹配数，它是独立的「匹配数」，不与来源计数混用。
- 收藏不再单独置顶于分组之上（第 1 轮方案会让组头计数与组内行数不一致，已按 R2 废弃）；「收藏」标签仍是一键入口。

启用条件：显式 `subProviders` 非空，或推断 provider 类来源 ≥ 2；否则返回平铺（单来源 Agent 与旧行为一致）。

**来源身份**：来源名是任意字符串，provider 来源可以叫 `custom`、`default` 或 `other`，与同 key 的兜底组并存。选择器内的来源摘要、来源列表取值、筛选状态与其成员判定（浏览筛选与搜索候选）一律使用由「来源类别 + 规范化 key」组成的不透明 id，标签与原始 provider 元数据仍各自保留；设置页共享判定函数与其 key 语义不变，模型 slug 与分组头键（只含 provider 类来源）也不变。

### D5. 来源筛选 UI：列表区原位切换的可搜索来源列表

浏览栏（搜索框下方，通常 `h-7` 一行）右侧的来源入口只在「浏览目标为多来源实例 且 有效范围为 `browsed`」时显示（无查询时有效范围必为默认 `browsed`）：无筛选时为「All sources」，有筛选时为「<来源> (<计数>)」+ 清除按钮。点击入口后，列表列原位替换为 `ModelPickerSourceChooser`：一个**内联** `Combobox` 带自己的过滤输入框、「All sources」行（总数）与每个来源一行（标签 + 计数；显式不可用来源禁用并显示原因）。Enter/点击选择即关闭并应用；Escape 关闭并把焦点还给模型搜索框（`stopPropagation`，不关闭外层 Popover）；组合输入（`isComposing` / `keyCode 229`）期间 Enter/Escape 不生效；粗指针下不自动聚焦。

打开期间模型列保持挂载但设为 `inert`（来源列表作为同级覆盖层叠在其上），窗口级跳转快捷键直接返回。必须保持的不变量：被覆盖的模型列自成局部层叠上下文（`isolate`），其中任何行内元素（如带 z-index 的实例图标）都不能画到来源列表之上，且不改动全局弹层或图标层级；关闭时先同步提交关闭（解除 `inert`）再把焦点交回模型搜索框，否则弹层会先从被移除的来源输入框抢走焦点。

备选与取舍：

- `Menu` + `MenuRadioGroup`：只有首字母 typeahead，不是真正可搜索。
- `Select` 或嵌套 `Combobox` 弹层：Popover 内再开浮层，属 `LESSONS.md #7` 禁止的嵌套浮层类问题。
- 横向 chip 条或常驻第四列：任务明确禁止。
- 原位来源列表代价：`ModelPickerContent` 多一个条件渲染、`inert`/`isolate` 与快捷键守卫钩子；换来真正可搜索、无浮层、几何稳定。

### D6. 投影唯一性与键盘

分组、来源筛选、范围都只改变 `visibleModels` / `filteredItemKeys` / `allItemKeys` 这一份投影：`Combobox` 的 `items`/`filteredItems`、`LegendList` 的 `data`、跳转快捷键（取 `visibleModels` 中未禁用的前 N 个）、空状态、Enter/点击/Shift 多选全部消费它。组头沿用 `sub-provider:` 键前缀，`parseModelPickerModelKey` 对其返回 `null`，任何输入路径都无法把组头当作模型提交。不在 JSX 中做二次过滤。

### D7. 通用身份消歧（provider-agnostic）

- **候选基础集合**（不随键入变化，保证行形状稳定）：浏览实例页 = 该实例全部目录可见模型（与查询、来源筛选无关）；All Agents 范围 = 全部锁定兼容的目录可见模型；收藏页「仅收藏」或无查询 = 目录可见的收藏集合。禁用原因行与不可用当前模型保留行参与身份消歧。
- **判定**：以 `getDisplayModelName` 的结果做规范化比较（去首尾空白、合并空白、不区分大小写）。基础集合中同一显示名对应 ≥ 2 个不同 `(instanceId, slug)` 时，这些行为「歧义行」；若这些行跨 ≥ 2 个实例，再标记「跨实例」。
- **展示**：歧义行以第二行可见文本显示完整 slug（嵌套路径不截断，`whitespace-normal break-all`，与 OMP 现有样式一致），跨实例时在 slug 前显示实例名；有第二行时不再显示行内来源标签，避免重复。OMP 行无论是否歧义都保持既有完整路由第二行。名称唯一的非 OMP 行保持单行与行内来源标签（紧凑）。
- **可达性**：第二行是选项内的普通文本，属于选项的无障碍名称，键盘高亮（`aria-activedescendant`）、触屏与指针都可直接读到，不依赖悬停。
- **实现边界**：`resolveModelPickerRowIdentities`（纯函数）一次遍历基础集合，返回仅含歧义行的 `modelKey → { route, instanceLabel? }` 映射；`ModelListRow` 新增两个原始类型可选 prop `identityRoute`、`identityInstance`（`// fork:`，保持 `memo` 浅比较有效，不传对象），未传时行为与现状逐字一致。`tallestTabUnits` 以同一函数按各标签的基础集合计算两行行高，替代只看 `driverKind === "omp"` 的规则。共享 `resolveModelSourceLabel` 与 mobile 不变。
- 不做组内前缀剥离、不按名称合并。

### D8. 参数列已选模型身份

`DockedPickerContext` 由 `{ modelLabel }` 扩为 `{ modelLabel, selectedEntry, selectedSlug }`（默认值保持兼容）；`ComposerEffortColumn` 标题右侧改为渲染 `ModelPickerSelectedModelLabel`：已选实例图标（复用 `ProviderInstanceIcon`，含实例徽标）+ 名称；`SharedTooltipTrigger` 与无障碍名称给出完整「Selected model：名称，实例名，完整 slug」。参数选项仍由 `ChatComposer` 传入的已选模型 traits 决定，不做跨模型的推理档位映射。

### D9. 文案（新增，均经 `gt-react`）

外层执行层称「Agent」，内层网关称「source」：`All Agents`（范围分段）、`Search all Agents`（空结果动作）、`Search scope`（分段 aria-label）、`All sources`（来源入口与来源列表首行）、`Filter sources...`（来源列表占位）、`Clear source filter`、`No sources found`、`Selected model: …`。复用既有 `Favorites`、`Model source`、`Unavailable`、`${count} models`。既有与本功能无关的「Provider」用语（导航栏 aria-label `Providers`、`Provider settings` 等）不改名。

### D10. 性能

- 仍只有一次 `flatModels` 遍历；来源判定与 D7 歧义判定都是对当前基础集合的一次线性遍历（O(n) Map 计数），不对全目录做重复扫描；React Compiler 负责派生值缓存（`reactCompilerCoverage.test.ts` 覆盖新文件与渲染期状态调整）。
- 列表仍为 `LegendList` 虚拟化，行高由其实测；来源列表行数 = 来源数（实测最大 15），用非虚拟化 `ComboboxList`。
- 不新增 effect、轮询、探测；`useProviderWorkspaceSnapshotRefresh` 仍只针对浏览实例，All Agents 不触发其他实例刷新。
- 最小高度计算 `LIST_CHROME_UNITS` 计入浏览栏高度；docked 固定高度不变。
- 规模验证区分「逻辑结果完整」（单元测试断言计数 = 投影长度）与「挂载行有界」（浏览器测试断言挂载 `[role="option"]` 数量低于固定上限），不做计时断言。

## 7. 导出契约与调用方（`vp run knip:check` 核对）

**对外消费导出（每个都有生产调用方）**

| 模块                                                               | 导出                                                                                                                                                                   | 生产调用方                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web/src/fork/models/modelSource.ts`                          | `type ModelSourceDescriptor`                                                                                                                                           | `fork/settings/providerSettingsUx.logic.ts`、`fork/model-picker/modelPickerNavigation.logic.ts`                                                                                                                                                          |
| 同上                                                               | `resolveModelSourceGroup`                                                                                                                                              | `fork/settings/providerSettingsUx.logic.ts`、`fork/model-picker/modelPickerNavigation.logic.ts`、`components/chat/ModelPickerContent.tsx`（搜索字段映射）                                                                                                |
| 同上                                                               | `modelSourceLabel`                                                                                                                                                     | `fork/settings/ProviderModelSourceGroupHeader.tsx`、`fork/settings/ProviderModelSourceToolbar.tsx`、`fork/model-picker/ModelPickerBrowseBar.tsx`、`fork/model-picker/ModelPickerSourceChooser.tsx`、`components/chat/ModelPickerContent.tsx`（组头标签） |
| `apps/web/src/fork/model-picker/modelPickerNavigation.logic.ts`    | `type ModelPickerSearchScope`                                                                                                                                          | `ModelPickerContent.tsx`、`ModelPickerBrowseBar.tsx`                                                                                                                                                                                                     |
| 同上                                                               | `type ModelPickerSourceSummary`                                                                                                                                        | `ModelPickerBrowseBar.tsx`、`ModelPickerSourceChooser.tsx`                                                                                                                                                                                               |
| 同上                                                               | `resolveModelPickerSearchScope`、`modelPickerSearchCandidates`、`deriveModelPickerSourceView`、`initialModelPickerExpandedSections`、`resolveModelPickerRowIdentities` | `ModelPickerContent.tsx`                                                                                                                                                                                                                                 |
| `apps/web/src/fork/model-picker/ModelPickerBrowseBar.tsx`          | `ModelPickerBrowseBar`、`ModelPickerEmptyAction`                                                                                                                       | `ModelPickerContent.tsx`                                                                                                                                                                                                                                 |
| `apps/web/src/fork/model-picker/ModelPickerSourceChooser.tsx`      | `ModelPickerSourceChooser`                                                                                                                                             | `ModelPickerContent.tsx`                                                                                                                                                                                                                                 |
| `apps/web/src/fork/model-picker/ModelPickerSelectedModelLabel.tsx` | `ModelPickerSelectedModelLabel`                                                                                                                                        | `components/chat/ComposerModelEffort.tsx`                                                                                                                                                                                                                |

上游组件新增的 prop（非模块导出）：`ModelListRow` 的 `identityRoute?: string`、`identityInstance?: string`，唯一调用方 `ModelPickerContent.tsx`。

**模块内部 helper（不导出）**：来源排序比较器、置顶/分组拆分、显式与推断来源合并、来源计数累加、显示名规范化、来源列表过滤匹配、`ModelPickerSourceView` 返回类型（调用方用推断类型）。测试通过上述公开函数覆盖这些 helper，不为测试新增生产导出。设置页迁出后，`providerSettingsUx.logic.ts` 不再导出 `resolveModelSourceGroup` / `ModelSourceDescriptor`，也不做 re-export。

## 8. 文件归属围栏（实现阶段唯一可写集合）

- 新增：`apps/web/src/fork/models/{modelSource.ts,modelSource.test.ts}`；`apps/web/src/fork/model-picker/{modelPickerNavigation.logic.ts,modelPickerNavigation.logic.test.ts,ModelPickerBrowseBar.tsx,ModelPickerSourceChooser.tsx,ModelPickerSelectedModelLabel.tsx,modelPickerNavigation.browser.test.tsx}`。
- Fork 自有（仅 import/迁出）：`apps/web/src/fork/settings/{providerSettingsUx.logic.ts,providerSettingsUx.logic.test.ts,ProviderModelSourceGroupHeader.tsx,ProviderModelSourceToolbar.tsx}`。
- 上游 `// fork:` 钩子：`apps/web/src/components/chat/{ModelPickerContent.tsx,ModelListRow.tsx,ProviderModelPicker.tsx,ComposerModelEffort.tsx,providerIconUtils.ts}`、`apps/web/src/components/ChatView.handoffCompaction.browser.test.tsx`。
- 生成/翻译：`apps/web/src/i18n/translations/*.json`（11 个文件）。
- OpenSpec：`openspec/changes/chat-model-picker-navigation/tasks.md` 勾选。
- 明确不碰：`ModelPickerSidebar.tsx`、`modelPickerKeys.ts`、`ComposerCommandMenu.tsx`、`packages/**`（含 `client-runtime` 的 `resolveModelSourceLabel` / `groupModelsBySubProvider` / `modelSearch.ts`）、`apps/mobile/**`、`apps/server/**`、`ProviderModelsSection.tsx`、根台账（`FORK-LEDGER.md`、`LESSONS.md`）、`.github/**`。

## 9. 测试文件映射（先扩展最窄的正确层）

| 层                  | 文件                                                                                                                                                                                                                                                 | 覆盖（对应 tasks 验收 1–10）                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 单元                | `apps/web/src/fork/models/modelSource.test.ts`（迁入设置页原 `resolveModelSourceGroup` 用例 + 新增）                                                                                                                                                 | 2：别名、空白/缺失 `subProvider`、嵌套路径只取首段、`isCustom` 缺省、大小写                                                                                                                                                                                                                                                                                                                                                          |
| 单元                | `apps/web/src/fork/model-picker/modelPickerNavigation.logic.test.ts`                                                                                                                                                                                 | 1、2、3、4、5、9：合成 600 条无 `subProviders` 目录（含 legacy、收藏、禁用原因行与不可用当前模型保留行）的「每来源计数 = 该来源筛选的模型行数」「计数之和 = 实例目录模型总数 = 全展开投影中的模型行数（不计组头）」；单来源 vs 别名/自定义；显式不可用来源；分组内收藏排前与 legacy 留组；默认展开；范围派生、候选与 D2 不变量；歧义判定（同来源同名、跨来源同名、跨实例同名、唯一名不标记、显示名规范化）；同名跨来源/实例 key 唯一 |
| 浏览器              | `apps/web/src/fork/model-picker/modelPickerNavigation.browser.test.tsx`（渲染真实 `ProviderModelPicker`，沿用现有夹具写法）                                                                                                                          | 3、4、5、6、7、9：范围切换/可见性、「来源筛选 → All Agents → 回实例」与「All Agents 下无来源控件」、收藏页范围、精确非收藏 vs 模糊收藏排序、来源列表搜索/计数/选择/清除、移除 → 重新加入来源不复活、legacy 结果在来源筛选中直接可达并可选、空结果动作、Pi/OpenCode 合成同来源同名在 360 px 下可读且选择正确、跨实例同名显示实例名、方向键/Enter/跳转跨组头、IME、触屏、参数列身份与「浏览不改选择」、锁定/禁用/多选、挂载行有界      |
| 既有守卫（不改）    | `components/chat/{ProviderModelPicker.browser.test.tsx,ProviderModelPicker.composition.browser.test.tsx,ProviderModelPicker.logic.test.ts,modelPickerKeys.test.ts,ComposerModelEffort.browser.test.tsx,ComposerPermissionsSection.browser.test.tsx}` | 6、7 与上游回归（含 OMP 360 px 路由可读用例）                                                                                                                                                                                                                                                                                                                                                                                        |
| 既有守卫（改 1 处） | `components/ChatView.handoffCompaction.browser.test.tsx`                                                                                                                                                                                             | 4：跨 Agent 选择须显式切到 All Agents                                                                                                                                                                                                                                                                                                                                                                                                |
| 设置守卫            | `fork/settings/{providerSettingsUx.logic.test.ts,providerSettingsUx.browser.test.tsx}`、`components/settings/ProviderModelsSection.browser.test.tsx`                                                                                                 | 8                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 调用方守卫          | `components/settings/{ScheduledTasksSettings,SourceControlWritingSettings,VoiceSettingsPanel}.browser.test.tsx`                                                                                                                                      | 共享选择器调用方回归                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 编译覆盖            | `apps/web/src/reactCompilerCoverage.test.ts`                                                                                                                                                                                                         | 新文件与渲染期状态调整可被 React Compiler 编译                                                                                                                                                                                                                                                                                                                                                                                       |
| 真机                | 父协调者负责：`vp run dev --no-seed` + `Replay (dev)` + 浅/深色 + 窄视口                                                                                                                                                                             | 10                                                                                                                                                                                                                                                                                                                                                                                                                                   |

## 10. Risks / Trade-offs

- [默认搜索范围变化让习惯「打开即全局搜」的用户找不到跨 Agent 模型] → 收藏页默认 All Agents；Agent 页范围控件在输入时即出现；空结果给出「Search all Agents」；上游测试按新契约显式切换。
- [`ModelPickerContent.tsx` / `ModelListRow.tsx` 是上游热点文件] → 逻辑全部在 `fork/model-picker/`；`ModelListRow` 只加两个可选原始 prop 与一处条件；冲突面在 proposal 中列明，同步时按 `// fork:` 检索恢复。
- [非 OMP 歧义行变为两行，列表变高] → 只对基础集合内真实同名的行生效，唯一名保持单行；基础集合不随键入变化，行形状稳定。
- [收藏不再置顶于分组之上，大实例中的收藏可能在折叠组里] → 收藏在组内排前；含已选模型的组默认展开；收藏标签一键可达且有收藏时默认打开；这是为保证「一个来源一个计数」的取舍（R2）。
- [渲染期 `setSourceFilter(null)` 若写错条件会造成渲染循环] → 条件只在「非空且不在当前来源集合」时为真，调用后立即为假；仓库已有同类先例；`reactCompilerCoverage.test.ts` 与「移除 → 重新加入」浏览器用例共同守卫。
- [浏览栏占用 28 px，窄屏 docked（`max-sm:h-56`）可见行减少；弹层按内容定宽，范围分段与来源筛选并排时会把弹层撑出视口] → 浏览栏不参与弹层的固有宽度（`contain: inline-size`），一行放不下时来源筛选换到第二行；标签只在极窄时截断，清除按钮不收缩；360 px 浏览器用例断言弹层与文档不超出视口、各控件可达且完整路由仍可读。
- [上一/下一 Provider 快捷键不再清空查询是上游行为变化] → 无现有测试覆盖该快捷键；新增浏览器用例守卫；与点击导航栏行为一致。
- [Pi/OpenCode 显示名未实测] → 身份消歧对所有驱动通用，以合成且明确标注的契约形状数据测试，不依赖真实冲突是否存在。
- [迁移 `modelSourceLabel` 的 i18n 哈希] → `vp run i18n:check` 断言无新增/缺失键；若有差异则在新模块保持完全相同的 `msg` 调用形态。

## 11. Migration / Rollback

无数据迁移、无持久化、无协议变更。回滚 = 回退本变更的 squash 提交；设置页只变 import，回滚后同样恢复。上游同步时若 `ModelPickerContent.tsx` / `ModelListRow.tsx` 冲突，保留上游改动后按 `// fork:` 标记重放 D2–D7 的钩子，并重跑 §9 的浏览器与既有守卫。

## 12. Open Questions

无会改变 spec、方案或任务拆分的未决问题。可推迟的细节：浏览栏在 `max-sm` 下是否需要进一步压缩字号，由父协调者在真机视觉验收时决定，不影响结构。
