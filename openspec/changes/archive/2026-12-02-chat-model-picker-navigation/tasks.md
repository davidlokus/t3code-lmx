# Tasks

> **执行节奏（评审 R6）**：每条任务都写明它对应的验证命令或可观测验收（映射关系），但实现期**不在每个小编辑后运行**；第 1–5 组的编辑批次全部完成后，才在 6.1 / 6.2 统一运行一次最便宜的受影响静态检查与目标测试；仓库级门禁只在汇合点 6.5 运行一次。Broken by hand（6.3）是独立的刻意证伪，不与常规检查混用。`git diff` 只用于审阅，不作为正确性或还原证明。
>
> 全部命令在 worktree 根目录 `/Users/liamx/github/fork/t3code-lmx-chat-model-picker-navigation` 执行；实现者不启动 dev server、不触碰 `~/.t3/userdata`、不设置 `VITE_HTTP_URL` / `VITE_WS_URL`；只在 `design.md` §8 文件归属围栏内写入。测试中的 Pi/OpenCode 同名与 600 条规模夹具一律标注为「按 T3 `ServerProviderModel` 契约合成」，不冒充外部实测载荷。

## 1. 共享来源判定抽取（设置页零行为变化）

- [x] 1.1 新建 `apps/web/src/fork/models/modelSource.ts`，原样迁入 `ModelSourceDescriptor`、`resolveModelSourceGroup`、`modelSourceLabel`（`isCustom` 改为可选，`undefined` 视同 `false`；`msg` 文案与 context 逐字不变）；从 `providerSettingsUx.logic.ts` 与 `ProviderModelSourceGroupHeader.tsx` 删除被迁出的定义且不做 re-export。验证（批次后于 6.1）：`vp run --filter @t3tools/web typecheck` 通过；`rg -n "export function resolveModelSourceGroup|export function modelSourceLabel|export interface ModelSourceDescriptor" apps/web/src` 只命中 `fork/models/modelSource.ts`。
- [x] 1.2 将 `providerSettingsUx.logic.ts`、`ProviderModelSourceGroupHeader.tsx`、`ProviderModelSourceToolbar.tsx` 的 import 改指向 `~/fork/models/modelSource`；把 `providerSettingsUx.logic.test.ts` 中 `resolveModelSourceGroup` 用例原样迁入新文件 `apps/web/src/fork/models/modelSource.test.ts`，并新增：`isCustom` 缺省归 `other`、空白 `subProvider` 回退前缀、嵌套路径 `magpie/region-east/x` 只取首段、`subProvider` 与前缀大小写不同归同一 key、`default`/`auto` 优先于 `subProvider`。验证（批次后于 6.2）：`vp test run apps/web/src/fork/models/modelSource.test.ts apps/web/src/fork/settings/providerSettingsUx.logic.test.ts apps/web/src/fork/settings/providerSettingsUx.browser.test.tsx apps/web/src/components/settings/ProviderModelsSection.browser.test.tsx` 全绿，且设置页既有断言未被修改（验收项 8）。

## 2. 导航投影与身份消歧纯逻辑（`apps/web/src/fork/model-picker/modelPickerNavigation.logic.ts`）

- [x] 2.1 实现并仅导出 `design.md` §7 所列符号：`ModelPickerSearchScope`、`ModelPickerSourceSummary`、`resolveModelPickerSearchScope`、`modelPickerSearchCandidates`、`deriveModelPickerSourceView`、`initialModelPickerExpandedSections`、`resolveModelPickerRowIdentities`；规则按 `design.md` D2–D4、D7：分组启用条件、非 provider 类来源置顶、收藏在组内排前、legacy 在分组与筛选视图中直接列出（仅未筛选平铺保留「显示更多」）、显式来源保序与 `unavailableReason`、推断来源字母序、来源计数口径（含收藏与 legacy）、歧义判定基础集合不随查询变化。验证（批次后于 6.1）：`vp run --filter @t3tools/web typecheck` 通过；`vp lint apps/web/src/fork/model-picker/modelPickerNavigation.logic.ts` 无告警。
- [x] 2.2 新建 `modelPickerNavigation.logic.test.ts` 覆盖验收 1–3：合成 600 条、15 个前缀来源、无 `subProviders`、含收藏与 legacy 的目录（形状取自 `design.md` §2：`provider/id`、嵌套深度 2–3、跨来源同名、同来源内同名）中，每个来源的计数 = 以该来源为筛选的模型行数，所有来源计数之和 = 实例目录模型总数 = 全部展开投影中的模型行数（不计组头），且筛选投影包含该来源的 legacy 行；两个目录可见模型中一个带禁用原因时，来源计数与模型行数均为二，既有不可用当前模型保留行同样参与计数；单一 `anthropic` 来源 + `default` + 2 个自定义 → 不分组；缺失/空白 `subProvider`；显式 `subProviders` 中带 `unavailableReason` 且零模型的来源保留且保序；同名跨来源、跨两个实例时投影键两两不同且保留完整 slug。验证（批次后于 6.2）：`vp test run apps/web/src/fork/model-picker/modelPickerNavigation.logic.test.ts` 全绿。
- [x] 2.3 在同一测试文件覆盖验收 4、5、9 的逻辑层：Agent 页默认范围 `browsed`、收藏页默认 `all`、覆盖值优先；候选在 `browsed` + 来源筛选时只含该实例该来源、在 `all` 时仍排除锁定 Provider 之外的实例、收藏页 `browsed` 仅含收藏；`all` 范围候选从不受来源筛选影响；来源摘要不含已移除来源（供组件做持久失效判断）；默认展开 = 单选/多选各已选模型所在来源，浏览无已选模型的实例时全部折叠；分组视图收藏在组内排前且不重复出现；单来源未筛选平铺时 legacy 仍在末尾开关之后；折叠时投影只含组头与置顶行（600 条目录折叠态投影长度 ≤ 来源数 + 置顶行数）。验证（批次后于 6.2）：同上命令全绿。
- [x] 2.4 在同一测试文件覆盖 R1 身份消歧：合成 Pi 实例 `magpie/region-a/model-x` 与 `magpie/region-b/model-x`（同名 `Model X`，同 `subProvider`）均被标记并返回完整 slug；合成 OpenCode 实例 `openrouter/anthropic/claude-x` 与 `openrouter/anthropic/claude-x-beta`（同名 `Claude X`）同样被标记；跨来源同名被标记；All Agents 基础集合中跨两个 OMP 实例的同名行带实例名；唯一名不被标记；大小写与多余空白差异视为同名；同一基础集合下改变查询不改变标记结果。验证（批次后于 6.2）：同上命令全绿。

## 3. 浏览栏、来源列表、行身份与选择器接线

- [x] 3.1 新建 `ModelPickerBrowseBar.tsx`（导出 `ModelPickerBrowseBar`、`ModelPickerEmptyAction`）：无查询时显示浏览身份（`ProviderInstanceIcon` + 实例名，或「Favorites」）；有查询时显示 `ToggleGroup` 范围分段 `[<目标名> | All Agents]`；来源入口只在多来源实例且有效范围为 `browsed` 时出现（「All sources」/「<来源> (计数)」+ 清除按钮）；All Agents 与收藏页不出现任何来源控件、chip 或计数；只用 `apps/web/src/index.css` 声明的语义 token，不用原生 `title`。验证（批次后于 6.1）：`vp lint apps/web/src/fork/model-picker/ModelPickerBrowseBar.tsx` 无 `shadcn/no-raw-colors`、`t3code/no-native-title-tooltip` 告警；行为由 3.6 覆盖。
- [x] 3.2 新建 `ModelPickerSourceChooser.tsx`：内联 `Combobox` + 自有过滤输入 + `ComboboxList`，「All sources」行（实例总数）与每个来源一行（`modelSourceLabel` 标签 + 计数），显式不可用来源禁用并显示原因；Enter/点击选择，Escape 关闭并把焦点交还模型搜索框且不冒泡到外层 Popover；`isComposing` / `keyCode 229` 时忽略 Enter/Escape；粗指针下不自动聚焦。验证（批次后于 6.1）：`vp lint apps/web/src/fork/model-picker/ModelPickerSourceChooser.tsx` 无告警；行为由 3.7 覆盖。
- [x] 3.3 在 `providerIconUtils.ts` 为 `ModelEsque` 增加可选 `isCustom`（`// fork:` 一行），并在 `ModelPickerContent.tsx` 以 `// fork:` 钩子接入：`flatModels` 透传 `isCustom`；新增 `searchScopeOverride`、`sourceFilter`、`isSourceChooserOpen` 状态；渲染期若 `sourceFilter` 不在当前来源摘要中则同一渲染内 `setSourceFilter(null)`（参照 `ChatComposer.tsx:2769-2771`，不用 effect）；搜索框 `onChange` 在查询变为空时复位范围覆盖；切到 All Agents（分段或空结果动作）同时清除来源筛选并关闭来源列表；`expandedSubProviderKeys` 初值改为 `initialModelPickerExpandedSections`；导航栏在搜索时保持可见；`filteredModels` 改用 `modelPickerSearchCandidates` + 既有 `rankModelPickerSearch`（`subProvider` 缺失时以推断来源标签填充，不追加任何二次排序）；以 `deriveModelPickerSourceView` 替换 `subProviderSections` 派生，组头标签用 `modelSourceLabel`；以 `resolveModelPickerRowIdentities` 为每行传 `identityRoute` / `identityInstance`，`tallestTabUnits` 改用同一判定计两行行高；搜索框下渲染浏览栏、来源列表打开时替换主 Combobox；空状态接入 `ModelPickerEmptyAction`；导航栏点击与上一/下一 Provider 快捷键保留查询、重置范围覆盖/来源筛选/来源列表；来源列表打开时窗口快捷键直接返回；`LIST_CHROME_UNITS` 计入浏览栏；更新提示在 `browsed` 范围只显示浏览实例。验证（批次后于 6.1）：`vp run --filter @t3tools/web typecheck` 通过；行为由 3.6–3.8 覆盖；`rg -n "// fork:" apps/web/src/components/chat/ModelPickerContent.tsx` 的钩子清单写入交付报告供审阅。
- [x] 3.4 在 `ModelListRow.tsx` 以 `// fork:` 增加可选原始类型 prop `identityRoute`、`identityInstance`：有 `identityRoute` 时以第二行（与 OMP 相同的 `whitespace-normal break-all` 样式）显示「[实例名] 完整 slug」并省略行内来源标签；未传时行为与现状逐字一致（OMP 仍显示完整路由第二行）。验证（批次后于 6.1/6.2）：`vp lint apps/web/src/components/chat/ModelListRow.tsx` 无告警；既有 `ProviderModelPicker.browser.test.tsx` 中 OMP 360 px 路由可读用例保持全绿；新行为由 3.8 覆盖。
- [x] 3.5 修改上游测试 `apps/web/src/components/ChatView.handoffCompaction.browser.test.tsx`：输入 `GPT-5.4` 后先点「All Agents」范围（`// fork:` 注释说明默认范围变化），再选模型；其余断言不变。验证（批次后于 6.2）：`vp test run apps/web/src/components/ChatView.handoffCompaction.browser.test.tsx` 全绿。
- [x] 3.6 新建 `apps/web/src/fork/model-picker/modelPickerNavigation.browser.test.tsx`（渲染真实 `ProviderModelPicker`，沿用 `ProviderModelPicker.browser.test.tsx` 的 `deriveProviderInstanceEntries` 夹具写法），覆盖验收 4：Claude 页输入仅 Codex 有的名称 → 无结果、导航栏可见、范围显示 Claude；点「All Agents」后出现 Codex 结果且导航仍选中 Claude；R3 转换：「OMP + `devin` 筛选 + 查询 → All Agents（结果不限于 `devin`、无来源控件/chip/计数）→ 回 OMP（查询保留、无筛选）」与「All Agents 下清空查询 → 回到 OMP 默认范围、来源入口显示 All sources」；收藏页在「仅收藏」与 All Agents 下均无来源控件；R5：查询与某非收藏模型名称精确相同、与某收藏只模糊匹配时，非收藏精确匹配排在收藏之前；名称不匹配但完整 slug / 来源 / 实例名匹配时可搜到；空结果动作「Search all Agents」与「Clear source filter」各自生效；切换 Agent（点击与 `modelPicker.nextProvider` 快捷键）保留查询并清除来源筛选与范围覆盖。验证（批次后于 6.2）：`vp test run apps/web/src/fork/model-picker/modelPickerNavigation.browser.test.tsx` 全绿。
- [x] 3.7 在同一浏览器测试文件覆盖验收 2–3、5–6、9 的来源与键盘交互：500+ 条合成、无 `subProviders` 的 OMP 实例初始只展开当前模型来源、组内收藏排前；来源列表输入 `mag` 只剩匹配来源；选择某来源后，该来源中的 legacy 模型无需「显示更多」即可通过键盘或在该来源内搜索到达并被选中（断言回调参数）；清除恢复全部；R4：`rerender` 依次换入「移除当前筛选来源」与「重新加入该来源」的目录 → 两次之后都显示全部来源、无激活筛选、`onInstanceModelChange` 未被调用、参数列不变；`rerender` 移除当前模型 → 不替换选择；搜索时折叠组内匹配直接可见，清空后恢复之前的展开/折叠；方向键跨组头、Enter 在组头只切换展开、在模型行提交；跳转标签只编号可见且未禁用的模型；来源列表中组合输入 Enter/Escape 不生效、Escape 回到模型搜索框且弹层仍开；粗指针点导航栏或打开来源列表不聚焦输入；挂载的 `[role="option"]` 数量低于固定上限（逻辑结果完整性由 2.2 断言，不做计时）。验证（批次后于 6.2）：同上命令全绿。
- [x] 3.8 在同一浏览器测试文件覆盖 R1 身份与选择安全：360 px 视口下合成 Pi 实例两条同名 `Model X`（`magpie/region-a/model-x`、`magpie/region-b/model-x`）都以可见第二行完整显示 slug、不溢出，点击第二条提交 Pi 实例 + `magpie/region-b/model-x`；合成 OpenCode 实例两条同名 `Claude X` 通过方向键高亮第二条后 Enter 提交其完整 slug；All Agents 下两个 OMP 实例的同名 `devin/claude-fable-5` 行显示各自实例名，跳转快捷键与 Shift 多选分别提交正确实例 + slug；名称唯一的非 OMP 行保持单行；锁定 Provider 时 All Agents 不列出其他 Agent、禁用原因行不可选也无跳转标签；`magpie/region-east/subscription-routing/…` OMP 路由在 360 px 完整可读。验证（批次后于 6.2）：同上命令全绿。
- [x] 3.9 既有选择器与调用方守卫（不改文件）纳入 6.2 的统一运行：`apps/web/src/components/chat/{ProviderModelPicker.browser.test.tsx,ProviderModelPicker.composition.browser.test.tsx,ProviderModelPicker.logic.test.ts,modelPickerKeys.test.ts,ComposerPermissionsSection.browser.test.tsx}`、`apps/web/src/components/settings/{ScheduledTasksSettings,SourceControlWritingSettings,VoiceSettingsPanel}.browser.test.tsx`。验证（于 6.2）：全绿；如遇 `LESSONS.md #8` 已知 macOS 基线差异，先在干净 `origin/lmx-lab` 对照并记录，不改无关上游测试。

## 4. 参数列已选模型身份

- [x] 4.1 新建 `ModelPickerSelectedModelLabel.tsx`；在 `ProviderModelPicker.tsx` 以 `// fork:` 把 `DockedPickerContext` 扩为 `{ modelLabel, selectedEntry, selectedSlug }`（默认值兼容），在 `ComposerModelEffort.tsx` 的 `ComposerEffortColumn` 标题以 `// fork:` 渲染该组件：实例图标（含实例徽标）+ 名称，`SharedTooltipTrigger` 与无障碍名称给出「Selected model」+ 实例名 + 完整 slug。验证（批次后于 6.1）：`vp run --filter @t3tools/web typecheck` 通过；`vp lint apps/web/src/fork/model-picker/ModelPickerSelectedModelLabel.tsx apps/web/src/components/chat/ProviderModelPicker.tsx apps/web/src/components/chat/ComposerModelEffort.tsx` 无告警。
- [x] 4.2 在 `modelPickerNavigation.browser.test.tsx` 覆盖验收 7：Codex 模型已选、docked 参数列按已选模型给出档位时，浏览 OMP、切换范围、切换来源筛选、展开组、输入查询均不调用 `onInstanceModelChange`，参数列标题与档位仍属 Codex；随后选择某 OMP 模型 → 标题切换为该 OMP 模型（无障碍名称含完整 slug）且档位换成该模型的档位，未支持档位的模型显示既有「No effort levels」。验证（批次后于 6.2）：`vp test run apps/web/src/fork/model-picker/modelPickerNavigation.browser.test.tsx apps/web/src/components/chat/ComposerModelEffort.browser.test.tsx` 全绿。

## 5. 本地化

- [x] 5.1 在 `apps/web` 目录运行 `vp run i18n:generate`，为 `design.md` D9 新文案（`All Agents`、`Search all Agents`、`Search scope`、`All sources`、`Filter sources...`、`Clear source filter`、`No sources found`、`Selected model: …`）补齐全部 10 个非英文 locale（`de`、`es`、`fr`、`ja`、`ko`、`pl`、`pt-BR`、`ru`、`sv`、`zh`），复用既有 `Favorites`、`Model source`、`Unavailable`、`${count} models`；外层称 Agent、内层称 source，不改名既有无关的 Provider 用语。验证（于 6.5 的汇合门禁）：`vp run i18n:check` 通过，且迁移后的 `Default` / `Custom` / `Other` 来源标签没有新增或孤立键。

## 6. Verification & Fork Closeout

- [x] 6.1 Pre-review 静态检查（第 1–5 组编辑批次全部完成后运行一次，仅本变更文件）：`vp fmt --check <本变更全部文件>`、`vp lint <本变更全部文件>`、`vp run --filter @t3tools/web typecheck`、`vp run knip:check`（无新增未用导出，`design.md` §7 每个导出均有生产调用方）、`vp test run apps/web/src/reactCompilerCoverage.test.ts`（含渲染期状态调整）。验证：全部命令退出 0，记录输出摘要。
- [x] 6.2 目标测试统一运行一次：1.2、2.2–2.4、3.5–3.9、4.2 列出的全部测试文件放在同一条 `vp test run …` 命令中。验证：记录测试文件数与用例通过数；失败时修复后只重跑受影响文件，再整体复跑一次。
- [x] 6.3 Broken by hand（与常规检查分开的刻意证伪；每项「破坏 → 运行所列测试并记录 FAIL 的用例名与失败原因 → 还原」；全部还原后，以重跑 6.2 中这些测试文件的绿灯结果作为还原证明，不以 `git diff` 代替；任何破坏都不提交）：
  - BH1 来源兜底：`resolveModelSourceGroup` 跳过 slug 前缀兜底 → `modelSource.test.ts` 回退前缀用例与 `modelPickerNavigation.logic.test.ts` 600 条分组用例 FAIL。
  - BH2 默认范围：`modelPickerSearchCandidates` 忽略范围返回全部候选 → 3.6 默认浏览范围用例 FAIL。
  - BH3 全局范围携带筛选（R3）：切到 All Agents 不清除 `sourceFilter` → 3.6「来源筛选 → All Agents → 回实例」用例 FAIL。
  - BH4 陈旧筛选复活（R4）：把渲染期失效改为仅派生为空 → 3.7「移除 → 重新加入」用例 FAIL。
  - BH5 二次收藏置顶（R5）：在 `rankModelPickerSearch` 之后追加收藏优先排序 → 3.6 精确非收藏 vs 模糊收藏用例 FAIL。
  - BH6 计数与 legacy（R2）：来源筛选视图对 legacy 套用「显示更多」或计数排除 legacy → 2.2 计数一致性与 3.7 legacy 可达用例 FAIL。
  - BH7 身份消歧（R1）：`resolveModelPickerRowIdentities` 返回空映射 → 2.4 与 3.8 Pi/OpenCode 同名用例 FAIL。
  - BH8 浏览不改选择：选择来源或点击导航栏时调用 `onInstanceModelChange` → 4.2 用例 FAIL。
  - BH9 设置页：共享判定不再小写 `key` → `providerSettingsUx.logic.test.ts` 来源合并用例 FAIL。
    验证：九项均有 FAIL 证据；最终还原后相关测试文件重跑全绿。
- [x] 6.4 父协调者负责的验收关口：在 6.1–6.3 全绿后，由父协调者发起**全新只读**跨模型审查会话（Author ≠ Reviewer，按 `.agents/skills/openspec-verify-change/SKILL.md` 对照本变更 artifacts 与实现差异，结论分 CRITICAL / WARNING / SUGGESTION 或 PASS）；作者只修真实发现，修后仅重跑受影响的快循环检查，是否复审由父协调者决定。验证：审查结论与处置记录附在交付报告中。
- [x] 6.5 汇合点仓库门禁（审查修复完成后运行一次，`.agents/skills/t3lab-dev/references/fork-gates.md`）：`vp run check:changed origin/lmx-lab`、`node fork/scripts/run-twins.mjs origin/lmx-lab`、`vp test run packages/shared/src/forkIdentity.guard.test.ts`、`vp run i18n:check`。本变更不涉及 `apps/desktop` 启动/打包/身份，不触发 DMG 条件门禁；禁止设置 `T3CODE_DESKTOP_UNTRUSTED_BUNDLE=true`。验证：四条命令退出 0。
- [x] 6.6 父协调者负责的真机集成视觉验收（实现者不启动 dev server）：在本 worktree 用 `vp run dev --no-seed`（隔离 `.t3`）、需要回合时用 `Replay (dev)`，OMP/Pi 目录只读采样、不做付费推理；在浅色、深色与 360 px 窄视口检查浏览栏、来源列表、分组、范围切换、同名行第二行身份、参数列身份、焦点与滚动。验证：父协调者附实际截图证据；未执行的组合列入 `Not tried`。
- [x] 6.7 交付报告按 `FORK.md` 输出 `Verified`（实际命令、测试文件数/通过数、视觉证据）、`Broken by hand`（6.3 九项）、`Not tried`（至少：原生 Mobile、`@` 提及菜单、Windows/Linux 桌面、未授权时的本地 DMG 试装、fx 与 OpenCode 真实目录、Pi RPC `get_available_models` 载荷与真实显示名、多环境远程连接）。验证：报告逐项对应真实命令输出，未运行的平台或门禁不得标为通过。

## 7. 本地安装验收

- [x] 7.1 以本分支构建的正式身份应用完成本地覆盖安装、`scripts/smoke-desktop-app.ts` 隔离线程冒烟和桌面启动验收，再同步主规格并归档。验证：新版完整构建与 DMG 校验通过；系统钥匙串授权完成后，隔离线程消息正常渲染、桌面选择器的 All Agents 搜索可用，原版冒烟脚本退出 0，安装版正常启动。

## Workflow follow-up

- 本规划阶段在呈交计划后停止；实现需另行下达 apply 指令。
- 计划基线提交由父协调者负责。PR 创建与合并、OpenSpec 归档、本地 DMG 试装与替换 `/Applications/T3 Lab (Extend).app` 以及其他发布动作，都需要单独取得用户授权。
- 归档前按 `archive.before` 询问是否在 `FORK-LEDGER.md`「分叉改动台账」登记本次长期分叉（会话选择器导航、通用身份消歧与共享来源判定模块）。
- 归档后按 `archive.completed` 复盘 0–2 条教训写入 `LESSONS.md`（无则显式写无新教训），并在合并后回收 worktree。
