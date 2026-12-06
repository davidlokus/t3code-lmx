# Tasks: `tool-call-ui-polish`

## 1. 数据与投影层（OMP 投影 + 行号剥离 + OpenViking 解析器）

- [x] 1.1 在 `packages/shared/src/ompUri.ts` 中将 `openviking_*` 工具名纳入 `memory` 语义分类，并补充 `packages/shared/src/ompUri.test.ts` 单测（验证：`vp test run packages/shared/src/ompUri.test.ts`）
- [x] 1.2 在 `packages/client-runtime/src/work-log/itemDetail.ts` 的 `fileReadExcerpt` 中支持剥离 OMP/Pi `read` 的可选首行 `[path#HASH]`、`N:` 行号前缀与尾行 `[Showing lines ... Use :X- to continue...]` 提示，保留非编号文件原样，并补充 `packages/client-runtime/src/work-log/itemDetail.test.ts` 单测（验证：`vp test run packages/client-runtime/src/work-log/itemDetail.test.ts`）
- [x] 1.3 在 `packages/provider-omp/src/server/toolProjection.ts` 中对 `details.toolCommands` 全为 `openviking_*` 的 `bash` 调用投影为 `dynamic_tool`（携带 `structuredContent.openviking`），混合普通命令与普通 `bash` 保持 `PASS_THROUGH`，并补充 `packages/provider-omp/src/server/toolProjection.test.ts` 单测与回放孪生测试（验证：`vp test run packages/provider-omp/src/server/toolProjection.test.ts apps/server/src/orchestration-v2/testkit/OmpReplayFixtures.integration.test.ts`）
- [x] 1.4 新增 `apps/web/src/fork/timeline/openvikingPayloads.ts` 与 `openvikingPayloads.test.ts`：防御性解析 OMP 结构化载荷、MCP `dynamic_tool` 与历史 `command_execution`（覆盖 `read`、`find`/`search`、`rule_search`、`remember`、多命令 batch、`mode: "help"`、`URI guard` 分离与 `{{ov_privacy:...}}` 识别）（验证：`vp test run apps/web/src/fork/timeline/openvikingPayloads.test.ts`）

## 2. 通用工具展示卡片与工作组层级 UI

- [x] 2.1 新增 `apps/web/src/fork/timeline/ToolDetailCard.tsx` 与 `ToolDetailCard.browser.test.tsx`：实现一体化分段工具卡片壳（`COMMAND`/`INPUT`/`QUERY` + `OUTPUT`/`RESULTS` 分区眉标、紧凑 KV 参数表、一键 Copy、失败态轻底色、限高滚动、无缝嵌入流式 `CommandOutputPanel`）（验证：`vp test run apps/web/src/fork/timeline/ToolDetailCard.browser.test.tsx`）
- [x] 2.2 在 `apps/web/src/components/chat/WorkLog.tsx`、`TimelineWorkGroupRows.tsx`、`TimelineWorkEntryRow.tsx`、`V2ItemInspector.tsx` 中接入最小 `// fork:` 挂钩：工作组左轨缩进、展开面板对齐文本轴、可展开行轻 hover 态、单行动词/目标分层与 `ToolDetailCard` 接入（验证：`vp test run apps/web/src/components/chat/MessagesTimeline.browser.test.tsx`）
- [x] 2.3 统一 `apps/web/src/components/chat/FileToolResult.tsx` 与 `FileReadResult.tsx` 表面令牌、补充顶栏 Copy 按钮，并在 `useFileReadHighlighting.ts` 中为 `git://` 等 Markdown 虚拟 URI 识别高亮语言（验证：`vp test run apps/web/src/components/chat/FileReadResult.browser.test.tsx` 或相关测试）

## 3. OpenViking 专属卡片 UI 与 10 语言 i18n

- [x] 3.1 新增 `apps/web/src/fork/timeline/OpenVikingToolCard.tsx` 与 `OpenVikingToolCard.browser.test.tsx`：实现 `read`（Markdown 分段 + URI 短胶囊）、`find`/`search`（相关度徽标 + 结构化命中列表）、`rule_search`（折叠英文协议样板 + 规则条目）、`remember`（直出记忆正文 + 回执）卡片，以及 `URI guard` 折叠条、隐私占位符胶囊、`Raw` 切换与 Fail-open 降级（验证：`vp test run apps/web/src/fork/timeline/OpenVikingToolCard.browser.test.tsx`）
- [x] 3.2 在 `TimelineWorkEntryRow.tsx` 与 `V2ItemInspector.tsx` 接入 OpenViking 折叠行语义标签/短胶囊与 `OpenVikingToolCard` 展开渲染（同时覆盖新会话 `dynamic_tool` 与历史 `command_execution`）（验证：`vp test run apps/web/src/fork/timeline/OpenVikingToolCard.browser.test.tsx`）
- [x] 3.3 运行 `vp run i18n:generate` 并补齐 `apps/web/src/i18n/translations/*.json` 全部 10 个语言文件翻译，通过 `vp run i18n:check`

## 4. Verification & Fork Closeout

- [x] 4.1 局部快速验证：`vp fmt --check`、`vp lint`、`vp run --filter @t3tools/shared --filter @t3tools/client-runtime --filter @t3tools/provider-omp --filter @t3tools/web typecheck` 与新增/受影响单测全部通过
- [x] 4.2 异构只读跨模型 Review（Author ≠ Reviewer）：由独立只读会话按 `git diff <plan-sha>` 审计并修复所有真实发现项
- [x] 4.3 运行推送前重门禁：`vp run check:changed origin/lmx-lab`、`node fork/scripts/run-twins.mjs origin/lmx-lab`、`vp test run packages/shared/src/forkIdentity.guard.test.ts`、`vp run i18n:check`、`vp run knip:check` 全部通过
- [x] 4.4 执行 `Broken by hand` 手工证伪（至少覆盖 `fileReadExcerpt` 行号剥离与 OpenViking 投影/解析守卫），汇总三段式审计证据（`Verified` / `Broken by hand` / `Not tried`）并回报用户确认是否进行真机 Dogfood 试装与归档/提 PR
