# Proposal: 会话 Agent + 模型选择器的多来源导航

## Why

上一轮 `provider-settings-ux` 只让「设置 → Providers」能按内部来源分组管理模型；会话 Composer 的 Agent + 模型选择器仍把 `omp` / `pi` / `opencode` 这类网关型 Agent 的数百个模型平铺成一个列表（本机 `omp models --json` 实测 502 个模型、15 个内部来源），而且一输入搜索词就静默切换为「全部 Agent 全局搜索」并隐藏左侧 Agent 导航。用户既难以按来源浏览，也难以确认「当前在看谁、正在搜哪里、最终选中的是哪条 instance + slug」。除 OMP 外，其他驱动的同名不同路由模型在行内也无法区分。归档提案里「`ModelPickerContent` 已在 PR #43 完成多来源展示」只覆盖了 OMP 行内完整路由显示，并没有来源导航、分组或通用的身份消歧。

## What Changes

- **三层概念分离**：Agent/实例（选择器左侧导航中的执行适配器/配置实例）→ 来源（实例内的网关/后端，如 `devin`、`magpie`）→ 模型（原始 `instanceId` + 完整 slug）。新增界面文案外层称「Agent」，内层称「source」。
- **来源感知浏览（仅前端投影）**：复用设置页既定的来源判定语义（别名 `default`/`auto` 优先 → 非空 `subProvider` → slug 首段前缀 → 自定义/其他兜底）；仅当存在 ≥ 2 个真实 provider 类来源（或服务端显式上报 `subProviders`，沿用上游 fx 行为）才启用分组；单来源 Agent 保持原有简单列表且不出现多余控件。
- **显式 `subProviders` 元数据保留**：存在时按其顺序与 `unavailableReason`（含零模型的不可用来源）展示；缺失时直接从目录推断，不把「缺元数据」当作可用或不可用的证据。
- **可搜索的来源筛选**：搜索框下方新增紧凑「浏览栏」，显示当前浏览的 Agent/实例身份；多来源实例显示来源入口，点击后列表区原位切换为可搜索的来源列表（带计数），不新增第四列、不做横向 chip 墙、不嵌套第二个 Popover。来源筛选是收窄视图：直接列出该来源全部可选模型（含 legacy），其逻辑结果总数与显示的来源计数严格相等。
- **分组默认展开**：只展开当前选中模型所在来源（多选时为各选中模型的来源），其余折叠；别名/自定义/其他行置于分组之上；收藏在其来源组内排在前面，并继续通过左侧「收藏」标签一键到达（选择器有收藏时默认打开在收藏页）。
- **显式搜索范围**：输入搜索词时左侧导航保持可见；Agent 页默认只搜浏览实例，浏览栏显示可见的「<实例名> / All Agents」范围切换；切到 All Agents 会清除实例级来源筛选，且全局范围下不显示任何来源筛选控件；收藏页默认 All Agents，可切回「仅收藏」。搜索结果沿用既有相关性排序（含既有收藏加权与并列时收藏优先），不做绝对「收藏置顶」。搜索与来源筛选结果以扁平列表展示，清空后恢复搜索前的折叠状态。
- **陈旧筛选不复活**：目录刷新移除当前筛选来源后，视图回到全部来源并在本次打开期间持久失效；该来源之后重新出现也不会自动再次收窄。
- **通用身份消歧（不限 OMP）**：保留 OMP 行第二行完整路由；任何驱动在当前视图的基础集合中出现同名不同身份的行时，同样以第二行可见文本显示完整 slug（跨实例同名时再加实例名），可被指针、键盘与触屏读取，非悬停才可见。
- **身份与选择安全**：浏览其他 Agent、切换范围与来源筛选、展开/折叠分组、输入搜索词都不改变已选模型或推理参数；鼠标、Enter、跳转快捷键、收藏、Shift 多选始终提交原始 `instanceId` + 完整 slug。参数列标题显式标注「已选模型」（实例图标 + 名称，完整实例 + slug 可通过提示与无障碍名称读取），而非正在浏览的候选。
- **共享来源判定抽取**：把 `resolveModelSourceGroup`、`ModelSourceDescriptor`、`modelSourceLabel` 从 `apps/web/src/fork/settings/` 抽到 `apps/web/src/fork/models/modelSource.ts`，设置页仅改 import，行为与计数不变。
- **全语言本地化与测试**：新增文案经 `vp run i18n:generate` 生成并补齐全部 10 个非英文 locale；补齐纯逻辑单测与基于真实 `ProviderModelPicker` 的浏览器回归测试。
- **对上游可见的行为变化（非协议 BREAKING）**：Agent 页输入搜索词默认不再跨 Agent；上一/下一 Provider 快捷键不再清空搜索词；非 OMP 驱动出现同名行时多出第二行完整 slug。上游测试 `ChatView.handoffCompaction.browser.test.tsx` 依赖旧默认，需以 `// fork:` 方式改为显式切到 All Agents。

## Capabilities

### New Capabilities

- `fork-chat-model-picker`：Fork 自有的会话 Agent + 模型选择器导航不变量：来源分组与来源筛选、显式搜索范围、浏览与选择分离、通用身份消歧、偏好复用与虚拟化性能边界。

### Modified Capabilities

（无。现有 `openspec/specs/` 中没有覆盖会话模型选择器的能力；设置页来源分组源自 L1 变更 `provider-settings-ux`，未建 spec，本次仅抽取共享判定且不改其行为。）

## Impact

- 代码：`apps/web` 共享模型选择器（`ModelPickerContent`、`ModelListRow`、`ProviderModelPicker`、`ComposerModelEffort`、`providerIconUtils` 的最小 `// fork:` 钩子）与新增 `apps/web/src/fork/model-picker/`、`apps/web/src/fork/models/`；设置页 fork 文件仅改 import。
- 直接受影响的共享选择器调用方（同一组件、无 props 变更）：Composer（`ComposerFooterControls`）、项目默认值、定时任务、文本生成、源码管理写作、语音设置与 `SettingsPanels`。
- 无服务端、契约、Provider 适配器、`packages/client-runtime`、mobile、持久化或依赖变更；不新增轮询、探测或全局扫描。

## Assumptions

1. 收藏页搜索默认 All Agents（沿用既有相关性排序与收藏加权），以保留「打开选择器即输入」的常见路径；可切换为「仅收藏」。若希望默认「仅收藏」，一句话即可改。
2. 分组视图中，别名/默认、自定义、其他三类非 provider 来源置于分组之上且不带组头；收藏不再单独置顶，而是在各自来源组内排前（上游 fx 分组的既有语义），从而让每个来源只有一个计数口径；「收藏」标签仍是一键入口。
3. 来源计数 = 浏览实例中该来源的目录可见模型数（含收藏、legacy、既有禁用原因行及不可用当前模型保留行；隐藏、不可见实例及锁定约束不兼容的条目不计）。目录可见不等于可选择，禁用行保留原因但不能提交或获得跳转快捷键。组头计数、来源列表计数与按该来源筛选后的逻辑模型行数三者相等，均不计组头。legacy「显示更多」只保留在未筛选的单来源平铺浏览中；分组视图沿用上游分组语义把 legacy 行留在组内，搜索与来源筛选直接列出 legacy 行。
4. 在 Agent 之间切换（点击导航或快捷键）保留搜索词、重置来源筛选与搜索范围覆盖、保留各实例的折叠状态；搜索范围只属于当前这次搜索，清空搜索词即回到浏览目标的默认范围；关闭选择器后全部视图状态复位（与上游生命周期一致）。
5. 在搜索框文本末尾按 → 会提交当前高亮模型并聚焦参数列，这是上游既有的「显式选择」手势，保持不变；除此之外的浏览操作一律不提交选择。

## Out of Scope

- 原生 React Native 移动端（`apps/mobile`）：它有独立的模型选择实现（`apps/mobile/src/lib/modelOptions.ts` 等），本次不覆盖、不声称验证；共享 `client-runtime` 导出（`resolveModelSourceLabel`、`groupModelsBySubProvider`）保持不变。
- `ComposerCommandMenu` 的 `@` 模型提及菜单：独立入口，本次不改，列为后续候选。
- 服务端、`packages/contracts`、Provider 适配器、`packages/client-runtime` 的行为变更；新增 Provider；自动路由、自动切换 Provider、路由策略。
- 新的配置存储、最近使用记录、账号管理、批量启用/停用；新的搜索排序算法；设置页来源分组 UX 的任何行为调整。

## 上游同步冲突面

- **新增独立文件（0 合并冲突）**：
  - `apps/web/src/fork/models/modelSource.ts`、`apps/web/src/fork/models/modelSource.test.ts`
  - `apps/web/src/fork/model-picker/modelPickerNavigation.logic.ts`、`apps/web/src/fork/model-picker/modelPickerNavigation.logic.test.ts`
  - `apps/web/src/fork/model-picker/ModelPickerBrowseBar.tsx`、`apps/web/src/fork/model-picker/ModelPickerSourceChooser.tsx`、`apps/web/src/fork/model-picker/ModelPickerSelectedModelLabel.tsx`
  - `apps/web/src/fork/model-picker/modelPickerNavigation.browser.test.tsx`
- **Fork 自有文件（仅改 import / 迁出符号）**：`apps/web/src/fork/settings/providerSettingsUx.logic.ts`、`providerSettingsUx.logic.test.ts`、`ProviderModelSourceGroupHeader.tsx`、`ProviderModelSourceToolbar.tsx`。
- **上游文件最小 `// fork:` 钩子**：
  - `apps/web/src/components/chat/ModelPickerContent.tsx`（视图状态与渲染期陈旧筛选失效、范围感知候选、来源投影替换 `subProviderSections`、搜索时保留导航、渲染浏览栏/来源列表/空结果动作、Agent 切换重置、行身份消歧传参、最小高度计入浏览栏与两行行高）——主要冲突面。
  - `apps/web/src/components/chat/ModelListRow.tsx`（可选身份行 prop：有值时以第二行显示，替代行内来源标签；OMP 原逻辑不变）。
  - `apps/web/src/components/chat/ProviderModelPicker.tsx`（`DockedPickerContext` 增加已选模型身份）。
  - `apps/web/src/components/chat/ComposerModelEffort.tsx`（参数列标题渲染已选模型身份）。
  - `apps/web/src/components/chat/providerIconUtils.ts`（`ModelEsque` 增加可选 `isCustom`，纯类型）。
  - `apps/web/src/components/ChatView.handoffCompaction.browser.test.tsx`（显式切到 All Agents 后再选跨 Agent 模型）。
  - `apps/web/src/i18n/translations/*.json`（`vp run i18n:generate` 生成，全部 locale）。

## Payload Truth Table & 4-Quadrant Defense Matrix

见 `design.md` §2 与 §3：OMP（`omp models --json --no-extensions`，v19.4.1，502 条）与 Pi（`pi --no-extensions --list-models`，v1.7.0，114 条）均为实测；字段映射另由适配器源码确认，二者分别标注。身份消歧测试使用明确标注为「合成」的数据，按已核实的 T3 `ServerProviderModel` 归一化契约构造，不冒充外部实测载荷。

## Surface Matrix

| Surface   | Status | Notes                                                                                                          |
| --------- | ------ | -------------------------------------------------------------------------------------------------------------- |
| Web       | Yes    | 共享选择器导航、窄屏（docked `max-sm`）布局、浅/深色 token、无障碍                                             |
| Desktop   | Yes    | Electron 复用 `apps/web` 同一组件；无主进程/打包改动，不触发 DMG 条件门禁                                      |
| Mobile    | N/A    | 原生实现独立，明确非目标，交付时列入 `Not tried`                                                               |
| Server    | N/A    | 零服务端改动；不新增探测/轮询，沿用打开时一次 `modelCatalogOnly` 刷新                                          |
| Contracts | N/A    | 消费既有可选 `ServerProviderModel.subProvider` 与 `ServerProvider.subProviders`                                |
| Providers | N/A    | 不改适配器；逐 Provider 决策见 `design.md` §4（OMP/Pi/OpenCode 推断分组，fx 显式元数据，任何驱动同名行均消歧） |
| i18n      | Yes    | 新文案 `gt-react`，`vp run i18n:generate` + 10 个非英文 locale 翻译 + `vp run i18n:check`                      |
