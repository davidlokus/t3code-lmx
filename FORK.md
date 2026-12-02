# T3 Lab (Extend) Fork 约定

`davidlokus/t3code-lmx` 是 `pingdotgg/t3code` 的个人 Fork。动手前先读本文件与 [LESSONS.md](LESSONS.md)；与 [AGENTS.md](AGENTS.md) 中的上游规则冲突时，以本文件为准。

## 上游规则覆写

- 上游 [CONTRIBUTING.md](CONTRIBUTING.md) 的特性 PR 限制和 `.github/VOUCHED.td` 准入规则不适用于本 Fork。
- 本 Fork 使用 GitHub 和 `gh`，不用上游的 `source.tanstack.com` 镜像或 `src`。
- 本 Fork 使用 [Fork CI](.github/workflows/fork-ci.yml) 与 [Fork Release](.github/workflows/fork-release.yml)，不用上游 Blacksmith `ci.yml`、官方 `release.yml` 或生产 `T3 Connect`。继承的官方工作流原样保留并在 Actions 页面禁用，不设为必过检查，也不接入官方发布凭据或生产连接服务。
- 本 Fork 接入 OpenSpec（[openspec/config.yaml](openspec/config.yaml)、`openspec/schemas/t3lab-light/`、`.agents/skills/t3lab-dev/` 与 `.agents/skills/openspec-*`）管理 **Fork 自有能力**的规划与归档，覆写上游 [AGENTS.md](AGENTS.md) 中 `Plans and work artifacts` 的禁止提交条款；日常按 `t3lab-dev` 路由分 L0（直通）/ L1（`t3lab-light`）/ L2（`spec-driven`）三档执行，不为上游既有行为编写全量 Spec。
- Effect、Oxlint、测试和性能规范沿用 [AGENTS.md](AGENTS.md)。

## 桌面产品身份与隔离

桌面端已使用下列独立身份，集中配置见 [forkIdentity.ts](packages/shared/src/forkIdentity.ts)，由 [forkIdentity.guard.test.ts](packages/shared/src/forkIdentity.guard.test.ts) 持续守卫。默认不读取或迁移官方桌面应用的 Electron 配置。

| 项目              | 配置                                     |
| ----------------- | ---------------------------------------- |
| 产品名            | `T3 Lab (Extend)`                        |
| Bundle ID         | `com.davidlokus.t3lab`                   |
| 安装版数据目录    | `~/.t3lab`                               |
| Electron userData | 正式版 `t3lab-v2`，开发版 `t3lab-dev`    |
| URL Scheme        | 正式版 `t3lab://`，开发版 `t3lab-dev://` |
| CLI shim          | `t3lab`                                  |
| 默认桌面后端端口  | `3973`                                   |
| Node 编译缓存     | `t3lab` 命名空间                         |
| 官方自动更新源    | 禁用；本地与 Fork DMG 不配置官方更新源   |

## Git、分支、Worktree 与 PR

- `origin` 指向 `davidlokus/t3code-lmx`；`upstream` 指向 `pingdotgg/t3code`，只拉取，push URL 保持 `DISABLE`。禁止推送到 `upstream`；未经明确要求，不向上游开 PR。
- `origin/main` 只镜像 `upstream/main`，只能快进，不带 Fork 提交（受 `protect-main-mirror` Ruleset 保护）。GitHub 的 **Sync fork** 仅在确认目标是 `main` 且能快进时使用。
- `origin/lmx-lab` 是 T3 Lab (Extend) 的默认集成分支（受 `protect-lmx-lab` Ruleset 保护，必过 `Fork checks`，无 admin bypass）。所有 Fork PR 都以它为目标。
- 一需求一独立分支和相邻 worktree（`../t3code-lmx-<topic>`，推荐使用 `node fork/scripts/worktree-task.mjs open|status|close` 统一开仓、巡检与回收），合并后及时回收。禁止多会话共用同一 worktree；提交前核对 `git show --stat HEAD` 仅包含当前需求文件。
- 创建 PR 必须显式传 `gh pr create --repo davidlokus/t3code-lmx --base lmx-lab`；合并 PR 必须锁死审查过的提交：
  - 功能 / 修复 PR：`gh pr merge <n> --repo davidlokus/t3code-lmx --match-head-commit <sha> --squash --delete-branch`
  - 上游同步 PR（`sync/upstream-*`）：`gh pr merge <n> --repo davidlokus/t3code-lmx --match-head-commit <sha> --merge --delete-branch`（**严禁 squash 或 rebase**）
- 严禁访问、改动或复制官方安装版的 `~/.t3/userdata`，包括上游默认 seed 和以它为源的迁移。

## Agent 交付、审查与自进化协议

1. **三段式审计证据**（每个 PR 与关键 Commit 正文必须明写，不可省略）：
   - `Verified`：实际执行了哪些命令、测试文件数/通过数、真机冒烟结果（不写“测试通过”了事）。
   - `Broken by hand`：对于逻辑/缺陷修复，回退或手工破坏守卫后确认新测试真正 `FAIL` 及失败原因（纯文档或配置变更写 `N/A`）。
   - `Not tried`：本次未验证的平台、真实云服务或路径，必须诚实列出，绝不默认当作已通过。
2. **低冲突二开纪律**：
   - 优先新增独立模块、包或 `fork/` 目录下的脚本；需要接入上游代码时只加最小钩子。不顺手重构无关上游代码。
   - 不删改继承的 `.github/workflows/*.yml`（`audit-workflows.mjs` 守卫）；Fork 自动化统一放在 `.github/workflows/fork-*.yml`。
   - 新增、调整或移除长期分叉时，同步更新 `FORK-LEDGER.md` 的「分叉改动台账」。
3. **教训自进化飞轮**：
   - 每次返工、真机拦截到的回归或 CI 故障，事后记入 [LESSONS.md](LESSONS.md)：一条规则一个条目，编号永久不复用；
   - 同一规则的 `Seen`（拦截到违规的不同 PR 数）≥ 2，升级写入本文件硬条款，并尽量下沉为 [forkIdentity.guard.test.ts](packages/shared/src/forkIdentity.guard.test.ts) 或模块回归测试；已升级或有守卫的条目在 LESSONS.md 中缩为存根并写明守卫路径。
4. **Provider 真实载荷先验门禁（升级自 `LESSONS.md #5a`）**：
   - 凡消费或解析外部 Provider CLI 输出、子命令、状态文件或 RPC 载荷，写正则、解析器或测试夹具前必须在隔离环境核对真实二进制/实测输出真值，严禁凭猜测编写匹配模式与 Fixture。
5. **跨包断言复验与持久化缓存版本号防碰撞（升级自 `LESSONS.md #9c / #11c`）**：
   - 共享注册表、Provider 额度/用量元数据、RPC 握手或品牌名的已知跨包测试登记在 `fork/ci-twins.json`，由 `fork/scripts/run-twins.mjs` 按改动选跑；改动未登记的此类源仍须跨包检索并复验下游测试，发现新的源与测试对即补一条规则。
   - Fork 独立递增过的持久化缓存文件版本号（如 `usage-scan-cache-v*.json`）若在上游同步中与上游同号不同槽位碰撞，必须继续递增版本号、将旧版本列入 `LEGACY_*` 清理表，并保留按结构特征识别旧 Fork 缓存的无损迁移路径与回归单测。

## 本地开发与验证门禁

- 主 clone 用 `vp run dev --home-dir "$PWD/.t3" --no-seed`；worktree 用 `vp run dev --no-seed`，自动隔离到自己的 `.t3`。需要数据时使用测试夹具。
- 联调使用 `Replay (dev)`，不消耗真实 provider 额度。
- 推送功能分支前必跑：
  - `vp run check:changed origin/lmx-lab`
  - `node fork/scripts/run-twins.mjs origin/lmx-lab`（跑 `fork/ci-twins.json` 登记的跨包孪生测试）
  - `vp test run packages/shared/src/forkIdentity.guard.test.ts`
  - 改动文案或翻译时补跑 `vp run i18n:check`
- 桌面打包或启动路径改动，必须完整跑通（**禁止设 `T3CODE_DESKTOP_UNTRUSTED_BUNDLE=true`**）：
  - 推荐使用一键脚本：`bash fork/scripts/install-local-mac.sh <version>`（自动串联构建 DMG → `verify-mac-dmg.sh` → 优雅退出旧版并原子替换 `/Applications/T3 Lab (Extend).app` → `smoke-desktop-app.ts` → 启动）；或按顺序手动执行：
  1. `vp run dist:desktop:dmg:arm64`
  2. `bash fork/scripts/verify-mac-dmg.sh release/T3-Lab-Extend-*.dmg`
  3. `node scripts/smoke-desktop-app.ts --executable "/Applications/T3 Lab (Extend).app/Contents/MacOS/T3 Lab (Extend)"`
- 强用户感知的 UI / Provider 改动，优先在功能 worktree 内通过 `install-local-mac.sh` 完成本地真机试装验收（Dogfood Gate），确认无字段/交互缺口后再归档 OpenSpec 并提 PR 合并。

## 自动化发版流程（Tag ≠ Release）

本 Fork 使用独立标签空间 `vX.Y.Z-lab.N`（如 `v0.1.11-lab.1`），与上游 `vX.Y.Z` / `v*-nightly.*` / `v*-preview.*` 永不冲突。

1. **发版前自检（只读门禁）**：
   ```bash
   node fork/scripts/release-preflight.mjs 0.1.11-lab.1
   ```
   自动核对工作区干净、`HEAD` 与 `origin/lmx-lab` 对齐、目标 Tag 未占用、`lmx-lab` 上已有绿色 `Fork CI`、以及 `forkIdentity.guard.test.ts` 通过。
2. **打 Tag 触发自动构建与冒烟**：
   推送 `vX.Y.Z-lab.N` 后，[.github/workflows/fork-release.yml](.github/workflows/fork-release.yml) 在 `macos-26` 上自动执行：Preflight 校验 → 完整打包 Apple Silicon DMG/ZIP → `verify-mac-dmg.sh` 静态核验 → `scripts/smoke-desktop-app.ts` 真机窗口冒烟 → 生成 `SHA256SUMS` → 防乱序比对后发布 GitHub Release（首次可用 `workflow_dispatch` + `dry_run=true` 演练）。
3. **发版完成四要素**（全部满足才算发布成功，纯加测试的 PR 不单独发版）：
   - 目标 commit（或含它的更晚 `lmx-lab` commit）有完整绿灯 `Fork CI`；
   - Tag 在 `origin/lmx-lab` 祖先链上；
   - GitHub Release 存在且齐备 `T3-Lab-Extend-<ver>-arm64.dmg`、`T3-Lab-Extend-<ver>-arm64.zip`、`SHA256SUMS`；
   - `Latest` 标记落在当前最高的 `v*-lab.*` 版本上。

## 上游同步

使用只读预检 + 隔离合并脚本 [fork/scripts/sync-upstream.mjs](fork/scripts/sync-upstream.mjs) 标准化每次上游同步：

1. **只读预检（选定目标点）**：
   ```bash
   node fork/scripts/sync-upstream.mjs [upstream/main 或官方标签，如 v0.1.12-nightly.20261123.5138]
   ```
   核对 `origin`/`upstream` 指向（`upstream` push URL 必须为 `DISABLE`）、确认目标提交在 `upstream/main` 祖先链上且可快进 `origin/main`、检测新增上游 `.github/workflows/*.yml`、并执行无侵入 `git merge-tree` 冲突预测。
2. **快进 `origin/main` 镜像并准备隔离同步 worktree**：
   ```bash
   node fork/scripts/sync-upstream.mjs <target> --prepare --fast-forward-main
   ```
   自动快进 `origin/main` 到目标提交，并从 `origin/lmx-lab` 新建 `sync/upstream-<YYYYMMDD>-<shortsha>` 分支与相邻 worktree，执行 `git merge --no-ff --no-commit <target>`。
3. **解决冲突与必过门禁**（在同步 worktree 内执行）：
   - `pnpm-lock.yaml` 若冲突或自动合并后报 `ERR_PNPM_LOCKFILE_MISSING_DEPENDENCY`（残留旧 patch hash），先执行 `git checkout <target> -- pnpm-lock.yaml` 回到上游版本，再跑 `vp i` 重新对齐 workspace 依赖。
   - 保留 `AGENTS.md` 顶部 `FORK-OVERRIDE` 与所有 `// fork:` 钩子，同步更新 `FORK-LEDGER.md` 的「上游同步基线」表。
   - 必跑：「本地开发与验证门禁」中推送前必跑各项，外加 `vp run i18n:check`；若改动 `apps/desktop/` 或 `forkIdentity.ts`，补跑 `vp test run apps/desktop/scripts/main-process-bundle.test.mjs`。
4. **提 PR、过 `Fork CI` 并以真 Merge Commit 合入**：
   - 提交合并、推送 `sync/upstream-*`、向 `davidlokus/t3code-lmx`（`--base lmx-lab`）开 PR 并等待 `Fork CI` 绿灯（>80 文件或涉及 `vite.config.ts`/`pnpm-lock.yaml` 时 `Fork CI` 自动切分片并行模式并由 `Fork checks` 汇总门禁）。
   - **严禁 `--squash` 或 `rebase`**，必须使用真 merge commit 推进 `merge-base`：
     ```bash
     gh pr merge <n> --repo davidlokus/t3code-lmx --merge --match-head-commit <sha> --delete-branch
     ```
5. **合并后巡检与清理**：
   - 用 `node fork/scripts/audit-workflows.mjs --check-api` 巡检，手动禁用所有处于 `active` 状态的继承上游 workflow（仅保留 `Fork CI` 与 `Fork Release`）；继承 workflow 被改动或处于 `active` 时，`Fork CI` 的 `plan` 作业经该脚本失败。
   - 主目录快进 `main` 与 `lmx-lab`、执行 `vp i --frozen-lockfile`，并用 `git worktree remove` 回收同步 worktree。

## 台账

- 上游同步基线表与分叉改动台账统一存放在 [FORK-LEDGER.md](FORK-LEDGER.md)；该文件刻意不由 `CLAUDE.md` 导入，不进入 Agent 上下文，需要查阅上游同步或长期分叉历史时再读。
- 每次完成上游同步，以及新增、调整或移除长期分叉时，同步更新该文件中的对应表格。
