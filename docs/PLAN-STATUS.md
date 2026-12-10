# Plan status

Each row is one piece of the plan. The SHA is the merge commit on `main`, or the last commit of the lot when the lot was a fast-forward. Verdicts name a test or a spike in this repository. A real model, a real phone and a real second machine were not used (`docs/DESIGN.md`).

| Item | Lot | Merge SHA | Verdict |
| --- | --- | --- | --- |
| Engine, tools, guards, plugin glue, scripted spikes | OB1 | `3f3b62f` | verified by `test/board.test.ts` and `spikes/tests/t0_e2e.mjs`. `3f3b62f` is the last commit of the lot (known limits after the OB1 review). There is no merge commit. |
| Packaging, `init`, read-only CLI | OB2 | `6c2c17b` | verified by `test/install.test.ts`, `test/build.test.ts` and `test/cli.test.ts`. `6c2c17b` is the last commit of that series. |
| Live evidence and bypass spikes kept with the tree | OB2b | `0ae6e4c` | verified by `spikes/tests/t4_bypass.mjs` and `spikes/tests/t23_guards.mjs`. |
| Seatbelt, the journal lock, two servers on one board | OB8 | `6b8a715` | verified by `test/lock.test.ts`, `test/sandbox.test.ts` and `spikes/tests/t12_seatbelt.mjs` (Mac) and `spikes/tests/t13_two_servers.mjs`. OB8 was a fast-forward: `6b8a715` is the last commit of the lot, not a merge commit. |
| Relative or empty `XDG_*_HOME` falls back to the HOME default | OB8b | `e645f00` | verified by `test/sandbox.test.ts`. |
| Links, tags, project-management kinds and guards | OB4 | `3aac5f5` | verified by `test/pm.test.ts`, `test/links.test.ts`, `test/tags.test.ts` and `test/guards.test.ts`. |
| Domains, `board_file` domain argument | OB3 | `328b72f` | verified by `test/domain.test.ts` and `spikes/tests/t15_domains.mjs`. |
| Link permission uses the source kind; empty release refused | OB4b | `2de7379` | verified by `test/links.test.ts` and `spikes/tests/t14_pm_tools.mjs`. |
| Readable projections and snapshot format 2 | OB5 | `6e8d534` | verified by `test/projections.test.ts` and `spikes/tests/t16_projections.mjs`. |
| Bounded runner, off by default, refuses sandbox off | OB6 | `60eae91` | verified by `test/runner.test.ts` and `spikes/tests/t17_runner.mjs`. |
| TUI client and push | OB7 | `a487336` | verified by `test/clients.test.ts`, `test/push.test.ts` and `spikes/tests/t18_clients_push.mjs` on loopback. A real phone and the desktop GUI are not verified. |
| Docs, threat model, review checklist, version 0.1.0, local release archive | OB9 | `ob9-docs-release` | verified for these files by `test/release.test.ts`. The SHA stays `ob9-docs-release` until the branch is merged. A public release is not verified: `scripts/release.sh` does not tag or upload. |
| First-run corrections (owner files any kind, README flow, doctor families, init creates the directory) | OB10 | `ob10-first-run` | verified by `test/board.test.ts`, `test/readme-flow.test.ts`, `test/cli.test.ts`, `test/owner-plugin.test.ts` and `conformance/owner-files-any-kind.json` (33 scenarios). A1 corrigé. B1 B2 B3 documenté and verified by those tests. B4 runner note documenté. C1–C6 corrigé except the permission dialog, which is documenté (`README.md`). D doctor, list, show, init count, domain list and mockllm corrigé. E harness bound corrigé in `spikes/lib/h.mjs`; the 2.4.6 eight-minute stall is not verified. Same-family claim refusal was not implemented. |
| Harness and test fixes on the base of this branch | — | `97b095a` | verified as the first-parent tip the branch starts from: client path printing and the spike `call()` prompt (`spikes/lib/h.mjs`). |
| Runner starts from config, names the cause, backs off and resumes | OB11 | `ob11-runner-auto` | verified by `test/runner.test.ts`, `test/lock.test.ts` and `spikes/tests/t17_runner.mjs` plus `spikes/tests/t19_runner_failures.mjs` on opencode 2.5.0. A runner session on another model fails as `model_mismatch`. The lock message names the holding process. No auto-approval. The TUI and the desktop are OB12. |
| Approved spec becomes tasks without a hand-filed T-1 | OB20 | `ob20-spec-to-tasks` | verified by `test/spec-tasks.test.ts`, `test/readme-flow.test.ts`, `conformance/split-tasks.json` (35 scenarios) and `spikes/tests/t24_spec_to_tasks.mjs` on opencode 2.5.0. `doctor` warns when `spec-change` has no `planner.split_tasks`. No auto-approval. |
| Runner robustness: one executor, idle and limit, permission pending, triggers | OB11c | `ob11c-runner-robustness` | verified by `test/runner.test.ts`, `scripts/gate.sh` and `spikes/tests/t17_runner.mjs` plus `spikes/tests/t19_runner_failures.mjs` on opencode 2.5.0. No new version and no tag. |
| Shared board views, `openboard board`, read-only `view` and `status` RPC | OB13 | `ob13-board-views` | verified by `test/views.test.ts` for the JSON and the text render. Web, TUI and GUI drawing of these views is not verified. |
| Unattended sandbox: hidden credential reads, runner shell under that sandbox, visible refusals, Seatbelt does not grant `/bin/ps` | OB21 | `ob21-unattended-sandbox` | verified by `test/sandbox.test.ts`, `test/runner.test.ts`, `test/lock.test.ts`, `test/owner-plugin.test.ts` and `scripts/gate.sh`. Seatbelt on this Mac. No new version and no tag. The wrapper does not embed denied paths. The `evaluate` hook cannot show the original command or set `save` (`docs/THREAT_MODEL.md`). |
| Visible status without a client plugin, opencode 2.5.1, 2.5.0 and 2.4.6 | OB12 | `ob12-visible` | verified by `test/notify.test.ts`, `test/visible.test.ts`, `test/cli.test.ts` and `spikes/tests/t20_visible.mjs`. The chosen surface is one session title (`src/notify.ts`), built from `status()`. `session.create({ title })` and `session.update` did not call the mock on 2.5.0 or 2.5.1. A message in the session did. `/board` and `/runner` are owner commands and do call a model. `doctor` warns on an unverified opencode and does not fail for that. The TUI and the desktop were not opened. On 2.5.1, `spikes/evidence/t1_claim_race-2.5.1.json`, `t5_crash_restart-2.5.1.json` and `t10_shell_rules-2.5.1.json` are PASS. `t17_runner-2.5.1.json` is PASS with `blocked: true`. `t18_clients_push-2.5.1.json` is FAIL: the form approved and the push was delivered, and the TUI half is empty here (`tuiLoaded` false, no TTY). `t18_clients_push-2.5.0.json` is PASS with `tuiLoaded: true` and comes from another environment (`/tmp/openboard-spikes-ob7`). No version bump and no tag. |
| Send a parked record back to the worker with a note | OB23 | `ob23-requeue` | verified by `test/requeue.test.ts`, `test/owner-plugin.test.ts` and `conformance/owner-requeue.json` (36 scenarios). No new version and no tag. `openboard requeue` is OB18. |
| Read-only web page, token, snapshot then SSE | OB14 | `ob14-web-view` | verified by `test/web.test.ts` and `scripts/gate.sh` for the HTTP rules, the stream and the pure render. A browser and a phone were not opened (not verified). No new version and no tag. |

## Non-goals

These are outside the product. None of them was verified, because they were not built as a goal.

| Item | Lot | Merge SHA | Verdict |
| --- | --- | --- | --- |
| Option C (several machines on one board, workers calling a host) | non-goal | — | not verified. `docs/DESIGN.md` (Multi-machine) says HBoard is the better base if this is needed. |
| S1 (paid models, measuring how often an agent breaks a rule) | non-goal | — | not verified. `spikes/REPORT.md` records S1 as BLOCKED: free no-key models hit a free usage limit, and no verifier run completed, so the rule-break rate was not measured. |
| real phone (apps, push delivery, form rendering on a device) | non-goal | — | not verified. `spikes/tests/t6_phone_form.mjs` and `spikes/tests/t18_clients_push.mjs` use a local stand-in. |
| desktop GUI (OpenCode Desktop) | non-goal | — | not verified. `clients/gui/` typechecks and was not run on a desktop (`docs/DESIGN.md`). |
| a real model (unscripted agent behaviour) | non-goal | — | not verified. Spikes use the mock in `spikes/lib/mockllm.mjs`. |
