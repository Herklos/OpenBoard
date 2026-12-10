# Changelog

## Unreleased

- `openboard file`, `approve`, `reject`, `requeue`, `start`, `runner stop` and `runner resume` write `.board/inbox/` and do not call a model. The writing server applies each item once (`via: "cli"`). With no server the CLI exits 2 and leaves the item queued. A reader takes the lock to apply it. `done/` and `rejected/` keep the last 200. `.board/inbox/` is gitignored.
- A reader shows `lease expired (not yet recorded)` when a lease has expired in memory and is not in the journal yet. It does not write that event. `status` names tasks waiting behind a parked record.
- `openboard web` serves a read-only page of the OB13 views. It does not take the journal lock and it does not call the opencode server. A bearer token is printed once in the URL fragment. `GET /api/snapshot` then `GET /api/stream`. A browser and a phone were not opened (not verified).
- A writer that takes over, or starts, releases `leased` records whose claim belongs to an earlier server. The event is `lease_released` (`reason: "server_restart"`). The record is queued immediately and the next claim gets `resumed_from` (`the previous server stopped`). A claim after this process's `server_started` is kept. A claim with no preceding `server_started` is left until the lease expires, with one `lease_release_skipped` (`reason: "ambiguous"`). Snapshot format stays 3.
- A server without `runner.enabled` does not take the journal lock until the first write. A reader retries every `server.lock_retry_seconds` (default 5) and becomes the writer after the holder exits, including after `SIGKILL`. `board_locked`, `openboard status`, `board_status` and the BOARD.md runner section name the holder and the retry. Approval forms are reconciled so a waiting record has one form.
- A Needs you line in `BOARD.md` is one line of at most 240 characters, ending in `…` when cut; a long submitted summary never lands there. `openboard show` and the record file keep the full text.
- `openboard board` prints the shared read-only views (needs, task columns, agents, and the other views). `views()` in `src/views.ts` is the only calculation. The `view` and `status` RPC methods return that JSON and do not write the journal. Names and bounds are in `docs/VIEWS_CONTRACT.md`. Web, TUI and GUI drawing of these views is not verified.
- The installed builder refuses `opencode` in any shell command, including `opencode --version`. `openboard status` role lines for a suspension say the cause and the fix.
- Seatbelt does not grant `/bin/ps`. `ps -E` would show other processes' environments, including the server password, and `ps` would run outside the sandbox. `EPERM` stores `start: "unknown"` and the lock compares the pid only. The shell wrapper takes the profile from `OB_SB_PROFILE` (`sandbox-exec -p`) and bubblewrap arguments from `OB_SB_ARGS` (split on newline). Neither is a file the sandboxed shell can rewrite. A deny of `*.config/opencode*` or `*.ssh*` matches the command that cites the path. The installed builder leaves `shell` `*` as `ask`. A runner session still runs shell without a prompt, including compounds and substitutions that are not denied. `docs/OPERATING.md` has a Permissions section.
- The sandbox hides credential paths from agent shells (opencode directories, ssh, gnupg, cloud CLIs, kube, docker, netrc, npmrc, pypirc, and macOS keychains). `sandbox.deny_read` adds paths. `sandbox.allow_read` under a listed path removes it and is logged on `server_started`. `doctor` reports `sandbox reads`. `npm install` that needs `~/.npmrc` fails until that file is allowed.
- Runner sessions answer shell themselves: allow, unless a `deny` rule matches a part, and only when the sandbox is on. Other asks are denied at once. `edit` / `write` / `apply_patch` outside the project are `outside_project`. Three identical refusals stop the session as `permission_denied`. Needs you, status, `board_status` and tail name the cause and the fix.
- On macOS, `processStart` no longer throws when `/bin/ps` is denied. The lock stores `start: "unknown"` and then compares the pid only, which is weaker if a pid is reused. `doctor` warns. Linux lock messages convert `/proc` start ticks to a UTC clock. The compared value stays the raw field.
- The permission `evaluate` hook cannot change `save` or replace `resources` (`@opencode/plugin` 2.5). An interactive "always" reply can allow every shell. `doctor` warns (`shell prompt`).
- opencode 2.5.1 is a verified version (`src/versions.ts`). `openboard doctor` prints `ok` for a verified version and `warn: version X.Y.Z not verified` for any other. That line is never `FAIL`. `/board` and `/runner` are owner commands that read `board_status`. They call a model. The server sets one session title from `status()` (`src/notify.ts`). On 2.5.0 and 2.5.1, `session.create({ title })` and `session.update` did not call the mock. `session.prompt` and `session.synthetic` did (`spikes/tests/t20_visible.mjs`).
- On macOS, the journal lock works inside the Seatbelt sandbox, so `npm test` runs in an agent shell. When `/bin/ps` is denied, the lock records `start: "unknown"` and matches its holder by pid alone. `docs/OPERATING.md` has a Permissions section.
- The owner can send a parked record back with `board_requeue` and `/requeue`. The note is given to the next claim. approve continues, reject holds, requeue sends it back with a note. A gate is still `/approve`. `openboard requeue` comes with OB18.
- `openboard status` role lines say `waiting: N ready, not started automatically (no trigger matches)` instead of `no eligible records` when triggers hold ready records back. `BOARD.md` shows the approval time of a spec with no task (`approved <date> UTC`) instead of a relative age; `status` keeps the age.
- `doctor` warns when the planner role cannot write `task` records.
- A runner resume note's summary is bounded to 500 characters and sanitized again when the journal is replayed and when the record is claimed.
- After `human.approve`, `spec-change` continues with `planner.split_tasks`. The spec stays `approved`. Submit is refused (`tasks_cite_spec`) until the planner files a task that cites it. `openboard status` and `BOARD.md` list an approved spec that no task cites. That line is not a `--needs-you` item. `doctor` warns when an installed `spec-change` has no `planner.split_tasks`.
- A role starts another session only for eligible records no session of that role is holding. An executor stays at one session. `idle` and `limit` are not failures; three without progress suspend the role. A pending permission stops a runner session. `runner.triggers` chooses which eligible steps start. `scripts/gate.sh` is the local check. `.board/runner.stop` and `.board/log/.lock` are gitignored.
- The runner starts when `runner.enabled` is true. `OPENBOARD_RUNNER=1` is ignored. `OPENBOARD_RUNNER=0` stops it.
- A failed session records `cause` (kind, message, status, code). The message is untrusted data, cut and redacted.
- Retries wait 30 seconds, then 2 minutes. A third failure suspends the role for 10 minutes, then 30 minutes, 1 hour, 3 hours, and at most 6 hours. The sweep resumes it. A config or model change resumes it early. Approval stays manual.
- `board_status`, `openboard status`, `openboard tail` and a BOARD.md section say what is running and what failed. A read-only server names the lock holder (pid, command, start time) and does not take the lock.
- A runner session stops with `model_mismatch` when the live model is not the configured one. `runner.require_configured_model` defaults to true. `doctor` reports whether a provider identifier is present, and never its value.
- `runner_stopped` and `board_status` include `claimMs` when a session claimed a record.
- Snapshot format is 3. Format 2 snapshots still open; the runner state is rebuilt from the journal.

## 0.1.0 - 2026-12-09

First published tree of OpenBoard: an HBoard-style board on opencode V2, with state in `.board/`.

- Engine, tools, guards and the opencode plugin, checked with Node and with a scripted model (`test/board.test.ts`, `spikes/REPORT.md`).
- Install, a bundled plugin, and the read-only CLI (`openboard init`, `doctor`, `list`, `show`, `verify`).
- Sandbox on the shell tool (bubblewrap or Seatbelt), one writer lock, and the evidence rule.
- Domains, links, tags, project-management kinds and guards.
- Readable projections and a format 2 snapshot.
- A runner that is off unless enabled, with cost limits.
- A TUI client and push for records that need a person. The desktop GUI is not verified.
- `install.sh` installs, updates and removes OpenBoard from a release archive.
- The owner agent can file any kind (`/file`). The record still starts at the workflow's first step (`test/board.test.ts`).
- `openboard init` creates a missing directory. `doctor` reports model families. `list` shows the current step. `show` shows the last verification and a short history.
- Wrapped shells unset `OPENCODE` and every `OPENCODE_*` variable (`test/sandbox.test.ts`).

### Known limitations

- A file shared by two domains is never updated once both are installed. Each manifest keeps the hash from its own install, so a later template does not replace that file (`docs/DESIGN.md`, Domains).
- A relative `XDG_*_HOME` is ignored by OpenBoard. It falls back to the default under `HOME`, as the XDG spec says (commit `e645f00`, `test/sandbox.test.ts`). opencode 2.5.0 and 2.4.6 both use a relative value as is, relative to the process working directory (checked on 2026-12-09 with `opencode debug paths` in a temp `HOME`: data dir `reldata/opencode`, database under the working directory). A relative `XDG_*` setting leaves opencode's own directories unprotected. Do not set them relative.
- Reads do not renew the lease. `board_get` and `board_list` do not call the in-memory renewal used by claim, submit, verify and request-approval (`src/store.ts`, `test/board.test.ts`).
- `spikes/run_all.sh` deletes `evidence/*.json` at the start. That glob includes `*.rows.json`. A Linux run replaces the evidence of `t12_seatbelt` with `SKIP` (`spikes/tests/t12_seatbelt.mjs` exits before the Mac rows file) and so deletes the Mac `*.rows.json`. Never commit the evidence of a Linux run as is. Redo `t12` on a Mac, then commit only the files you re-checked.
- Push: the notification is not cleared when the record is decided (`push.clear` is not called; `src/push.ts` only sends). The TUI has no rejection note (`docs/DESIGN.md`, Clients and push). Delivery to a real phone, the mobile form rendering, the TUI dialogs driven by a person, and the desktop GUI are not verified.
- Runner: `max_sessions_per_day` counts a UTC day (`src/runner.ts`, `docs/DESIGN.md`). `roadmap-planning` (a `file:` flow entry) is refused with `workflow_unsupported` (`test/pm.test.ts`). Lease renewals are not journaled, so the displayed expiry can be behind the in-memory one (`docs/DESIGN.md`). The runner refuses to run without an enforced sandbox, including when `OPENBOARD_UNSAFE_NO_SANDBOX` is set (`test/runner.test.ts`).
- `t7_second_machine` still loads the old spike view (`spikes/client-plugin/boardview`, `spikes/tests/t7_second_machine.mjs`). The supported view is verified by `t18_clients_push` (`spikes/tests/t18_clients_push.mjs`).
- No real model, real phone or second machine was used (`docs/DESIGN.md`, `spikes/REPORT.md`). Options C (several machines) and S1 (paid) are non-goals (`docs/DESIGN.md`, `spikes/PLAN.md`).
- The shell permission prompt shows the Seatbelt or bubblewrap profile. The command is at the end of that text. opencode does not give the plugin a separate display string (`README.md`, `docs/OPERATING.md`).
- A model that matches no `families:` pattern is `unknown:<provider>`. Two such models from the same provider are one family, so verification is refused (`src/config.ts`).
- A reviewer of the same family can claim. `same_family` is refused only at verify. The lease lasts `lease_minutes` until then. `openboard doctor` warns (`src/cli.ts`).
