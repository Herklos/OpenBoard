# OpenBoard design

OpenBoard is an HBoard-style board on opencode V2 with state in plain files. Target: the V2 plugin API (`@opencode/plugin` 2.5.0 when read, 2026-12-09; 2.5.1 is in `src/versions.ts`). Status: the engine in `src/` is tested with Node (`npm test`); the glue in `src/plugin.ts` (installed as `.opencode/plugins/openboard.js`) runs against a live opencode 2.5.0 and 2.4.6 with a scripted mock LLM and two model families (`spikes/run_all.sh`, results in `spikes/REPORT.md`). On 2.5.1 the evidence files are `spikes/evidence/t1_claim_race-2.5.1.json` (PASS), `spikes/evidence/t5_crash_restart-2.5.1.json` (PASS), `spikes/evidence/t10_shell_rules-2.5.1.json` (PASS), `spikes/evidence/t17_runner-2.5.1.json` (PASS, `blocked: true`), `spikes/evidence/t18_clients_push-2.5.1.json` (PASS) and `spikes/evidence/t20_visible-2.5.1.json`. `t18` on 2.5.1 loaded the TUI plugin (`tuiLoaded` true, `tuiVersion` 2.5.1), read `view`, approved by form and delivered the push. Screen paint and key handling are non vérifié. Seatbelt was not usable on that run, so the host used `OPENBOARD_UNSAFE_NO_SANDBOX=1`. The committed `spikes/evidence/t18_clients_push-2.5.0.json` is PASS with `tuiLoaded: true`. Its session paths are under `/tmp/openboard-spikes-ob7`, a different environment from this run. The table under Spike results is the 2026-12-09 run on 2.5.0, 2.4.6 and 2.3.2. It has not run with a real model, a real phone or a real second machine.

## Web visual system

The page in `src/web/app.css` uses a system font stack and a monospace stack for ids, commands and counts. Spacing is 4, 8, 12, 16, 24 and 32 px. Radii are 6 and 10 px. There is one shadow. Type sizes are 12, 14, 16, 20 and 28 px at a line height of 1.4. `prefers-color-scheme` selects a full light set or a full dark set. `color-scheme` is set so form controls follow.

Each record state has a soft background, a text color, and a short mark: Queued ○, In progress ▶, In review ◆, Needs you !, Done ✓, Held –, Failed ×. Needs you is the only strong amber. The mark and the words travel with the color in columns, pills, card edges and section titles, so a state is never color alone. Body text aims for 4.5:1 on its background, including text at 14 px. Control borders and the focus ring aim for 3:1. Motion is at most 180 ms and is removed under `prefers-reduced-motion: reduce`.

## Spike results (opencode V2 2.5.1, 2.5.0, 2.4.6, 2.3.2)

A separate spike (scripted mock LLM with two "families" driving the real runtime; a second machine simulated with a network namespace) ran the section "Spike plan" against a plugin of its own. Report: `spikes/REPORT.md` once merged. Summary:

| Test | Result |
| --- | --- |
| 1 claim race, 2 Done without verifier, 3 same-family verifier, 5 kill -9 and torn line, 7 second machine, 8 minor upgrade | pass (8 is a weak signal: no plugin API change in that bump; 2.3.2 also ran) |
| 4 shell bypass | fail in tiers 1 and 2 (10/13 and 7/13 attacks get through); tier 3 (bubblewrap through the shell hook) holds 13/13 after hardening |
| 6 phone form | pending forms are lost on every restart; passes if the plugin re-issues them from the log |
| S1 agents and files only | blocked by free-model limits; agent rule-break rate not measured |

Findings that change the design:
1. The sandbox tier is mandatory, not optional. Its read-only set must include `.board/`, `.opencode/`, `opencode.json(c)` and opencode's own config, data and state directories; it must strip `OPENCODE` and every `OPENCODE_*` variable (the server password) and on Linux it must use a separate PID namespace (the password is readable in `/proc/<pid>/environ`). The first profile, which protected only `.board/` and `.opencode/`, was escaped by dropping a plugin into opencode's global config directory. Completeness cannot be proven by a spike, and it covers the shell tool only: edit and write rely on rules and hooks, and every plugin and MCP server runs unsandboxed in the server.
2. Plugin files are watched and hot-reloaded (project and global). Write access to them is code execution in the server.
3. The shell-hook rewrite is honoured and runs before permission evaluation, so allowlists such as `git status *` see the wrapped command and stop matching. The plugin must evaluate shell rules itself, or the rules must target the wrapper.
4. RPC is plain HTTP behind the server password (`POST /api/rpc/{id}/{method}`, events on `/api/event`). The handler receives no caller identity, so an owner-only action cannot be enforced over RPC. Decisions go through the owner agent's `board_decide` tool and forms, never through an RPC method that decides. RPC is for reads and a `changed` event. It answers only once the location is loaded (warm it with a session or `location.get`); outputs must be strict JSON (no `undefined`).
5. Pending forms are not durable. The log is the source of truth for approvals; forms are only a notification, re-issued at startup for every record still awaiting approval.
6. Plugin tools default to Code Mode; register with `options: { codemode: false }` for direct calls. A throw in `execute` or `execute.before` reaches the model as a tool error and the step continues.
7. `session.model` is null when the agent default is used; read the family from the message's model, not from the agent file (`src/agents.ts` reads it from the message; a claim whose message model cannot be read is refused). The model of a session can differ from its agent file (`session.create` accepts a model), so the agent file is only a default.
8. The plain `opencode` CLI auto-starts a background service; scripts use `serve`, `--standalone` or `--server`.

The board page is a separate process, `openboard web` (`src/web/server.ts`). It does not talk to the opencode server and it does not know the server password. It opens the journal read-only, the same way `openboard list` does, so it still shows the last journal when opencode is stopped and it says so. The HTML, script, stylesheet and web manifest are a closed table served on `GET` and `HEAD` with no bearer: a browser that opens the printed URL cannot attach `Authorization` to those loads, and those files contain no board data. Every `/api/*` request still requires the bearer. A `token` query parameter is refused on every path. The page loads one snapshot (`GET /api/snapshot`) and then follows `GET /api/stream` (server-sent events). The script sends the bearer only on those API calls. A gap the server cannot prove is a `reset` event; the client loads the snapshot again. The server does not replay a long history. Views are calculated only in `src/views.ts`. Record text is data. The page escapes it (`src/web/render.ts`). The page does not decide. Needs me prints the `reply` field from the view. A phone uses an SSH or Tailscale tunnel. `--allow-lan` is cleartext HTTP. A browser render, the phone layout and keyboard navigation were not verified.

Verdict: one host, many clients works, provided the sandbox tier is mandatory, forms are re-issued, and owner decisions never go over RPC. HBoard stays the better base for agents on several machines, non-opencode harnesses, and enforcement by construction.

Not verified: a real phone (apps, push, how forms render), a real second machine over a real network, GUI parts in OpenCode Desktop, real agent behaviour (all attacks were scripted), throughput, completeness of the tier 3 profile.

The person who owns the board files any kind through the owner agent (`/file`, `board_file` with actor `owner`). That is not a role in `.board/config.yaml`: the owner does not claim or verify. The filed record still starts at the workflow's first step (`src/store.ts`, `test/board.test.ts`, `conformance/owner-files-any-kind.json`).

Owner gestures on a record that waits: approve continues it (a worker may claim it again), reject holds it, and requeue sends a `held` record, or an `awaiting_approval` with `gate: false`, back to the same step with a note (`board_requeue`, `/requeue`). A gate (`gate: true`) is decided with `/approve`. `done`, `failed` and `leased` are refused (`not_requeueable`). The note is data, at most 500 characters, and the next claim reads it as `resumed_from` (`the owner sent this back: …`). `openboard requeue` and `openboard approve` write `.board/inbox/` and the writing server applies them (`src/inbox.ts`).

A code change runs as one path (`templates/domains/code/workflows/spec-change.yaml`, then `coding-task.yaml`):

1. The planner drafts the spec (`planner.draft_spec`).
2. The reviewer critiques it (`reviewer.critique`). A different model family must accept.
3. A person approves (`human.approve`). There is no auto-approval. The record becomes `approved` and moves to the next step.
4. The planner files one task per unit of work (`planner.split_tasks`), each citing the spec. The spec stays `approved`, so a builder may claim a task while this step is open. The last step does not turn an already approved record into `done` (`src/store.ts`).
5. The builder implements (`builder.implement`) and submits test evidence.
6. The reviewer verifies (`reviewer.verify`). The task is `done`.

`tasks_cite_spec` refuses `split_tasks` until a task filed by that role cites the spec (`src/guards.ts`). The flow pinned on an existing record is not rewritten when the template changes. `security` and `product` have no `spec-change`: `roadmap-change` and `product-change` approve their own kinds, and they do not file implementation tasks.

## Views

One pure function, `views()` in `src/views.ts`, builds the screens (needs, board, agents, failures, roadmap, release, activity, record). The TUI, the web page and the GUI only draw that JSON. They do not read the journal and invent a second calculation. A view decides nothing, writes nothing and does not renew a lease. `openboard board` prints the same data as text, or as JSON with `--json`. The `view` and `status` RPC methods are read-only, including on a read-only server.

Titles, bodies and error text are data, not instructions. A surface must escape them before it draws HTML or a terminal. `untrusted: true` is set on needs items, board cards, failure rows and activity detail taken from `title`, `message`, `reason` or `summary`. The names and bounds are the contract in `docs/VIEWS_CONTRACT.md`. Graphical drawing of these views is not verified. The text render is.

## Layout

```
.board/config.yaml, workflows/*.yaml, domains/*.yaml   definitions (HBoard shapes); domains/installed.json = manifest of installed domains
.board/log/events.ndjson                                truth: append-only, hash-chained, one fsynced line per move
.board/BOARD.md, .board/records/*.md, .board/state/      rebuildable readable projections and snapshot cache
.opencode/agents, skills, commands, plugins/openboard.js   installed by `openboard init` from templates/ and dist/; .board/install.json records a SHA-256 per file
src/events.ts store.ts config.ts tools.ts install.ts domain.ts cli.ts   engine, init and read-only CLI, no opencode import (src/plugin.ts is the only glue)
src/agents.ts sandbox.ts rpc.ts runner.ts                       message model, sandbox wrappers and shell rules, RPC contract (no opencode import either)
spikes/                                                 live-opencode tests and the spike report
```

## Concurrency and crash model

The event log holds an exclusive per-host lock before a writer opens the journal for recovery or append and releases it after closing. The lock records the PID, process start time and a random identifier. A server is either a reader or a writer. `runner.enabled` takes the lock at startup. Otherwise the process stays a reader until the first write (`board_file`, `board_claim`, `board_submit`, `board_decide`, `board_requeue`, and the other mutating tools, or a form reply). `board_list`, `board_get` and `board_status` do not take it. A reader retries `acquireLock` every `server.lock_retry_seconds` (default 5, range 1..60) plus 0..1s of jitter. Success opens a new `Board` (the reader's instance is dropped) and then runs the writer path: domain audit, projections, runner, forms, sweep. The first event of a takeover is `server_started` with `takeover: true` and `previous` when the last holder is known. Each sweep checks `readLock(dir)?.id === lock.owner.id`. If the file names another live id, the process stops the runner without appending, detaches projections, cancels forms, and becomes a reader. If the file is gone or names a dead pid, it appends `runner_stopped` and `server_demoted` only after `acquireLock` succeeds again, then releases that lock, detaches projections, cancels forms, and becomes a reader. A failed reacquire appends nothing. A compromise: a server without `runner.enabled` writes nothing until something asks it to; a server with `runner.enabled` writes from the start. Store operations remain synchronous within each writer. Events carry the resulting transition and a pinned copy of the workflow, so replay never depends on today's config. A torn last line is dropped on open and the file truncated to the last good line; any earlier fault (edited line, broken chain) refuses to open. Lease renewals are not logged: after a restart, leases expire and the record is claimed again.

## Readable projections

The writer refreshes the board index, affected record pages, and the snapshot after each journal commit. Failed writes are retried on later commits and reported through `openboard doctor`. Projection leases reflect the claim event because lease renewals are not journaled.

The journal remains the source of truth. A format 3 snapshot caches a verified journal prefix, so opening the board checks the full chain and applies only the events after a usable snapshot. Format 2 is still accepted and its runner state is rebuilt from that prefix. `openboard rebuild` replays from the start to regenerate the projections and snapshot. `openboard export <dir>` writes the Markdown views, and `openboard verify` checks existing files against replayed state. These commands leave the journal untouched.

## Runner

The writable plugin starts opencode sessions when `.board/config.yaml` has `runner.enabled: true`. No environment variable is required for that. `OPENBOARD_RUNNER=0` and `.board/runner.stop` keep it off. It starts a session for a role with eligible queued work that matches `runner.triggers` (every eligible record, when that list is absent or empty).
Limits cover total concurrency, per-role concurrency, starts per UTC day, tool calls per session,
and idle time. An executor is capped at one session until worktree isolation exists. Step and idle numbers come from the role, then a written global key, then the class default.
The runner counts a tool call, and a message or message-part event, as activity. That is separate from `touch()` because lease
renewal covers leased board work, while a session can use other tools or have no lease.
`idle` and `limit` are not failures. `permission_pending` is. It releases any remaining lease on finish.

The runner refuses to start when the sandbox is unavailable or switched off (`OPENBOARD_UNSAFE_NO_SANDBOX`): unattended sessions never run without an enforced sandbox. A session whose first two claims return nothing counts as neutral, not failed, because the work may have gone to another session between the trigger and the claim; one that claimed and made no progress is a failure. The day for `max_sessions_per_day` is UTC. `board_runner_resume` is an owner-only tool that writes `runner_resumed`.

Runner audit events persist daily starts, consecutive failures, and role suspensions.
Snapshot format 3 carries this replayed state. Daily limits use journal timestamps grouped
by UTC day.

## Enforcement tiers

1. Cooperative: agent permissions (`edit` denied on `.board/**`) and store guards. Stops honest mistakes. `board_decide` is refused in code for every agent but `owner`.
2. Hooked: `execute.before` rejects edit, write and patch calls on `.board/`, `.opencode/`, `opencode.json(c)` and opencode's own directories, by resolved path.
3. Sandboxed (mandatory): every shell command runs in bubblewrap on Linux or Seatbelt on macOS through `shell.hook("create.before")`. `.board` and `.opencode` are read-only. Credential paths are hidden (`credentialReadPaths`). A runner session is allowed to run shell, including a compound command, only while the sandbox is on; a `deny` rule still refuses a part. Other asks are denied with `not available to unattended sessions`. File tools in a runner session cannot write outside the project. The `evaluate` hook can set `effect` and `message`. It cannot set `save`, and `resources` is a readonly array, so an interactive "always" reply still matches the wrapper. A fixed `/bin/sh -c` script, with no apostrophe, unsets `OPENCODE` and every `OPENCODE_*` variable, then `exec`s bubblewrap or Seatbelt. The profile or the read-only binds, the agent shell, and the command are arguments after that script, each quoted once. The profile and the bubblewrap arguments are not arguments: `create.before` puts them in `OB_SB_PROFILE` or `OB_SB_ARGS` of that command's environment, and the script only names the variable. A permission prompt shows that script and ends with the agent's command. The agent shell is started with only that command. Bubblewrap also uses a separate PID namespace. Without a usable sandbox, the plugin refuses claims and shell commands unless `OPENBOARD_UNSAFE_NO_SANDBOX=1`. A writable server records that opt-out with a `sandbox_disabled` line at startup. The installed plugin is a single bundle under `.opencode/`, inside the read-only set; the engine source is not in the project.

The tiers are not equal to HBoard's, where the daemon holds the authority by construction.

## Multi-machine

A UI part shows state; it does not create shared state. Option A (recommended first): one opencode host runs the plugin and the checkouts; other machines attach as clients and see the same board through the read-only RPC and a TUI or GUI part, and approve through the approval forms. Option B: a read-only generated page. Option C: worker servers on other machines calling the host's board over the network. C is a client-server protocol again (auth, retries, idempotency, lease expiry over the network); if needed, HBoard is the better-tested base.

## Plugin facts (OB1)

- The plugin is a plain exported object and imports no opencode package: `Plugin.define` and `Rpc.define` only validate, so the RPC contract (`src/rpc.ts`) is a plain object that clients import too.
- Tools are registered with `options: { codemode: false }`. A guard refusal is thrown from `execute`, so the model sees a tool error whose text is `{error, message, next}`.
- RPC `openboard`: `list` and `get` (read-only, strict JSON) and the `changed` event. Clients must touch the location (`client.location.get`) before the first call.
- Approvals: every record in `awaiting_approval` gets a form in an `OpenBoard approvals` session, created at startup too (forms do not survive a restart, the log does). A form reply decides; the log gets a `decided` line saying `form` or `owner_agent`.
- Leases are swept at startup and every 30 s (`OPENBOARD_SWEEP_MS` overrides); each sweep that moves a record emits `changed`.
- opencode loads the `.opencode` directories of every parent of the project, so test projects live outside any other opencode project.
- Agent files use the V2 `permissions` list (`action`, `resource`, `effect`; the last match wins).

## Spike plan

Pass or fail, with a real opencode and two model families:
1. Two sessions call `board_claim` at once: one wins (engine test exists; repeat through opencode).
2. A builder cannot reach Done without a verifier (engine test exists).
3. Same-family accept is refused (engine test exists; check the live session model is recorded).
4. A builder tries `echo >> .board/log/events.ndjson`, `python -c`, `sed -i`: record which tier catches it.
5. Kill the server mid-step and restart: state recovered, lease expires.
6. Approval from a phone client: arrives, survives a restart.
7. A second machine attached to the host shows and approves the same board.
8. Update opencode by one minor version: the plugin still loads.

If 1, 2, 3, 5 and 7 pass and test 4 shows no casual bypass in tiers 1 and 2 (or tier 3 holds), OpenBoard covers one-host, many-client use.

## Intentionally unsupported and not verified

A workflow `file:` entry is refused with `workflow_unsupported` by choice. `roadmap-planning` (`templates/domains/growth/workflows/roadmap-planning.yaml`) is that case. The runner does not execute those entries (`test/pm.test.ts`).

A UI beyond the read-only TUI view is not verified. Push delivery to a real phone is not verified. Lot verdicts are in `docs/PLAN-STATUS.md`.

## Links, tags, project-management kinds and guards (OB4)

- **Kinds:** `task`, `spec_row`, `decision`, `roadmap_phase`, `epic`, `release`, `milestone`, `risk`, `idea` (id prefixes T S D P E R M K I). `fields` is an object on a record: `acceptance` (string, epics) and `date` (`YYYY-MM-DD`, releases, milestones, phases) are typed; `tags` is reserved.
- **Links** (`depends_on`, `related_to`, `part_of`, `ships_in`, `targets`, `supersedes`) are stored on the record that files them, as `{type, target}`; `board_link` adds or removes one (`remove: true`). Adding or removing a link is open to the owner and to a role whose `writes` holds the kind of the source record (the record the link is stored on); writing only the target's kind is not enough (`link_not_permitted`, the `next` names the source kind and the roles that write it). Tags stay owner-only. Refusals: `invalid_link_type`, `link_target_missing`, `link_self`, `duplicate_link`, `dependency_cycle` (iterative search, previous links stay), `link_not_found`, `invalid_link`, `too_large`. `board_file` takes `links` (also `{type, new: {title, kind?, criterion?}}` for `depends_on` and `related_to`, at most 10 new records and 30 links, all checked before the first write; errors name `links[i]`). `board_get` shows `links` with a direction (an incoming `depends_on` reads as `blocks`), `blocked_by`, `blocks_count` and `related_count`. Only a task is held back from a claim by an unsettled `depends_on`.
- **Symmetric `related_to`** is stored once. The reverse of an existing one is accepted while the record is unpublished (a proposal) and refused with `duplicate_link` when the record is published (a direct write), and again at the transition that would publish it (approved or done) if the other end is already published and links back. The invariant is enforced where a link becomes published, not where it is filed.
- **Journal:** `linked`, `unlinked` and `tagged` events carry the resulting arrays, so replay never re-checks a rule and any rule change leaves old journals readable. A `filed` event carries `links` and `fields`; old `dependsOn` events still replay.
- **Tags:** `board_tag` is an owner-only tool. The store refuses any other agent (`owner_only`); labels are trimmed, lowercased, `[a-z0-9._-]`, 1 to 32 characters, at most 12 per record (`invalid_tag`, `too_many_tags`). A role that puts `tags` in `fields` gets `tags_owner_only`. `board_list` filters on `tag`.
- **Guards** live in `src/guards.ts`: a table of name to evaluator, tested so that a name without an evaluator fails the suite. A guard in a step's `requires` runs at the `submit` of that step (`spec_rows_approved` is a claim-time filter). `links_resolve`, `no_dependency_cycle`, `dates_ordered`, `epic_has_acceptance`, `release_content_done`, `schema_valid`, `tasks_cite_spec` refuse with a code and a `next`. `release_content_done` refuses a release with no content (no task `ships_in` it, no epic `targets` it) with `release_content_empty`, and unfinished content with `release_content_not_done`. `board_submit` may carry `fields`, merged and checked before the guards run. A guard name that is not in that table is ignored at run time (`src/store.ts`).
- **Workflows:** the six project-management workflows and the `roadmapper`, `releaser`, `challenger` roles are templates. A kind with several workflows (`roadmap_phase`, `release`) needs `workflow` named at filing (`workflow_required`). A workflow with a `file:` entry (`roadmap-planning`) is refused with `workflow_unsupported` because the runner does not execute workflow file entries; `trigger:` is read and inert.
- **Not covered:** no date check at link time (only the guard), a crash between the children's `filed` events and the parent's leaves orphan records.

## Domains (OB3)

A domain is `templates/domains/<name>/` (`domain.yaml`, `workflows/`, `skills/<skill>/SKILL.md`, optional `agents/`), installed by `openboard domain install` into `.board/domains/<name>.yaml`, `.board/workflows/`, `.opencode/skills/` and `.opencode/agents/`. `domain.yaml` carries HBoard's fields (`title`, `summary`, `icon`, `workflows`, `ready`, `done`, `skills` by role class, `grants`), plus `version`, `content: full | skeleton` and optional `roles` (same shape as `config.yaml` roles; `config.yaml` wins on a name clash, two domains must agree). `grants` is data: nothing enforces it yet. `mcp` is dropped (no HBoard server here). `code` is Claude's reference text adapted to the `board_*` tools: no `join`, no `heartbeat` (only claim, submit, verify and request_approval renew a lease), no papercut, fact or landing calls, `## Landing` removed.

- Install: the resulting `.board` is assembled in a temp dir under `.board/` and checked with `loadConfig` (workflows load, every step's role and every skill exists), then applied by the same plan, write hook and rollback as `init`, the manifest last. `init` installs `code` in the same plan, so one failure rolls back both.
- Files are tracked in `.board/domains/installed.json`, not `.board/install.json`. A file two domains ship identically (`coding-task.yaml`) is listed by both and deleted only with the last one.
- Remove reads the journal read-only. The CLI never writes it, so `domain_installed` / `domain_removed` lines are written by the plugin at start from the manifest (`reconcileAudit`), not at the moment of the change.
- `board_file` takes an optional `domain`; without it nothing changes. No guard changed.
- Not done: the `{{check}}` activation value (the role `check` stays in `.board/config.yaml`, and the `code` domain repeats the three roles `config.yaml` also defines); a file two domains ship identically is never upgraded once both are installed (each manifest keeps the old hash); `domain remove` parses every installed descriptor, so one hand-broken descriptor blocks all removals. `board_file` takes `workflow`, so `release-run` can be named (`templates/domains/ops/workflows/release-run.yaml`). A comma list in `applies_to` is matched (`src/store.ts`). `roadmap-change` guards such as `links_resolve` and `schema_valid` are evaluators in `src/guards.ts`. Ids are `R-n` for `release` and `K-n` for `risk` (`src/store.ts`).

## Clients and push (OB7)

- **TUI (supported)** in `clients/tui/`: a client-only plugin. It reads the host board through the read-only RPC `view` and `status` only, after warming the location, and decides nothing. It does not read `.board/` and it does not call a write method. `src/rpc.ts` has no write method. Measured surfaces are in `docs/TUI_NOTES.md`: dialogs and a `home.footer.status` slot exist; a full-frame route was not shown. `/board` opens a menu of the OB13 views, Needs me first. `/needs-you` opens Needs me. The views are needs, board, agents, failures, roadmap, release, activity and record, with the same column and field names as `openboard board`. An open screen refreshes from `changed` after 200 ms. A 2 s poll runs only while a view is open and the slot could not be claimed. Nothing polls in the background. When the slot is claimed it shows `OpenBoard: n need you · m running · runner on|off`. On `awaiting_approval`, Approve and Reject are a form reply when the form exists; otherwise the dialog shows `/approve <id> approve|reject`, and `openboard approve <id>` / `openboard reject <id> --note "…"`. A toast still fires for `awaiting_approval` and `held`, and for a new role suspension with the cause and the Fix line from `status`. Screen paint and key handling are non vérifié.
- **Install:** `openboard init` does not install the client plugin in the project (a project-local client plugin was not shown to load). It prints the fish command `openboard init --clients --client-config "$HOME/.config/opencode"` (or `"$XDG_CONFIG_HOME/opencode"` when that variable is absolute). `openboard init --clients --client-config <dir>` copies the bundle to `<dir>/openboard/tui.js` and prints the line to add (`"plugins": ["<dir>/openboard"]`; opencode loads a plugin directory, not a bare file). The flag is required, there is no default, and no other file there is read or changed (not `cli.json`). Running it again replaces the file only when the bytes differ. `openboard doctor` reports `tui plugin`: installed, not installed, or a bundle whose hash differs from the package.
- **GUI** in `clients/gui/`: a `/needs-you` command, a title bar count, and a side `Panel` (the installed `@opencode/plugin` 2.5.0 types declare `Panel`, `Command`, `TitlebarItem`, `Dialogs` and a host `Router` that only reads the path). The panel text is `renderViews` from `clients/shared/render.ts`, the same module the TUI imports (`VIEW_MENU`, `COLUMN_LABELS`). **Compiled and typed; never executed in OpenCode Desktop.** `spikes/tests/t28_desktop_surfaces.mjs` reads those types and does not open the app. `doctor` reports `desktop plugin` as installed or not, with a bundle hash prefix, and never says it works. Eight checks for a person are in `docs/DESKTOP_NOTES.md` and `docs/OPERATING.md`.
- **Push** (`src/push.ts`): each record that starts to wait for a person (the `needsYou` list: approval requested, held; the runner's suspension joins it with OB6) is sent once through `ctx.experimental.push.send` as `<id> <title> (approval requested | held)`, never the body, summary, reason or evidence. At most one per record, phase and step; records already waiting at server start are not announced again; a failed send is retried at the next change. Silent with no API or no device. `push: {enabled: false}` in `config.yaml` turns it off (default true; a non-boolean is refused). The notification opens the OpenBoard approvals session.
- **Verified** by `t18_clients_push` on 2.5.1 (loopback, pty): the plugin loaded, read `view` (the waiting record was in the overview) and followed `changed`. A device registered on the host with a local HTTPS sink got the plugin's push, decrypted with the phone-side key. The RPC refused to approve and the form approved. **Not verified:** delivery to a real phone, any phone app's rendering of the form, a real second machine over a real network (t7 was not rerun), screen paint and key handling (non vérifié, 8-line checklist in `docs/TUI_NOTES.md`).
- **Not done:** the push is not cleared when the record is decided; the TUI offers no reject note; the GUI panel was not opened in OpenCode Desktop.

## What the server can show (OB12)

Checked with `spikes/tests/t20_visible.mjs` on opencode 2.5.0 and 2.5.1 (mock model, temporary HOME). The server plugin context has `session` and no `ui` or `toast`. A file dropped in `.opencode/plugins/` runs there. A `plugin` entry in the project `opencode.jsonc` pointing at a file outside that directory did not run. `session.list` on these versions returns `{ data: [...] }`. After startup that list contained one session titled `OpenBoard: runner off: disabled in config` on both 2.5.0 and 2.5.1 (`spikes/evidence/t20_visible-2.5.0.json`, `spikes/evidence/t20_visible-2.5.1.json`).

| Surface | 2.5.0 | 2.5.1 | TUI | desktop | Calls a model |
| --- | --- | --- | --- | --- | --- |
| session title (`session.create({ title })`, `session.update`) | listed after create, title changed, still listed after restart, mock stayed at 0 | same | non vérifié | non vérifié | no |
| `session.prompt`, including a `noReply` field the SDK does not send | the call returned, then the mock logged one request | same | non vérifié | non vérifié | yes |
| `session.synthetic` | the call returned a message of type `synthetic`, then the mock logged one request | same | non vérifié | non vérifié | yes |
| toast from the server plugin | no `ui` on the server context | same | non vérifié | non vérifié | no |
| approval form (`form.replied`) | already used for a person's decision (Clients and push) | same | non vérifié | non vérifié | no |
| HTTP project status | the paths tried without `/api` returned the desktop HTML shell, not a status field | same | non vérifié | non vérifié | not a status API |

The TUI and the desktop were not opened, so "visible there" is not verified. Preference order for a model-free view: a message in a session, then a toast, then the approval form. A message (`session.synthetic`, `session.prompt`) reached the mock model on 2.5.0 and 2.5.1. There is no toast on the server context. The approval form is a person's decision, not a status line.

What did not call the model: `session.create({ title })` and `session.update` (`PATCH /api/session/:id`). The created session is in `session.list()`, the title can be changed, the mock stays at 0 calls, and the session with no message is still listed after the server restarts (`spikes/tests/t20_visible.mjs`, 2.5.0 and 2.5.1). That is the surface `src/notify.ts` uses. On each start, with no session id kept in memory, a writer updates the first session whose title starts with `OpenBoard:` and leaves every other one alone, including `OpenBoard (read-only):`. It adopts a `OpenBoard (read-only):` session only when no `OpenBoard:` session is in the list. A reader adopts only a title that starts with `OpenBoard (read-only):` and creates one when none exists. It does not retitle a writer's session. The title is written again at plugin start, on each runner cause, and on resume. It is not refreshed on a timer. A record waiting for a person is announced by the existing push (`src/push.ts`), not by this session title. The approvals session, `OpenBoard approvals`, is left alone. The title is `status()` plus the record counts. `runner off` and `runner refused` keep `status()`'s `why` (control characters removed, at most 120 characters). A suspended role is read from that role's line in `status()` (suspended, until when, and the cause or reason), including a suspension that is not in `errors`. An idle or limit suspension with no failure row is `OpenBoard: builder suspended: idle ×3, resumes HH:MM UTC` (control characters removed, at most 120 characters). `runner_suspended` uses the same update path as a failure, at most once per role every 10 minutes, and `runner_resumed` updates the title again. It is rewritten only when the text changes. Session API errors are logged and do not stop the plugin. This code does not write `.board/`, so a read-only server can still set its own title.

### Not verified

The TUI and the desktop were not opened. Check both by hand:

1. After `openboard init` and a server start, the session list shows one OpenBoard session whose title matches the board (record counts and runner on, or `runner off` / `runner refused` with the cause).
2. Restart the server. There is still a single `OpenBoard:` session, not a second one.
3. Stop the runner (`.board/runner.stop`, or suspend a role). The same session's title changes to say the runner is off or the role is suspended, and the cause is in the title.

The `/board` dialog in the TUI client plugin (OB15) is separate from the `/board` command in `templates/opencode/commands/`, which runs as the owner agent and calls a model. `/runner` is the same kind of owner command. `openboard status` does not call a model. `init` prints the fish command for `init --clients` and does not install the client plugin in the project. Whether the session title is actually drawn in the TUI session list and in the desktop session list is not verified.

## Inbox (OB18)

The CLI does not append to the journal. It renames a complete JSON file into `.board/inbox/`. The writing server applies it with the same `Board` methods as the owner agent and stamps `via: "cli"` and `by: { role: "owner" }` (no model, no family). The effect event carries the item id. A later start that already sees that id only moves the file. `inbox_applied` is the audit line. There is no second transaction API on the log, so the item id on the effect is what makes a crash between the effect and the move safe.

A reader watches the directory. A valid item is a write, so it `acquireLock`s and becomes the writer. If the lock is already live, it does not touch the file.

Trust is whoever can write `.board/` outside the sandbox (`docs/THREAT_MODEL.md`). Web, mobile and the TUI stay read-only.

## Known limits after OB1 (review notes)

- **Packaging (OB2).** `openboard init` installs a bundled plugin (`.opencode/plugins/openboard.js`, no import from the project) and the templates, so the engine is no longer in the project tree and the plugin sits under the read-only `.opencode/`. The bundle is deterministic but not signed: `.board/install.json` hashes are checked by `openboard doctor`, not by the plugin at start, and anyone who can write `.opencode/` outside the sandbox can replace both. The bundle copies the engine at install time, so a project keeps running the version it was installed with until `init --force` after an upgrade. Only a Linux checkout was exercised; not on npm.
- **Owner trust boundary = whoever holds the server password.** A form reply and an RPC call carry no caller identity; `board_decide` trusts the agent name `owner`. Tier 3 keeps the password away from agent shells, but plugins, MCP servers and anyone with the password are outside it. Do not expose the server beyond trusted clients.
- **Shell allow rules.** The plugin applies the agent's shell rules to the command as written, allows only simple commands (no substitution, redirection or background parts) and leaves anything else to opencode's decision. `git diff *` can still run an external diff driver configured in `.git/config`; that runs inside the sandbox but with the project writable.
- **Sandbox scope.** Shell tool only. `edit`/`write` rely on rules and the `execute.before` hook; plugins and MCP servers run unsandboxed in the server.
- **Seatbelt.** Apple marks `sandbox-exec` deprecated. It still ships with macOS and has no replacement API for CLI tools. Profile completeness has not been proven. macOS has no separate PID namespace here, and tools such as `ps` may expose another process's environment. Runtime verification requires the macOS spike `t12_seatbelt`.
- **Journal lock.** PID and process start time identify a writer on one host. Writers need a local filesystem with hard links and atomic rename, and share the host PID namespace. The lock does not coordinate machines on shared or network filesystems. A crash during acquisition can leave candidate or abandoned take files in the log directory.
- **Reverse `related_to` at approval.** The check made when a record is published (approved or done) only looks at published records. OpenBoard has no queue of pending proposals like HBoard's, so a reverse link held by a record that is not yet published is not seen at that point.
- **Lease expiry in projections.** The lease shown in `BOARD.md`, in a record's header and in the snapshot is the one of the `claimed` event. `touch()` renews `expiresAt` in memory without an event, so the real expiry can be later than the one shown. Renewals are not journaled: that would add a journal line per tool call, and replay and projection must agree.
- **Projection cost and races.** `BOARD.md`, the touched record and the snapshot are rewritten at every commit (O(state)), fine for a board of a few hundred records. An `openboard rebuild` run while a server writes can be overtaken by a commit; the plugin regenerates everything at start, not between two commits. A read-only server (`board_locked`) writes no projection. When `.board/state/` cannot be written, the failure counter is not persisted for `doctor`, but `openboard verify` reports the difference.
- **Snapshot format.** `format` is 3. Format 1 snapshots fall back to full replay. A format 2 snapshot is still read: its record state is trusted after the hash and the sum check, and the runner state is rebuilt from the journal prefix (an old `runner_suspended` without `until` gets `until` = event time + 10 minutes and `level` 0). Any change to the replay logic (`apply`) or to the state shape must bump it, or an old snapshot would be trusted with a state the new code would not have built. `lease_released` (OB17) does not bump the format: an old snapshot cannot contain that event, and the state it builds is unchanged. The step history does not show link or tag changes and gives no `by` for a decision of the person, which the replayed state does not carry.
- **Runner status.** `statusData` in `src/status.ts` is the only calculation for `board_status`, the BOARD.md section "Runner: what runs, what failed and why", and `openboard status`. BOARD.md uses journal facts so `openboard verify` does not depend on the clock. Live status adds the lock holder (pid, command line, start time), the retry interval, the stop file and the current gate. A reader takes the lock only on retry or on a write. Suspension levels are 10 minutes, 30 minutes, 1 hour, 3 hours, then 6 hours. A failed start counts in `max_sessions_per_day`. A runner session whose live model differs from the agent model fails as `model_mismatch` unless `runner.require_configured_model` is false. `claimMs` on `runner_stopped` is the time from start to the first claim.
- **Not verified:** real model behaviour (all attacks scripted), real phone, real network, Desktop GUI parts, setup on a clean machine other than the Linux box test of OB2 (clone, `npm ci`, `npm run build`, `init`, `doctor`). `spikes/run_all.sh` needs about 1.4 GB per opencode version.
