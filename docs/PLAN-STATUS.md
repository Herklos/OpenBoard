# Plan status

Each row is one piece of the plan. The SHA is the merge commit on `main`, or the last commit of the lot when the lot was a fast-forward. Verdicts name a test or a spike in this repository. A real model, a real phone and a real second machine were not used (`docs/DESIGN.md`).

| Item | Lot | Merge SHA | Verdict |
| --- | --- | --- | --- |
| Release prep for 0.2.0: snapshot rule, ordering, changelog, no tag | OB22 | `ob22-release-prep` | not merged. This branch. Verified by `test/docs.test.ts` and `test/release.test.ts`. `package.json` stays 0.1.0. |
| `openboard stats`, lock-free journal read; `parallel` profile documented, off by default | OB24a | `739b967` | verified by `test/stats.test.ts`. Merged (PR #21). |
| `owner_notes` on `board_get` and `board_claim`, read from the journal; snapshot format stays 4 | OB24b | `37af08a` | verified by `test/owner-notes.test.ts`. Merged (PR #22). |
| `review_notes` on `board_get` and `board_claim` return the last five validator rejections, including loop exhaustion | — | `a5eb5a6` | verified by `test/owner-notes.test.ts`. Merged (PR #67). |
| `openboard signal` files deduplicated ops incidents from configured local sources | I-9, G-4, V-2 | `8de70c8` | verified by `test/ops.test.ts`, `test/inbox.test.ts` and `test/config.test.ts`. Merged (PR #74). |
| Runner enabled by default unless `runner.enabled: false` | — | `e9f9904` | verified by `test/runner.test.ts` and `test/doctor-fix.test.ts`. Merged (PR #77). |
| Doctor warns about runner triggers and repairs the legacy default | — | `ebc22b8` | verified by `test/doctor-fix.test.ts`. Merged (PR #78). |
| Live board config, workflow and domain reload with journal notices | — | `0c7b653` | verified by `test/config-watch.test.ts`, `test/owner-plugin.test.ts` and `test/up-log.test.ts`. Merged (PR #80). |
| Actionable runner failures and live claim and session activity | — | `5226f84` | verified by `test/runner.test.ts` and `test/up-log.test.ts`. Merged (PR #81). |
| Immediate runner completion with a short streaming grace for inconclusive waits | — | `5226f84` | verified by `test/runner.test.ts`. Merged (PR #81). |
| Idle runner explanations and doctor runtime repairs | — | `128722c` | verified by `test/up-log.test.ts` and `test/doctor-fix.test.ts`. Merged (PR #82). |
| Doctor warns when global runner limits override configured class limits | — | `128722c` | verified by `test/doctor-fix.test.ts`. Merged (PR #82). |
| New boards use class runner limits and doctor removes legacy global overrides | — | `128722c` | verified by `test/doctor-fix.test.ts`. Merged (PR #82). |
| Role verification with Git and tests, and doctor checks for stored opencode credentials | — | `128722c` | verified by `test/docs.test.ts` and `test/cli.test.ts`. Merged (PR #82). |
| Opencode session export and model reload hints, config recovery notices, and shell guidance for domain agents | — | pending merge | verified on this branch by `test/up-log.test.ts`, `test/config-watch.test.ts`, `test/owner-plugin.test.ts` and `test/docs.test.ts`. |
| Approval lines, verify evidence, an ignored journal, held reasons, HTTP cause status and the retry pulse | — | pending merge | verified on this branch by `test/cli.test.ts`, `test/up-log.test.ts`, `test/runner.test.ts` and `test/worktree.test.ts`. |
| `openboard stop`, `doctor --fix` holder message and `openboard up` cleanup on SIGHUP, crashes and killed parents | — | pending merge | verified on this branch by `test/stop.test.ts`, `test/up.test.ts` and `test/domain-alias.test.ts`. |
| A provider login failure ends the session at once, pauses only that provider's roles, and `openboard login` resumes them | — | pending merge | verified on this branch by `test/runner.test.ts` and `test/login.test.ts`. |
| Opt-in runner signals file an ops incident after repeated failures for the same role and cause | — | `cf85bfd` | verified by `test/runner.test.ts` and `test/ops.test.ts`. Merged (PR #68). |
| `openboard stats --until` adds an inclusive upper bound and reports per-role `rejections` and median lease `cycleMs` | — | `2bee2c5` | verified by `test/stats.test.ts`. Merged (PR #69). |
| `openboard stats` counts owner filings and approvals by owner or policy, grouped by record kind | E-3, P-4 | `6335564` | verified by `test/stats.test.ts`. Merged (PR #75). |
| Two repositories on one opencode server, with independent runners and journals | P-3 | `19fcd8c` | verified by `spikes/tests/t31_two_repos.mjs` on Linux with opencode 2.5.0. Merged (PR #72). |
| Web copy in English, phone tab bar, both color schemes | OB14c | `b230795` | verified by `test/web_tokens.test.ts` and `test/web_browser.test.ts`. Merged (PR #20). |
| A card waits until each dependency worktree branch is in its base | OB24.0 | `be591fe` | verified by `test/dependent-base.test.ts`. The squash and rebase note is `97e49b6`. Merged (PR #19). |
| Two parallel builders complete independent tasks in separate worktrees | E-2, P-3 | `f94fe34` | verified by `spikes/tests/t30_parallel_builders.mjs` on Linux with opencode 2.5.0. Merged (PR #71). |
| One `.board` in the main checkout, one worktree and branch per card | OB19 | `73f0727` | verified by `test/worktree.test.ts` and `spikes/tests/t29_worktree_card.mjs`. Merged (PR #17). |
| Engine, tools, guards, plugin glue, scripted spikes | OB1 | `3f3b62f` | verified by `test/board.test.ts` and `spikes/tests/t0_e2e.mjs`. `3f3b62f` is the last commit of the lot (known limits after the OB1 review). There is no merge commit. |
| Packaging, `init`, read-only CLI | OB2 | `6c2c17b` | verified by `test/install.test.ts`, `test/build.test.ts` and `test/cli.test.ts`. `6c2c17b` is the last commit of that series. |
| Live evidence and bypass spikes kept with the tree | OB2b | `0ae6e4c` | verified by `spikes/tests/t4_bypass.mjs` and `spikes/tests/t23_guards.mjs`. |
| Seatbelt, the journal lock, two servers on one board | OB8 | `6b8a715` | verified by `test/lock.test.ts`, `test/sandbox.test.ts` and `spikes/tests/t12_seatbelt.mjs` (Mac) and `spikes/tests/t13_two_servers.mjs`. OB8 was a fast-forward: `6b8a715` is the last commit of the lot, not a merge commit. |
| Relative or empty `XDG_*_HOME` falls back to the HOME default | OB8b | `e645f00` | verified by `test/sandbox.test.ts`. |
| Links, tags, project-management kinds and guards | OB4 | `3aac5f5` | verified by `test/projects.test.ts`, `test/links.test.ts`, `test/tags.test.ts` and `test/guards.test.ts`. |
| Domains, `board_file` domain argument | OB3 | `328b72f` | verified by `test/domain.test.ts` and `spikes/tests/t15_domains.mjs`. |
| Link permission uses the source kind; empty release refused | OB4b | `2de7379` | verified by `test/links.test.ts` and `spikes/tests/t14_pm_tools.mjs`. |
| Readable projections and snapshot format 2 | OB5 | `6e8d534` | verified by `test/projections.test.ts` and `spikes/tests/t16_projections.mjs`. |
| Bounded runner, off by default, refuses sandbox off | OB6 | `60eae91` | verified by `test/runner.test.ts` and `spikes/tests/t17_runner.mjs`. |
| TUI client and push | OB7 | `a487336` | verified by `test/clients.test.ts`, `test/push.test.ts` and `spikes/tests/t18_clients_push.mjs` on loopback. A real phone and the desktop GUI are not verified. |
| Docs, threat model, review checklist, version 0.1.0, local release archive | OB9 | `ob9-docs-release` | verified for these files by `test/release.test.ts`. No first-parent merge commit on `main` names this lot. A public release is not verified: `scripts/release.sh` does not tag or upload. |
| First-run corrections (owner files any kind, README flow, doctor families, init creates the directory) | OB10 | `ob10-first-run` | verified by `test/board.test.ts`, `test/readme-flow.test.ts`, `test/cli.test.ts`, `test/owner-plugin.test.ts` and `conformance/owner-files-any-kind.json` (33 scenarios). A1 fixed. B1 B2 B3 documented and verified by those tests. B4 runner note documented. C1–C6 fixed except the permission dialog, which is documented (`README.md`). D doctor, list, show, init count, domain list and mockllm fixed. E harness bound fixed in `spikes/lib/h.mjs`; the 2.4.6 eight-minute stall is not verified. Same-family claim refusal was not implemented. |
| Harness and test fixes on the base of this branch | — | `97b095a` | verified as the first-parent tip the branch starts from: client path printing and the spike `call()` prompt (`spikes/lib/h.mjs`). |
| Runner starts from config, names the cause, backs off and resumes | OB11 | `a89a189` | verified by `test/runner.test.ts`, `test/lock.test.ts` and `spikes/tests/t17_runner.mjs` plus `spikes/tests/t19_runner_failures.mjs` on opencode 2.5.0. A runner session on another model fails as `model_mismatch`. The lock message names the holding process. No auto-approval. The TUI and the desktop are OB12. |
| Approved spec becomes tasks without a hand-filed T-1 | OB20 | `625661a` | verified by `test/spec-tasks.test.ts`, `test/readme-flow.test.ts`, `conformance/split-tasks.json` (35 scenarios) and `spikes/tests/t24_spec_to_tasks.mjs` on opencode 2.5.0. `doctor` warns when `spec-change` has no `planner.split_tasks`. No auto-approval. |
| Runner robustness: one executor, idle and limit, permission pending, triggers | OB11c | `c181f4a` | verified by `test/runner.test.ts`, `scripts/gate.sh` and `spikes/tests/t17_runner.mjs` plus `spikes/tests/t19_runner_failures.mjs` on opencode 2.5.0. No new version and no tag. |
| Shared board views, `openboard board`, read-only `view` and `status` RPC | OB13 | `28f9b69` | verified by `test/views.test.ts` for the JSON and the text render. Web and GUI drawing of these views is not verified. The TUI drawing is OB15. |
| Unattended sandbox: hidden credential reads, runner shell under that sandbox, visible refusals, Seatbelt does not grant `/bin/ps` | OB21 | `660ba13` | verified by `test/sandbox.test.ts`, `test/runner.test.ts`, `test/lock.test.ts`, `test/owner-plugin.test.ts` and `scripts/gate.sh`. Seatbelt on this Mac. No new version and no tag. The wrapper does not embed denied paths. The `evaluate` hook cannot show the original command or set `save` (`docs/THREAT_MODEL.md`). |
| Visible status without a client plugin, opencode 2.5.1, 2.5.0 and 2.4.6 | OB12 | `de41767` | verified by `test/notify.test.ts`, `test/visible.test.ts`, `test/cli.test.ts` and `spikes/tests/t20_visible.mjs`. The chosen surface is one session title (`src/notify.ts`), built from `status()`. `session.create({ title })` and `session.update` did not call the mock on 2.5.0 or 2.5.1. A message in the session did. `/board` and `/runner` are owner commands and do call a model. `doctor` warns on an unverified opencode and does not fail for that. The TUI and the desktop were not opened in this lot. On 2.5.1, `spikes/evidence/t1_claim_race-2.5.1.json`, `t5_crash_restart-2.5.1.json` and `t10_shell_rules-2.5.1.json` are PASS. `t17_runner-2.5.1.json` is PASS with `blocked: true`. `t18_clients_push-2.5.1.json` is PASS after OB15 (the plugin loads and reads `view`). The earlier run in this lot had no TTY. `t18_clients_push-2.5.0.json` is PASS with `tuiLoaded: true` and comes from another environment (`/tmp/openboard-spikes-ob7`). No version bump and no tag. |
| Send a parked record back to the worker with a note | OB23 | `e2a6b82` | verified by `test/requeue.test.ts`, `test/owner-plugin.test.ts` and `conformance/owner-requeue.json` (36 scenarios). No new version and no tag. `openboard requeue` is OB18. |
| TUI views in the opencode client | OB15 | `d716289` | verified by `test/tui-plugin.test.ts`, `test/clients.test.ts`, `npm run typecheck` and `spikes/tests/t18_clients_push.mjs` on 2.5.1 (plugin loaded, `view` read). Screen paint and key handling are not verified (`docs/TUI_NOTES.md`). No version bump and no tag. Web and the desktop GUI are not verified. |
| Read-only web page, token, snapshot then SSE | OB14 | `ba95235` | verified by `test/web.test.ts` and `scripts/gate.sh` for the HTTP rules, the stream and the pure render. A browser and a phone were not opened (not verified). No new version and no tag. |
| Web page hierarchy, empty states, status copy, stale dist warning | OB14b | `dec959e` | verified by `test/web_states.test.ts`, `test/web_tokens.test.ts` and `test/web_next_tokens.test.ts` for empty states, status copy, CSS contrast and touch rules, and by `src/stamp.ts` for the stale `dist/` check. Headless Chrome captures were seen at 390, 820 and 1280 (`scripts/web-shots.mjs`). Not seen: a real phone, a tunnel, the journal-stopped banner after stopping opencode, and the keyboard in a real browser. No new version and no tag. |
| Lazy lock, reader takeover, one approval form per record. Addendum: a new writer releases leases claimed by an earlier server (`lease_released`, `server_restart`) and leaves an ambiguous claim until expiry | OB17 | `e210b6a` | verified by `test/presence.test.ts` (injected clock, two readers, demotion, close during the passage, lazy lock, forms, a real second process after `SIGKILL`, and the orphan lease released on that takeover). `spikes/tests/t17_runner.mjs` and `spikes/tests/t19_runner_failures.mjs` are PASS on opencode 2.5.0 on this head. t19 now scripts the provider errors for the builder with `runner.triggers`, because since OB20 the planner `split_tasks` session took the first scripted error. `spikes/tests/t25_lock_takeover.mjs` is PASS on opencode 2.5.0 on this Mac: after `SIGKILL`, the second server released the lease in 1206 ms without a location reload. The 60-minute unload was not measured. No new version and no tag. |
| Inbox for file, approve, reject, requeue, start and runner stop/resume without a model | OB18 | `3a98db2` | verified by `test/inbox.test.ts` and `spikes/tests/t26_inbox.mjs` on opencode 2.5.0 when that spike has been run. Merged (PR #15). No new version and no tag. |
| Desktop panel of the shared views, phone path is the web page | OB16 | `f5bc792` | verified by `test/clients.test.ts` (shared `VIEW_MENU` / `COLUMN_LABELS`, `doctor` desktop plugin line), `test/web_browser.test.ts` (Node `vm`, and headless Chrome when it is installed) and `spikes/tests/t28_desktop_surfaces.mjs` (types of `@opencode/plugin` 2.5.0, no app). The OpenCode Desktop screen was not opened. not verified on a phone. The surface table (proof and what was not seen) is in `docs/DESKTOP_NOTES.md`. No new version and no tag. |

## Suite stability (OB22, A1)

`sh scripts/gate.sh` was run 15 times in a row on the Mac mini at `57f5f64`, in a fresh clone with a temporary HOME: 10 runs without added load, then 5 with two `yes > /dev/null` burners. Other lots were running on the same machine, so the first 10 were not idle (load average 4.6 to 17.8). All 15 exited 0, with `gate: 0 quarantined`.

Failures out of 15, with the message seen before the fix:

- `test/web_browser.test.ts` headless Chrome loads Needs me: 0 (was 2 of 2 first runs under load). Before: `href=about:blank h1=""`. Fix: Chrome starts on `about:blank` and is navigated by CDP; state waits capped at 30 s.
- `test/web.test.ts` SSE `changed` after `prepareSwap`: 0 (was 1 under full `npm test`). Before: `event: changed` missing, then `ECONNRESET`. Fix: ceiling 30 s from a named constant.
- `test/web.test.ts` web stops on SIGTERM: 0 (was 1 under load). Before: exit `null`. Fix: `openboard web` installs its signal handlers before printing the URL.
- `test/build.test.ts` deterministic build: 0 (was 1 under parallel tests). Before: `git_dirty` true then false. Fix: `git_dirty` checked as a boolean, then ignored in the compare.
- lock acquire under load (`8 processes race for a free lock`): 0 (was 1 under load). Before: `board_locked` on a free lock. Fix: `acquireLock` tries once before the 2 s budget applies (`test/lock.test.ts`).

No test is quarantined.

## Non-goals

These are outside the product. None of them was verified, because they were not built as a goal.

| Item | Lot | Merge SHA | Verdict |
| --- | --- | --- | --- |
| Option C (several machines on one board, workers calling a host) | non-goal | — | not verified. `docs/DESIGN.md` (Multi-machine) says HBoard is the better base if this is needed. |
| S1 (paid models, measuring how often an agent breaks a rule) | non-goal | — | not verified. `spikes/REPORT.md` records S1 as BLOCKED: free no-key models hit a free usage limit, and no verifier run completed, so the rule-break rate was not measured. |
| real phone (apps, push delivery, form rendering on a device) | non-goal | — | not verified. `spikes/tests/t6_phone_form.mjs` and `spikes/tests/t18_clients_push.mjs` use a local stand-in. |
| desktop GUI (OpenCode Desktop) | non-goal | — | not verified in the app. `clients/gui/` typechecks, registers a side panel, and was not run on a desktop (`docs/DESKTOP_NOTES.md`). |
| a real model (unscripted agent behaviour) | non-goal | — | not verified. Spikes use the mock in `spikes/lib/mockllm.mjs`. |
