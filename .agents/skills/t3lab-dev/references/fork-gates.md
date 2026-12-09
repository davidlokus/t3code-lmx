# Fork Lifecycle Hooks & Verification Gates

Natively wired into OpenSpec v2.3.0+ lifecycle actions in [openspec/config.yaml](../../../../openspec/config.yaml) for L1/L2 flows (`openspec lifecycle actions`), and followed directly by `t3lab-dev` for L0 changes (`auto` = follow without asking; `suggest` = offer and follow only if the user accepts). Authoritative policy remains [FORK.md](../../../../FORK.md) and [LESSONS.md](../../../../LESSONS.md).

## Lifecycle hooks

| Hook                       | Mode      | Action                                                                                                                                                                                                                                                                                                                           |
| -------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `change.apply.before`      | `auto`    | Confirm dedicated branch + adjacent worktree (`../t3code-lmx-<topic>`, prefer `node fork/scripts/worktree-task.mjs open <topic>`), never directly on `lmx-lab` or `main`. Verify live `~/.t3/userdata` will not be touched.                                                                                                      |
| `change.apply.completed`   | `auto`    | Run the matching verification gates below (fast loop first, then the Pre-Review / Pre-Push heavy gate once) and report three-part evidence: `Verified`, `Broken by hand` (or `N/A` for pure docs/config), and `Not tried`.                                                                                                       |
| `change.archive.before`    | `suggest` | If the change adds, modifies, or removes a long-lived Fork divergence, update the 「分叉改动台账」 table in `FORK-LEDGER.md` (for parallel Wave PRs, defer until pre-merge rebase or the Wave closeout PR).                                                                                                                      |
| `change.archive.completed` | `auto`    | Explicitly audit whether rework, real-app regressions, or CI failures from this change produced 0–2 new lessons for `LESSONS.md` (state `No new lessons` when there are none). Promote repeated issues ≥ 2 to `FORK.md` + guard test. After merge, reclaim the worktree via `node fork/scripts/worktree-task.mjs close <topic>`. |

## Verification cadence (Fast Loop → Heavy Gate)

1. **Fast iteration loop** (3–8s per fix): run `vp run --filter <touched-pkg> typecheck` and `vp test run <touched-tests>` until green. Never re-run full `check:changed` on every single typo fix.
2. **Pre-Review / Pre-Push heavy gate** (run once after the fast loop is green; the single source every other document refers to):
   - `vp run check:changed origin/lmx-lab`
   - `node fork/scripts/run-twins.mjs origin/lmx-lab`: runs the cross-package twin tests that `fork/ci-twins.json` maps to the changed sources (`check:changed` only runs tests beside changed files); exits 0 at once when no rule matches.
   - `vp test run packages/shared/src/forkIdentity.guard.test.ts`
   - When UI copy or translations change: `vp run i18n:check`
   - If a local macOS run hits a known upstream macOS-only test quirk (e.g. `ChatView.browser.test.tsx` or `UsageService.test.ts` `/var` vs `/private/var`), check `LESSONS.md` #8c instead of modifying unrelated upstream test harnesses; rely on Ubuntu `Fork CI` for final proof.

## Dogfood-first gate (UI & Provider experience changes)

For user-facing UI or Provider changes where live feel matters (e.g. Sidebar, HUD, `/usage`, `omp` runtime behavior):

- Prefer building and locally overwrite-installing `/Applications/T3 Lab (Extend).app` **from the feature worktree first** via:
  ```bash
  bash fork/scripts/install-local-mac.sh <version>
  ```
- **Wave-level grouping for multi-PR Epics**: do NOT rebuild a full macOS DMG for every pure-backend or intermediate adapter PR; aggregate live DMG Dogfood at **Wave closeout** (after the UI or end-to-end milestone in that Wave lands).
- Let the user verify on real sessions, fix any real-world data gaps in the same branch, and only then archive OpenSpec, open the Fork PR, pass `Fork CI`, and squash-merge to `lmx-lab`.

## Conditional gates & PR commands

Run each of these when its condition holds, in addition to the Pre-Review / Pre-Push heavy gate under Verification cadence above.

- **When desktop startup, identity, packaging, or `apps/desktop/vite.config.ts` changes** (never set `T3CODE_DESKTOP_UNTRUSTED_BUNDLE=true`):
  - Run `bash fork/scripts/install-local-mac.sh <version>` (or run the 3 steps manually: `vp run dist:desktop:dmg:arm64` → `bash fork/scripts/verify-mac-dmg.sh release/T3-Lab-Extend-*.dmg` → `node scripts/smoke-desktop-app.ts --executable "/Applications/T3 Lab (Extend).app/Contents/MacOS/T3 Lab (Extend)"`).
- **When creating or merging PRs** (only when explicitly requested by the user):
  - Create: `gh pr create --repo davidlokus/t3code-lmx --base lmx-lab`
  - Merge feature PR: `gh pr merge <n> --repo davidlokus/t3code-lmx --match-head-commit <sha> --squash --delete-branch`
  - Merge upstream sync PR: `gh pr merge <n> --repo davidlokus/t3code-lmx --match-head-commit <sha> --merge --delete-branch`
