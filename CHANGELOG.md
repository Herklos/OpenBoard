# Changelog

## 0.13.1 - 2026-12-25

### Changed
- Home, Needs me, Board, Roadmap, the card drawer, Agents, Activity, Settings, Pair, Product, Context, Files and Stats use the shared page layout and UI primitives. A loading screen shows a skeleton, a failed load shows an error state with Retry, and an empty view shows an empty state.
- The shell, top bar, Agents rail, stall banner and dialogs are restyled. Pages share one left edge and the same side padding, and the top bar keeps one button style, with New as the only filled control.
- The card drawer, decision states, Needs me actions, the Pair dialog, the Home Today tiles, the Ask panel and the Board layout on small screens follow the 0.13.1 visual alignment.

### Fixed
- The top bar Ask button aligns with Search and Agents.
- The offline banner text and the Retry now button stay readable in dark mode.
- Files and Stats show the quiet offline empty state instead of a second error card or a raw Failed to fetch.
- Dropped shell, setup and context loads are retried.

### Migration
- None.

### Known limitations
- Not verified on a real phone or with a screen reader; the web app was checked in headless Chrome.

## 0.13.0 - 2026-12-23

### Added
- A new web app is served at `/`: Needs me, Board, Roadmap, card detail, Activity, Agents, Settings, Product, Context and Stats run in the Expo app, with shared UI primitives, theme tokens and a responsive shell. The previous web UI stays at `/legacy` for one release window.
- Remote access: `openboard pair` and `Settings > Devices` pair a phone or another computer with an 8-character code, an `openboard://pair` link and a QR code that shows the instance fingerprint. Paired devices use a `read` or `decide` token. `decide` can approve, reject and answer only, and over plain HTTP only when `remote.allow_http_decisions` is on. `remote.hosts` allows named hosts, CORS is limited to the origins of paired devices, and a revoked or unused-for-30-days token is refused. `GET /api/instance` returns the instance identity and fingerprint.
- Multi-instance app shell: an instance switcher, Add instance with pairing link or host plus code and fingerprint confirmation, a persistent Agents sidebar with deterministic SVG avatars (`avatar_seed` in `.board/config.yaml`) and a runner Pause and Resume, with Needs me and Board as the only main tabs.
- Merged Needs me across paired instances, with filter chips and a reason when an item can only be read from a remote instance.
- Planner-first question routing: agent questions go to the planner first, which can answer or escalate to you. Needs me shows the route (builder, planner, you), an inline Answer form and a Settled without you section with trust stats, Fine and Overrule (optionally sending the card back to Ready). `openboard answer <id> "<text>" [--question <ref>]` answers a question; `routing.questions` (`owner` or `planner_first`) and `routing.timeout_minutes` are in `.board/config.yaml` and Settings.
- Provider fallback: Switch model on the stall banner (until the reset time, or as the role's new default) and a Fallback models card in Settings.
- Claude-style agent session logs with secret redaction, and a lazily loaded log drawer.
- Archive, restore and permanently delete for cards, tasks, specs, epics, milestones and workspace files, with confirmation, reference cleanup and protected-file guards.
- Native app: pairing screen with QR scan, secure token storage, bottom sheets, safe areas, 44 px touch targets, haptics and notification polling tiers.
- `openboard up` reuses the same port and token for a repo across restarts; they are stored outside the repo.

### Changed
- `routing.questions` defaults to `planner_first`. Set it to `owner` in Settings or `.board/config.yaml` to keep every question on you.
- `/x/<route>` and `/next` redirect to `/<route>` and `/`.
- The Orchestrator drawer and sidebar are redesigned. A failed, unavailable or silent turn now settles with an error and Retry instead of staying on Writing a reply, Cancel stops a hung turn, and Activity names the refused-inbox reason.

### Fixed
- Linux sandboxed shells no longer fail with `spawn E2BIG` when many board state directories exist.
- The board no longer loses its cards on a transient fetch failure, and several Needs me and headless-Chrome browser tests no longer flake.
- The gate no longer hangs when the web server shuts down or Chrome's page target is not ready.

### Migration
- Question routing is planner-first by default. Set `routing.questions: owner` to keep the previous behaviour.
- Bookmarks to `/x/...` keep working through the redirect; the legacy UI is at `/legacy` and is planned to go after this release window.

### Known limitations
- Not verified on a real phone or with a screen reader; the web app was checked in headless Chrome.
- Not yet dogfooded end to end on a live board; fixes will follow in 0.13.x.

## 0.12.6 - 2026-12-18

### Added
- Web UI for agent-suggested rules and context updates: suggestion rows with word and line diffs, stale and sent-back flags, Why and evidence, a History disclosure, and an inline Suggest change / Suggest update form.
- Runner stall visibility: when Ready cards are blocked and nothing is running, a stall strip in the shell says why (suspended role, daily or usage limit, paused runner, loop-parked card) with a reset time in local time and a primary action (Resume, Raise limit, or Inspect the trigger card). The Board Ready column shows a Can't start pill that links to the strip.
- Needs me starts with a Stuck now section and filter, with the trigger card joined under its blocker. Rejected inbox files move to the end of Needs me.
- A card that fails the same way 3 times in a row is parked by the loop guard (Paused after 3 failures) instead of suspending the role. Its drawer shows the loop-parked callout with Copy error, the attempts, Re-queue and Archive.
- /api/board, /api/view/needs and /api/health expose stall, blockers and parked loop-guard metadata.
- Stall banner Switch model: Until the reset time is a temporary `runner_model_override`; Make default saves the role's model in `.opencode/agents/<role>.md` and seeds the previous model as the first fallback in `roles.<role>.providers`. Settings, Fallback models, edits the chains. `runner_resume` accepts an optional `model`. `GET /api/models` returns the catalog, families, pauses and live overrides.
- openboard status prints a Runner stalled block when Ready tasks are blocked with nothing running, with the trigger card, reset time and recovery command. openboard doctor warns about blocked Ready tasks and reports broken symlinks in the project.

### Changed
- The Agents pill shows runner health only (suspended roles, daily or usage limit, paused, running, failed, idle). Rejected inbox files no longer change the pill; they count in the Needs me badge and appear in the Agents popover footer with Show in Needs me.
- The Needs me link has the accessible name Needs me: N stuck now, N approvals, N rejected files.
- Only one shell strip shows at a time: Offline, then No board server, then stall, then Server restarted.
- Page budgets: the first script is 131,762 B, the stylesheet 74,528 B, and all scripts together 344,683 B.

### Fixed
- Broken or cyclic symlinks inside the project no longer stop the runner from starting Ready tasks. Symlinks that point outside the project are still refused. Recursive reads skip node_modules and .git unless they are targeted.
- openboard status and doctor find the stall state when the project is opened through a symlinked path.
- Suggestions layout: pending rule suggestions stack vertically, evidence links are separated, inline links in suggestion text are underlined, and the Needs me order is consistent.
- Singular copy: "1 Ready card is waiting." and "failed 1 time in a row".
- The loop-parked card drawer no longer repeats the generic red Blocked: repeated_failure callout under the loop-parked banner.
- openboard status and Needs you call a card parked by the loop guard "parked by the loop guard", not "parked by owner".

### Migration
- None.

## 0.12.5 - 2026-12-17

### Added
- Settings, Attachments: opt in with `attachments.commit` so attachment files are committed with the repo. The default still ignores `.board/attachments/`. Turning it on backs up `.gitignore`. `.board/cache/` stays ignored. The page shows how full the 1 GB store is, and how to use Git LFS.
- A HEIC photo can show a JPEG preview using the OS decoder (`sips` on macOS, `heif-convert` on Linux when installed). The file itself stays a binary blob. Previews live in `.board/cache/` and that folder is safe to delete.
- Unified agent suggestion backend for rules and context (`board_rule_suggest`, refusal memory, revision and scan workflows).

### Changed
- Page budgets: the first script is 113,272 B, the stylesheet 62,600 B, and all scripts together 296,311 B.

### Fixed
- The Rejected inbox files card in Needs me uses even vertical spacing between rows and controls.

### Migration
- None.

## 0.12.4 - 2026-12-17

### Changed
- The card drawer Linked section groups incoming and outgoing relations. Each card is listed once, open cards before done cards, with a live pill. A long group shows three rows and Show all.
- Approve and Reject stay visible after you click. The drawer says Approval sent, Approval saved when the board server is not running, or that the decision did not apply, with Retry. The board card says Approve, the same word as the drawer.
- The drawer is a dialog. The page behind it is inert, and the drawer heading and footer are not landmarks.
- Page budgets: the first script is 111,552 B, the stylesheet 61,386 B, and all scripts together 284,483 B.

### Fixed
- After a refused approval, Retry approval shows Approving… and then Approved with the new column. The old refusal no longer stays on screen once a newer decision is sent or applied, or once the card is no longer waiting for review.
- After an approval or rejection applies, focus moves to the card title when it was on a footer button that went away.

### Migration
- None.

## 0.12.3 - 2026-12-17

### Added
- Needs me: the Rejected inbox files card lists each rejected file with its action and card, the reason, the next step and the file path, then Retry, Open <card> and Dismiss buttons (32 px, 44 px on touch). Each file has a Details section with the proposal, the cards involved, the reason and its code, who proposed it, when it was rejected, and the path with Copy path.
- The header pill for rejected inbox files is a button ("N rejected inbox files, show in Needs me"). It opens Needs me, scrolls to the card, focuses its heading and highlights it for 2.4 s (4 s, without motion, when reduced motion is on). With one rejected file its Details opens.

### Changed
- `GET /api/inbox` refused items add `proposal` (the original args, cleaned, at most 4 KB; never for chat), `submitter`, `rejectedAt` and `ids`.
- The Rejected inbox files card and the other Needs me cards use one spacing scale (16 px card padding).
- Page budgets: the first script is 102,104 B, the stylesheet 59,668 B, and all scripts together 275,493 B.

### Fixed
- One rejected file reads "1 rejected inbox file", not "1 rejected inbox files".
- A file the owner submitted from the CLI or the web shows Proposed by as "you".

### Migration
- None. Older clients ignore the new inbox fields.

## 0.12.2 - 2026-12-17

### Added
- Attachments in the web UI: the composer Attach chip shows upload progress and `N/10` once eight files are on the card; the card drawer Attachments section is a grid with a lightbox and undo; a board card shows a paperclip and the file count.
- Agents can attach files with `board_attach` (`purpose` is `input`, `output` or `evidence`), and the journal stores the role, session and model. An agent can add at most 6 of the 10 files on a record. The tool refuses a record the agent does not hold and did not file (`not_yours`), a symlink (`symlink`), a path outside the session tree (`outside`), a protected directory (`protected_path`), a name that looks like a secret (`secret_name`), an empty file (`empty`) and a file over 10 MiB (`too_large`).
- The drawer groups those files into Inputs, Outputs and Evidence and names who added each one (you, or the agent role). The lightbox caption and the timeline rows use the same line.
- README: a hero GIF and light and dark screenshots of the drawer, Needs me, Activity and the CLI, plus `docs/img/social.png`. `node scripts/readme-shots/run.mjs` records them from a seeded board; `node scripts/readme-shots.mjs encode` writes the GIF from the frames.

### Changed
- Activity, Stats, Agents, Roadmap, Product, Context, Settings, search, the orchestrator drawer, the lightbox and the view management panels load from separate scripts. The first script is 100,348 B (it was 256,327 B), the stylesheet is 56,453 B and all scripts together are 271,392 B. The page budgets are set to those sizes (the script budget was 260,800 B).
- When the gate passes it prints how many tests ran (`N tests ran, floor 1000`, `MIN_TESTS` overrides the floor).

### Fixed
- The context browser test waits for the Saving state instead of reading the footer once.
- Attachments: a Done card no longer shows the remove button on its files, the lightbox note sits right under the image instead of far below a small one, and a timeline row expands on a script-triggered click as well as a user click.

### Migration
- None for journals and boards: they load unchanged. The attachment fields `purpose`, `role`, `session`, `model` and `note` are additive.

## 0.12.1 - 2026-12-17

### Added
- Task card: the title leads, with the type, id and repeat cadence on one quiet line; Needs you, Blocked and Failed show one tinted panel holding the reason (two lines) and its action; cost shows only when above zero.
- Board cards: six slots (header, title, context, progress, attention, footer), a compact density in the Display menu, keyboard moves (arrows, Enter, `1` takes the recommended option), one-tap answers with an undo, an Add spec button on cards with no spec, and the Needs you column first.
- New modal: one form per kind (spec, task, bug, decision, epic, idea) filed in a domain that accepts it; a task cites its spec so it can start; Bug is its own kind.
- Product context: an empty Context shows "Generate from the repo" and a filled one shows a quiet "Update from the repo" notice when work has moved (`stale` on `GET /api/context`, no model call). `openboard context generate [--update]` files a read-only `context-scan` task; the planner records a draft with `board_context_draft`, you review each field and `context_save` writes only the accepted ones (`context draft`, `context save`, `context discard`). Agents can also suggest a change with `board_context_suggest`; you approve or dismiss it (`context approve`, `context dismiss`). `.board/context.yaml` records version, saved_by and saved_at.
- Standing rules: a Rules section on Context (OB1–OB9 plus `.board/rules.yaml`), `GET /api/rules`, `rule_change`, and `board_verify` reject can cite a rule that is shown as Sent back.
- Card drawer: acceptance gates (`gate` test or review, `check`), Frozen at claim, the stage journey, time per stage, sent-back rules and the question thread; a claimed task can no longer rewrite its acceptance list (`acceptance_frozen`).
- Top bar: Search, New, an agents pill (running, idle, paused, usage limit, failed) with a session popover, All agents and Pause all, and Settings with theme and density (`openboard-density`).
- Settings API: `GET /api/settings`, `PUT /api/settings` and `POST /api/settings/pause` read and save allow-listed keys of `.board/config.yaml` and role models, keeping comments and order, with a version check.
- Views and Done: the View menu shows an edited banner with Update and Reset and row actions (rename, move, default, copy link, delete with undo); the Done column summarizes the period (24 hours, 7 days, 30 days, all time) (`done` on `GET /api/board`, `base` and `renameFrom` on `save_view`).
- Roadmap: a stage bar and "N to go" per release and milestone, a release picker and Show released.
- Activity: one summary card and session rows with an outcome pill, a reason and an hourly chart with stubs for empty hours.
- Needs me lists rejected inbox files with Retry and Dismiss (`POST /api/inbox/rejected/:id/retry`, `DELETE /api/inbox/rejected/:id`).
- `openboard doctor` and `openboard up` warn when a stored provider credential is rejected or cannot be checked.
- `POST /api/action` takes `clickId` (a repeat returns the first answer) and `baseVersion` (a stale card returns 409 `card_changed`); card payloads carry `version`.
- Action buttons: one pressed, pending and done sequence on approve, send back, answer, accept, save, retry and bulk approve, shown in the same frame as the click, with an undo for dismiss, snooze and tag.
- Attachments (backend): a record carries files of any type, stored once by content in `.board/attachments/<sha256>.<ext>` (ignored by git; `openboard doctor --fix` adds the line and removes unreferenced blobs after 24 hours). Limits: 10 MiB per file, 10 files and 25 MiB per record, 1 GiB per store. `openboard attach <id> <path>...`, `detach`, `file --attach`, `openboard show` lists them; `PUT /api/attachment` and `GET /api/attachment/<sha256>` (images inline, everything else downloads); inbox actions `attach` and `detach`; `board_claim` and `board_get` list each attachment with its absolute path, and builder, reviewer and planner sessions can read that folder. Journal events `attachment_added` and `attachment_removed` are additive. The web UI for attachments comes next.
- `npm run lint` runs `scripts/check-size.mjs` (15 files per folder, 400 lines per source file, 600 per test file) against a shrinking allow-list.

### Changed
- The Needs you column is first, and one-tap board actions post the action instead of opening the card.
- The runner, the store and the live card and agent reads are split into `src/runner/`, `src/store/` and `src/observe/` with unchanged imports; the new context code lives in `src/context/`. Test globs are `test/**/*.test.ts`.
- The page script budget is 244.0 kB and the stylesheet budget 54.7 kB, raised by hand for the card, forms, context and action feedback; the size refactor brings them back down.

### Fixed
- `openboard stop` checks the command line before the working directory, so it no longer hangs on macOS.
- A single active hour no longer draws as a lone tall bar on Activity; the Agents idle list passes the axe list rule; Product > Context spacing; saving a context draft from the web no longer returns 400.
- Approving a card linked both ways with `related_to` to an approved card no longer fails with `duplicate_link`: the redundant back-link is dropped, and a refused inbox item names its card in the `openboard up` log (`rejected K-3: duplicate_link`).
- The test glob in `package.json` and `scripts/gate.sh` is quoted, so the gate runs the whole suite again (it had run only the files in test subfolders since the context draft); the gate also fails when fewer than 1000 tests ran (`MIN_TESTS` overrides). The plan, build and verify skills are regenerated for attachments.
- Slow test machines: CLI inbox drains and browser checks wait for slow starts.

### Migration
- None for journals: old journals and `context.yaml` files load unchanged; the new events, fields and `stale` are additive; no new event types are required.
- To get `context-scan` on an existing board run `openboard domain install engineering --force`.
- Known: generating or saving a context with a real model, approving a context suggestion in the UI and the frozen-acceptance display were checked in tests and on a model-less dogboard, not in a live model run.

## 0.12.0 - 2026-12-16

### Added
- Two surfaces: Product (Signals, Decisions, Context) and Board (Board, Roadmap), with routes `#/product/signals`, `#/product/decisions`, `#/product/context`, `#/board`, `#/board/roadmap`, `#/needs`, `#/stats`, `#/activity` and `#/agents`, and keys `g h`, `g p`, `g b`, `g n`, `g s`, `g a`. Home's Today and Activity cards open Stats and Activity, which show "‹ Home".
- Board tab across every installed domain: `GET /api/board` returns derived stages (Draft, Ready, Running, Review, Needs you, Done for the last 7 days), off-screen failed and cancelled counts and scope counts. One row of 280 px columns that never wraps, 52 px empty columns, cards with a type icon, plain step names, one state, the reason (blocked, guard, lease expired) and time in stage; search and All, Features, Bugs, Ops are kept in the address.
- Board filters: Epic (with descendants, or "No epic"), Agent, Type and Blocked menus, removable chips with Clear all and "n of m cards", and a Filters sheet on phones; `GET /api/board` takes `epic`, `agent`, `type` and `blocked`.
- Saved views: a View menu on Board and Roadmap applies "All work" or a saved view, saves the current query for everyone on the board (`.board/views.yaml`, `save_view` and `delete_view`) or only this browser, and deletes views. `GET /api/views`. Read-only links can apply views but not save or delete them.
- Product Signals: ideas, feedback and risks with New, In progress, Shipped and Closed tabs (status follows the records that cite the signal), list and detail, J/K, Enter opens the drawer, C files a draft spec (or an epic) linked to the signal, D declines with a reason. Product Decisions with All, Needs you, Decided and Superseded filters. `GET /api/signals` and `GET /api/product/decisions`.
- Relations: any record can be linked to any other with typed relations (parent and child, blocks and blocked-by, relates, duplicates). `openboard link`, `unlink`, `tree`, `file --parent`, `list --parent` and `list --blocked`; `link` and `unlink` on the inbox and `POST /api/action`; `board_link` takes `relation` and `replace`. Records show parent, ancestors, children and a rolled-up progress and cost; cards show parent, child count and progress. A `part_of` cycle, a second parent and a `depends_on` along the hierarchy are refused, and `openboard doctor` warns on old journals that have them.
- Task types: engineering workflows `chore`, `bug-fix` and `spike` that need no approved spec, with `coding-task` labelled Feature. `openboard file --workflow`, optional workflow `label`, `summary` and `template`, and `workflow` on cards and in `POST /api/action`. Install them on an existing board with `openboard domain install engineering --force`.
- Repeat cards: an owner marks a record ongoing with `repeat` (`every`, `until`, `max_runs`, `run_workflow`, a period budget, pause). The sweep files one child task when it is due and none is open. `openboard repeat pause|resume|run|set` and `openboard file --every|--until|--max-runs|--budget|--run-workflow`. A series is never claimable and is left out of board columns.
- Board format guard: a `board_format` journal event newer than this OpenBoard makes every write refuse with `board_format_newer` (CLI, inbox, runner, tools and `POST /api/action`); reads keep working, `openboard doctor` and `openboard status` report it and `openboard up` does not start the runner.

### Changed
- The top bar is Home, Product, Board, Needs me, New, runner status, Agents, theme and search; the domain selector and the Activity and Stats buttons are gone. Below 480 px a bottom bar (Home, Product, Board, Needs me, More) replaces the links.
- The no-spec warning fires only when the pinned flow's first step needs approved spec rows.
- Filing a kind whose workflow is not installed names the domain to install (`openboard domain install <name>`).
- The page script budget is 186 kB and the stylesheet budget 44 kB, raised by hand for the new screens.

### Fixed
- `openboard <command> --help` and `-h` print that command's usage.
- The Home Today sessions value stays on one line.
- A deep link that names a path and then a token (`#/product/context&t=…`) opens that path.
- The context browser test waits for the loaded screen.

### Migration
- None for journals: old journals replay unchanged (records with several parents or a cycle are named by `openboard doctor`, and a record without `repeat` is unchanged); this release does not write `board_format`; stages are derived; the new GETs, actions and `.board/views.yaml` are additive. Old `#domain=…&dscreen=…` and `#screen=…` links open the matching surface; links to other domain screens open `#/board`.
- Known: a signal filed from the Product screen needs the Product or Projects domain installed for its kind; the phone Filters sheet has one Apply per section.

## 0.11.2 - 2026-12-16

### Changed
- Orchestrator drawer: the composer is one row (field, then Send) with a left-aligned hint, and proposal cards put the state and the target on the header with expiry, Reject and Confirm on one row. A proposal with no domain or kind shows `Board · <Action> <id>`, chat bubbles keep line breaks, and the conversation log is keyboard-focusable.
- A finished setup checklist keeps its "Set up this board" header, "5 of 5" and progress bar; Context labels, counters, callout and note rows match the design; search below 480 px is a full-screen sheet with a Search header and a Close button.
- Large counts (tokens, calls and similar) show at most 3 significant digits with a k, M, B or T suffix, with the exact value on hover in the web UI and in human-readable CLI output. `--json` and stored numbers are unchanged. The page script budget is 161 kB.
- The domain menu and the phone More menu no longer list the home domain, and a link that names a missing or invalid domain or screen opens the first real domain instead of Home. Home stays one click away on the logo.

### Fixed
- Stats shows a token and spend total as soon as one session reports usage (with a "partial" note), counts every kind of card that reaches done, and attributes per-card cost to the card a session advanced. The unused server-rendered stats page was removed.

### Migration
- None. Bookmarks that omitted a screen and expected General Home now open the first real domain.

## 0.11.1 - 2026-12-15

### Fixed
- The current screen no longer jumps to Home. A `#card=` or `#record=` link opens the drawer on the screen you are on, and a refresh, reconnect or restart keeps that screen. Open spec in the drawer no longer rewrites the page address, and the Board is no longer replaced by an empty card placeholder while a card is open.

### Migration
- None.

## 0.11.0 - 2026-12-15

### Added
- Context screen in the General domain: pitch, stage, current focus and agent guidance with character counters, agent notes with a delete confirmation, and empty, saving, over-limit, 5 of 5 notes and read-only states. Owner actions `context_save` and `note_delete` on `POST /api/action` (write mode only); agents still cannot edit context or delete notes. `GET /api/context` also returns `updatedAt`.
- Orchestrator drawer: "Ask the orchestrator… ⌘J" on Home, and ⌘J (Ctrl+J) from any screen opens a 480 px right drawer (full screen on phones) with suggestions before the first message, proposal cards that state each step and count down to expiry, Confirm and Reject, the six-proposal notice and an offline retry that keeps the typed text.
- `proposal_reject` on `POST /api/action` marks a pending proposal `Rejected` without writing the board.
- First-run checklist on Home: five self-detecting steps with copyable commands (`openboard domain install engineering`, `openboard up`) or links (Open Context, New spec), a progress bar, an "All set" callout and Dismiss.
- Keyboard shortcuts sheet on `?` (fine pointers only) and j/k focus with Enter and Esc on Board, Tasks, Specs, Reviews, Activity and Needs me, with a one-time hint.
- Search shows agent notes and handoffs ("Events and handoffs"), with group tabs, group headers and highlighted matches.

### Changed
- Search is a styled 600 px dialog (full screen below 480 px); Tab and Shift+Tab cycle the visible result groups; Esc clears the query, then closes.
- `GET /api/chat` can report `Rejected` and an `appliedId`; `GET /api/cards/:id/events` includes `outcome` on a runner stop.
- The page script budget is 160 kB (0.10.0: 140 kB) for the five new screens.

### Fixed
- A normal session stop no longer shows as "failed" in the card drawer timeline.
- The search results list has an accessible name (axe).

### Migration
- None. Existing `.board/context.yaml`, notes and chat history load unchanged. Confirm still uses `POST /api/action` with the proposal action, fields, `proposalId` and `via: "web"`.

### Known limitations
- The orchestrator has no Stop control (there is no stop API) and a direct request is not applied without a proposal.
- No Comment action.

## 0.10.0 - 2026-12-15

### Added
- `board_verify` takes optional `criteria` (`{id, state}` with `pass`, `fail` or `na`) and stores each state on the matching acceptance item, so a reviewed card shows "n of m met".
- Standing product context in `.board/context.yaml` (`pitch` ≤ 150, `stage` Idea | MVP | Live | Maintenance, `focus` ≤ 140, `guidance` ≤ 4000) and up to 5 agent notes in `.board/notes/<id>.md`, added with the `board_note` tool (agent roles only). The runner's first prompt and a new primary session include them as data. `GET /api/context` returns them, `openboard doctor` warns on an invalid file and `board_status` shows the stage and focus.
- First-run setup detection with five steps (domain, focus, opencode, spec, runner): `GET /api/setup`, the owner inbox action `setup_dismiss` (stored in `.board/state/setup.json`) and a `Setup: N of 5 done (next: …)` line in `openboard status` until done or dismissed.
- `GET /api/chat` includes up to three `suggestions` from board health and Next up while the conversation is empty.
- `POST /api/action` accepts `cancel` from the owner (note required, applied directly without a proposal), alongside approve, reject and requeue.
- Timeline child rows show a 14 px icon by kind and a time (`+0:41` from the group start, or the clock time). Long labels truncate on one line with the full text in the title.

### Changed
- An `accept` verdict with a `fail` criterion is refused; use `reject`.
- Confirming a proposal after its 24 h expiry returns `expired`, and the chat payload reports it as `expired`. The primary agent can store at most six proposals between owner messages; each proposal names one card.
- Offset times no longer pad the minutes (`+0:41`, not `+00:41`).

### Fixed
- `openboard status` lists a recent error only when it is newer than the board server start and that role's last successful session, so old quota errors no longer show after a restart.
- Copying a built `dist` tree ignores `.stage-*` directories, which removes a race in the install archive step.
- `scripts/release.sh` runs its smoke in its own temporary git project, so it passes from a linked worktree.

### Migration
- No journal or config migration. Boards without `.board/context.yaml` behave as before.
- Clients that matched an expired proposal as `Stale` or `stale_proposal` should use state `expired` and error `expired`.

### Known limitations
- No web UI yet for search, product context, keyboard shortcuts, the orchestrator chat or the setup checklist; the engine and APIs ship first.
- A direct owner request in chat is not applied automatically; the orchestrator still proposes every change.

## 0.9.3 - 2026-12-15

### Changed
- Card drawer, checked against the design on a live board: footer actions use short labels in one row (Approve, Reject, Send back) with a labeled Copy CLI; each state callout has a leading icon and a tinted border; the Blocked callout starts with a capital and its unblock action is a real button; the Done callout has a title ("Merged into <base>" or "Done").
- Acceptance shows "n of m met" on the section label, and only when at least one item was measured.
- Timeline: the filing line ("Filed by You (cli)") and guard groups come from the journal; commands without text read "Ran a command" and glob reads "Searched files".
- Usage files are a quiet disclosure instead of a grey button.

### Migration
- No journal or config migration.

### Known limitations
- Acceptance items are not marked met by the reviewer yet, so a Done card usually shows its criteria without a count.
- No Comment control in the drawer (OpenBoard has no comment action). Not verified on a real phone or with a screen reader.

## 0.9.2 - 2026-12-15

### Added
- A redesigned card drawer, the same from every screen (Board, Tasks, Specs, Reviews, Home, Needs me, Agents, Activity, search and `#card=ID`; `#record=` still works). It is a 480 px right drawer, or a full-screen sheet below 480 px, with a fixed header (ID, kind and domain, title, state badge with "Step n of 4", a five-label stepper, who holds the card and how long it has been in this state) and a fixed footer with the actions allowed for the state plus Copy CLI.
- A state callout comes first: Blocked with its reason in plain words and its next step, Running with the step and the lease time left, Needs review ("Your approval is needed" with the reviewer verdict and what Approve does), Done.
- Sections appear only when there is data: Summary, Acceptance (n of m met), Linked (relation, ID, title, state; never the card itself), Usage and a Timeline grouped per session or guard check, newest first, with one chevron per group, plain labels and "Show older" beyond 20 groups. Missing values are never printed ("n/a", "0 files").
- Loading, error (with Retry) and "no longer exists" states in the drawer.

### Changed
- A role paused on a provider quota is named in Board health ("Paused on quota: reviewer (openai).") and Today and Activity read "Reviewer paused: openai quota" with no raw provider text; the provider item in Needs me shows its guidance once.
- The numbered History list, the double caret and the stuck focus ring are gone; the old drawer markup is removed.

### Migration
- No journal or config migration.

### Known limitations
- The drawer has no Comment button: OpenBoard has no comment action yet. The unblock action in a Blocked callout is the plain next step; the server does not send a structured unblock action.
- Not verified on a real phone or with a screen reader; checked in headless Chrome at 1280 and 390 px, both themes, with axe.

## 0.9.1 - 2026-12-15

### Added
- `openboard doctor` warns under "node on PATH" when `env node --version` cannot run the `bin/openboard` shim, and when node comes from nvm, fnm, volta or asdf (programs started without your shell profile will not find it), with the fix. `install.sh` prints the same note after a successful install. The exit code is unchanged.
- Plain sentences for runner and board events on Agents (Runner events), Home (Today) and Activity, in place of `runner_tool`, `claim_none` and similar names. Identical consecutive rows fold into one with a count, and Today hides tool-call rows.

### Changed
- Opening a card from the Board, Tasks, Specs, Reviews, Home or Agents shows the same styled card drawer as Needs me and search (the unstyled stub drawer is gone); the Activity detail drawer shares its header and body. Close is an icon button, drawer durations read "13 h" instead of "811m 48s", meta that is missing is hidden, History keeps one caret and no stuck focus ring, and waiting reasons no longer show raw names such as `max_concurrent` on cards.
- A provider quota or rate-limit stop is a pause, not a failure. It no longer counts in Board health Failures, the Today strip or Agents "Failed today", and its provider text stays out of those tiles. A role paused on quota reads "Paused: <provider> quota reached. Wait until <time>, or switch the <role>'s model." on Agents and in `GET /api/agents` (reason `quota_paused`), warns on the Blocked check, and sets the status pill to "Paused · <provider> quota" when nothing runs.
- On the Board, a card blocked by a claim guard shows the Blocked pill and its reason, like Home and Needs me.
- With only `openboard web` running, the status pill says "No board server" and the banner explains that actions queue in `.board/inbox` and apply when you run `openboard up`, instead of "Journal stopped".

### Fixed
- Below 480 px the status pill keeps a short readable label next to its dot, at the same 40 px height as at wider widths.

### Migration
- No journal or config migration. Journal event names, `openboard tail` text and `openboard stats` failure kinds are unchanged.

### Known limitations
- Not verified on a real phone or with a screen reader; layouts were checked in headless Chrome at 1280, 820 and 390 px with axe.

## 0.9.0 - 2026-12-15

### Added
- A rebuilt web app at `/` (Preact, signals, Lucide icons and CSS custom properties): one top bar with no left rail, the right-hand icons New, status, Activity, Stats, Agents, theme and search, and a bottom bar only below 480 px. Screens: Home, Needs me, Board, Tasks, Specs, Reviews, Activity, Stats and Agents, plus card and decision drawers, the composer and grouped search, in light and dark at phone, tablet and desktop widths.
- Home: Today strip, Running now, Needs you, Next up in the runner's claim order, Board health, the latest handoff (marked New until opened, remembered per browser) and a short timeline.
- Agents: running, waiting, failed-today and runner counts; one card per active agent with model, provider, elapsed time, lease left, the engine's one-sentence why and the last 4 events; idle roles with their why; runner events. Updates arrive from the live stream without polling.
- States: empty, loading (after 300 ms), view error with Retry, offline, server restarted, expired link, usage stop with Resume, rejected, queued and stalled. Reduced motion turns transitions off.
- `GET /api/agents` rows include `why`, `recentEvents`, `stepLimit`, `lastToolAt` and `lastToolAgeSeconds`. Card events use `{seq, t, kind, verb}` with optional `target`, `durationMs`, `ok`, `reason`, `role` and `session`, and are pushed on `/api/stream` as `event`.
- Waiting reasons `merge_wait`, `step_limit`, `provider_failing` (with the provider status code) and `lease_expired`.
- Session handoff on `board_submit`, `board_hold` and session finish (at most 4,000 characters). The last three are kept per card and the next claim returns the latest with its date.
- Structured work log: `board_log_decision`, `board_block` and `board_unblock`; `board_submit` accepts `files_changed`. Open blocks appear in Needs me as Blocked and on the record.
- Board health (Blocked, Stalled, Failures, Release pace) with a worst-first tag, on `GET /api/health`, the home overview and the read-only tool `board_health`.
- Next up: up to 5 ready cards in the runner's real claim order, on `GET /api/next`, the home overview and the read-only tool `board_next`. The runner and next-up share one function, and reading next-up never writes the journal.
- Activity view page: `range` (24h, 7d, 30d), `filter` (all, you, agents, problems), `q` and `cursor`, with a summary, problems and folded rows.
- Web shots of every main screen at 1280, 820 and 390 in dark and light, and an axe-core run that fails on serious or critical violations.
- Filing a task with no cites warns at file time (CLI, web composer toast and tool) that the builder won't start it until it cites an approved spec or is filed as a spec.

### Changed
- `/next` redirects to `/` for one release. The previous web page and its renderer are removed.
- `GET /api/cards/:id/events` returns `next` when a forward page is cut short.
- `GET /api/activity` returns the activity page when `range`, `filter`, `q` or `cursor` is set; without them it returns `{lines, text}` as before.

### Fixed
- An isolated builder session is created in its worktree and can read, search, edit and run commands there; edits stay in the worktree.
- Usage warnings and `usage.stop` sum the known token counts and costs when some sessions report none, and status shows the total as partial. Before, the stop stayed silently off when the day total was n/a. A day with no known usage at all stays `n/a` and does not trip.
- Decision files render each acceptance item's state; after approval or done an item with no state is checked (`[x]`) instead of left open.
- `openboard file` and the tail keep the full card title instead of cutting it at 60 characters.
- The status pill keeps one height at every width.
- A queued card that a claim guard blocks is shown as can't-start work with its next step (for example "T-3 can't start: needs an approved spec (cite S-n, or file it as a spec)") in `openboard status`, `openboard show`, the views, `GET /api/agents` `why` (reason `guard_blocked`), Needs me, Home and Board health, instead of "no eligible records".

### Migration
- Open `/` with the same `#t=` link; bookmarks to `/next` still land on `/`.
- Clients that read `ts`, `action`, `tool` or `ms` on card events should read `t`, `verb` and `durationMs`.
- A board that stayed under `usage.stop` because one session lacked token counts can now stop on the known sum.
- Old journals and configs load unchanged. No new config key.

### Known limitations
- Not verified on a real phone or with a screen reader; layouts were checked in headless Chrome at 1280, 820 and 390 px with axe.

## 0.8.8 - 2026-12-15

### Added

- A filed decision gets a domain tag: the domain that defines the filing role, or the owner's `--domain` or screen domain when one is given. Decisions filed earlier stay untagged. `openboard list --tag <t>` filters on a tag. Decision views include `tags` and `domainTag`.
- An approved or done decision is written to `decisions/<ID>-<slug>.md`. The slug is taken from the title on the first write. `decisions.commit` defaults to true and commits only that file when the project is its own git work tree and no merge or rebase is in progress. `false` writes the file without committing. A failure is journaled as `decision_file_failed` and does not undo the approval.
- Optional `usage.stop` (`tokens`, `cost`) in `.board/config.yaml`, off by default. When today's captured usage reaches a threshold, the runner starts no new sessions and journals `runner_usage_stopped` once per crossing. Sessions already running finish. Unknown usage stays `n/a` and does not trip or clear the stop. `openboard runner resume usage` (and `board_runner_resume` with role `usage`) journals `runner_usage_resumed` and allows new sessions until the next crossing. Raising or removing the threshold clears the stop. `openboard status` and the needs view expose `{ stopped, key, limit, used, since }` plus `n/a` keys.
- `GET /api/agents` lists one row per configured role: `idle`, `running`, `stopped` or `disabled`, with the live card, session, lease, model and provider when those are known, and the reason when it is not running. `GET /api/cards/:id/events` pages that card's status changes, runner start and stop reasons, and tool calls (`?after`, `limit` default 100, max 500) and omits assistant and tool text. The record view includes the same events (last 100). Queued, held and needs-you cards include `waitingReason`. A failed session, rejection, requeue, check failure or `lease_expired` adds `failure` on the record and on list rows.
- The gate runs `scripts/prerelease-check.sh`. In a temporary copy it renames `## Unreleased` to the next patch heading dated today, bumps `package.json`, and runs the tests that read the changelog or the package version. A failure names those files. The check is skipped when there is no Unreleased section.

### Fixed

- Reloading the plugin in the same process stops that instance's runner sessions with `runner_stopped` reason `plugin_reloaded` (outcome neutral). A stop because another process took the journal stays `demoted`.
- `openboard doctor` and the `openboard up` start lines warn when `.opencode/plugins/board.ts` loads `src/plugin.ts` and an executor has no `isolation: worktree`: edits to `src/` reload the plugin and end the builder's session.
- `openboard doctor` and the config warnings name a role field set only in `.board/domains/<domain>.yaml` (for example `isolation`) that is ignored because `.board/config.yaml` defines the same role.
- `openboard list` and `openboard show` treat a lease whose `expiresAt` is at or before now as expired, including before the writer records it. The phase is `lease expired <time>` instead of a live lease.
- The activity stream test keeps reading the server-sent events until the `npm test` activity line arrives.

### Migration

- No journal migration. Older events and configs stay valid. Existing decisions stay valid without a domain tag. Add `decisions.commit: false` to keep writing decision files without a git commit. `usage.stop` is optional. `plugin_reloaded` is only written for new stops.

## 0.8.7 - 2026-12-14

### Fixed

- `openboard up` installs its SIGTERM and SIGINT handlers before it prints the web address, so a stop at that moment shuts down cleanly and exits 0.
- A runner session stops while it still holds a card's lease, when that lease runs out or the card is cancelled or requeued. The journal records `runner_stopped` with reason `lease_expired`, and the slot can be claimed again.
- The build and verify skills tell the agent to run every command in the foreground, never to start the check in the background, and to run the focused tests that cover the diff when the full check cannot finish inside the lease.
- The status slot is always one icon-sized pill, so Needs me stays put when inbox items are rejected or the plugin drifts. Its menu lists the connection, each rejected reason, and drift.
- The project name is hidden at 820 px and below. The full name stays on the element's title and aria-label.
- The rejected inbox notice keeps the Copy icon and its label on one row. The command text wraps.

### Migration

- No journal migration.

## 0.8.6 - 2026-12-14

### Added

- `openboard up` prints one line at start, and `openboard doctor` warns, when `.opencode/plugins/board.ts` re-exports this checkout's `src/plugin.ts` instead of the installed plugin.
- `npm run sync:skills` copies `templates/domains/engineering/skills` over `.opencode/skills`.

### Changed

- Home and board lists show compact record rows. Needs me cards have one Details disclosure and ask for a note when you choose Reject or Requeue. Record drawers show structured sections, evidence and collapsed History in one scroll.
- Record fields can include a goal, an acceptance list, scope and risks. Needs reasons can include typed blockers. Existing text bodies, string acceptance and string blockers still load. No journal migration is required.
- Needs me has a fixed top-bar button with a global count that excludes queued actions. The domain switcher shows its counts inside the menu.
- + New presets the composer from the open record, kind filter or domain manifest. The composer can file a child with a `part_of` link and remembers the last kind for global screens.
- Existing domain manifests work without the optional `new` and `default_new` fields. Run `openboard domain install <name> --force` to refresh an unmodified bundled manifest. Existing records require no migration.
- The top bar right-hand group starts with New, followed by Needs me, the status pill, and the Activity, Stats and Agents icons.

### Fixed
- Closing the plugin stops its runner and journals `runner_stopped`.
- A lock is not live when that pid is gone or belongs to a different process. A start time that is missing, unparseable, or not the same instant is a different process. `unknown` matches only `unknown`.
- Runner starts stay within `max_concurrent` and `max_per_role` when several wake-ups race and when the same process journals `server_started` again.
- A lease is released as `server_restart` only when that writer is dead or its start time belongs to a different process.
- A session that does not hold a lease cannot file children of that leased record.
- `openboard cancel` without `--note` prints an example command.
- A runner session claims only records whose kind matches `runner.triggers`.
- `openboard status` says a role is not triggered when no trigger matches its records, even if every session slot is full.
- Records can include a goal, an acceptance list, scope, risks and structured evidence. Verification records the verdict and optional minor count. Typed blockers carry the request time, and record views show attributed runner usage. Migration requires no journal changes. Existing records stay valid, and string acceptance and string blockers are still accepted.

### Migration

- No journal migration. Existing records stay valid, and string acceptance and string blockers are still accepted.
- Run openboard domain install <name> --force to pick up the new optional manifest fields in an unmodified bundled domain.
- Run npm run sync:skills in a checkout that edits the engineering skills.

## 0.8.5 - 2026-12-14

### Fixed

- An isolated builder can read, grep and glob inside its own card worktree. Other external directories stay denied.
- With the sandbox on, `read`, `grep` and `glob` may read a saved opencode shell output (`shell/<id>/*.out` under the data directory). `auth.json`, other paths in that directory, and a symlink that leaves `shell/` stay refused.
- Needs me free-text cards keep the lead, a disclosure only when it adds text, the note and the actions within the 12px spacing step. A closed Show more or Full summary is the meta line, not a 44px control.
- From 480 px up, Home and Needs me stay in the top bar. Only later domain tabs move into More, and More hides when it is empty.
- At 390 px and narrower, the project name keeps at least ten characters before the ellipsis, with the full name on the element. The domain label and gaps shrink first.
- Activity row summaries clamp to two lines instead of cutting a word. The full text stays in the row and in the opened steps.
- Activity day headings stay below the sticky header when the filter bar changes its height.
- Opening the legacy Agents URL shows the drawer over Home.

### Changed

- The local gate requires Chrome for browser tests unless `GATE_ALLOW_NO_CHROME=1` is set.
- Plan, build, verify and draft skills require structured needs when a record waits for the owner, with one complete call example. The tool schema says needs is required at an owner gate.
- The top bar New button is the first control in the right-hand group, before the status pill and the Activity, Stats and Agents icons.
- A card worktree symlinks a git-ignored, untracked project `node_modules`. An existing worktree `node_modules` path is left as it is.

## 0.8.4 - 2026-12-14

### Breaking

- The agent shell environment is now stripped to an allowlist by default (`sandbox.env_allow`). Variables such as tokens or API keys that builders relied on must be added to `sandbox.env_allow`.

### Added

- `sandbox.network` (`allow` or `deny`) and `sandbox.env_allow`. `deny` drops the network, including loopback. `openboard doctor` says `network denied` on the sandbox line when that holds, and that same line fails when the deny cannot be applied. `env_allow` is an ok `sandbox env allowlist` line, or a warning when the list contains `*`.
- `general` is always installed. `openboard init` installs it, `openboard domain list` shows it as `always`, `openboard domain remove general` is refused, `openboard doctor` reports it missing, and `openboard doctor --fix` or `openboard up` installs it when an existing board does not have it.

### Fixed

- Read confinement resolves a directory through symlinks before listing it, so a symlinked temp or project path is the same path as its real path.
- Test fixtures clean up fake opencode processes and HTTP sockets. SSE and config watcher tests wait for the expected updates.

### Changed

- Home leads with a Today strip of four cells (sessions with a full-width bar, done, failed, and spend as tokens and cost). The strip links to Stats. On a narrow screen it is two columns and sessions span both.
- Home Working now is one card: a running line with the record chip, roles blocked for the same reason on one row that opens Needs me, and idle roles behind one collapsed line. Per-role idle lines are gone.
- A Home Needs you row is the record chip, the title, the age, and a two-line summary. It has no buttons. Choosing the row opens the record.
- Approval requests and held cards can include a structured reason with blockers and recommended choices. Needs me groups cards with the same cause and confirms which cards the choice applies to. The CLI shows the reason and accepts `openboard choose`.
- The web top bar keeps the logo, domain switcher, domain tabs, Home and Needs me on the left. Activity, Stats and Agents are icon buttons on the right, beside New and the live status. Below 480 px those three icons move to a bottom bar. There is no left rail. Light and dark themes use the same type and spacing scales.
- The logo and an empty URL fragment open General Home when installed. Empty More menus are hidden and single overflow items appear directly.
- Status panels stay open during refreshes. The rejected list shows each ID and reason, with Requeue available for records on writable boards.
- Activity shows one row per card run: a status icon, the card, the title, the outcome and the time, with the summary on the next line. Open a row for the steps, with the clock time, role, model, tokens, duration and the local and UTC time. Runner events fold into one line. One field filters by a role, a card or problems.
- The Stats screen shows a 7 d or 30 d range, four headlines (cards done, median cycle, tokens, spend), throughput, where the time goes, usage by model, and an occupancy strip. With fewer than three finished cards it shows the headlines and `Not enough data for charts yet.` `openboard stats` text is unchanged. `--json` includes `chart`.
- Agent shells keep only an allowlist of environment variables. `OPENCODE` and `OPENCODE_*` are still removed, including when `sandbox.env_allow` is `*`.

## 0.8.3 - 2026-12-14

### Added

- `openboard cancel <id> --note "…"` cancels a record that is not done, including a held or leased one, and the runner will not claim it. A done record stays done.
- `board_claim` and `board_get` show `evidence_check`, the configured check and exit code 0 the leased step needs, when the step requires `tests_pass` and the role has a check. The plan and build skills tell the worker to quote it.
- Filing a task or spec row refuses an acceptance that names a different evidence check than the role's configured one (`check_mismatch`).
- `openboard doctor` lists a full domain that is available but not installed, and a domain installed on a running board is journaled: the "config reloaded" line names it and a `domains` line lists the installed ones, without a restart.
- Installing a domain reports a shared file that is identical as unchanged instead of a conflict. The README and `--help` explain domain installation and safe reruns.

### Fixed

- Approve and reject notes accept 2000 characters. A longer note is `too_large` and the message names that limit.
- `openboard status` and the up waiting line show a full session slot when a role's retry time has already passed, instead of the old failure.
- A session that ends at once with no steps and no claim names the card, the agent, the model, and the prompt error when opencode returned one.
- A card worktree copies `.opencode/agents/*.md` from the main checkout, so an uncommitted agent edit is what the session runs.
- Home Today does not count a model attempt that was followed by a successful fallback start. A fallback list that ends exhausted still counts as failed.
- `openboard status` prints `Recent errors (provider text is data):` only when a row follows. A failure recovered by the next model is left out.
- The Stats occupancy line says `1 session` for one session and `N sessions` otherwise, on the Stats screen and in `openboard stats`.
- The terminal tail orders a batch of events by time and prints one outcome per session.
- The web Stats role line ends with `failures none` when a role has no failures, like the CLI.
- With the sandbox on, `read`, `grep` and `glob` refuse a path outside the project, a symlink found while searching included. `openboard doctor` reports that scope.

## 0.8.2 - 2026-12-14

### Added

- The runner can try an ordered fallback list of models from other providers after provider failures. Roles can override the list, verification keeps its family independence, and switches appear in the terminal and Activity.
- `openboard doctor` prints one `guidance` line per provider a configured role uses: whether the credential is present, the last provider failure in the journal (kind, local time, roles), and one next step. The same line is the summary on Home and Needs you when that provider has paused a role. An auth failure says `run openboard login <provider>`. A rate limit or quota failure says `wait until <reset local time> or switch the role's model`, or `wait and retry` when the error has no reset time. A missing model says `pick a model opencode lists for <provider>`.

## 0.8.1 - 2026-12-14

### Added

- Optional `usage.warn` (`tokens`, `cost`) in `.board/config.yaml`, off by default: when today's usage crosses it, `openboard status`, Home's Needs you list and `openboard up` say so once. Work never stops.
- `openboard stats` totals token use and cost by role, model and provider. The Stats screen shows the same table. A session with no reported usage is `n/a (not reported)`, not zero. `runner_stopped` records the session model as `provider/model` when it is known.

### Fixed

- Each session records the model it ran on, also when opencode does not report one, so usage by model and by provider is filled in.
- `openboard stats` text and the Stats usage table print cost as dollars with two decimals (`$0.14`, or `<$0.01` when a non-zero cost is under one cent). `--json` keeps the raw number.
- A session line says `1 step` for one step and `N steps` otherwise, in the terminal, the Activity feed and the session drawer header.
- The Stats screen and `openboard stats` text show the window in local time with the zone (`since 2026-12-07 07:14 CET (06:14 UTC)`). `--json` keeps ISO timestamps.
- On macOS, `openboard status` shows the writer start in local time with the zone (`started 01:09 CET (00:09 UTC)`), read from `ps` in the machine zone.
- `openboard up` prints the same short local `HH:MM:SS` when stdout is not a terminal. `tail --json` and the observability NDJSON copy keep ISO timestamps.
- While nothing is running, `openboard up` prints a status line only when its text changes. A running line still prints each minute.
- Token totals use one form: `725`, `12.3k`, `725k`, `1.3M`, in the terminal, the activity feed, the session drawer and the Home Today strip.
- `openboard approve` prints the full summary, omits an empty evidence line, and without a terminal refuses before the card with `Run: openboard approve <id> --yes`.
- Activity labels submissions with their summaries and reserves “sent back” for rejections.
- Activity claim rows show the record and role once, alongside the claimed step.
- Session drawer tool times use the browser’s local timezone.
- Activity tool targets abbreviate 40-character Git object IDs to seven characters and continue to redact credentials.
- Open sessions are marked interrupted when `openboard up` stops its server or starts a replacement. Activity and Home Working now show the interruption.
- The web screenshot fixture installs the Projects domain so it can file a release.

## 0.8.0 - 2026-12-14

### Added

- Activity is one log: journal events and session lines share a clock, a role and a sentence. Finished and failed sessions are a single line that opens the session drawer. Problems includes failures, idle stops, step-limit stops and runner refusals, with the cause and the next command. The Failures screen is gone from the web navigation; `#screen=failures` and its key open Activity with Problems selected. The session drawer reuses the record drawer. When opencode is reachable, the read-only `session` RPC returns that session's tool parts (text parts only when `observability.show` contains `text`), at most 200 parts and 2 KB each. Otherwise the drawer reads the activity file and shows `opencode session export <id>`. Home Working now rows open the same drawer.
- The web Home page shows a Working now panel (one row per running session, or each role's waiting reason) and a Today strip (sessions, cards done, failures, tokens). The agents drawer lists running roles first, with that role's sessions today. `GET /api/activity` and an `activity` event on `/api/stream` follow `.board/state/activity/`. Assistant text is included only when `observability.show` contains `text`.
- `openboard up` and `openboard tail` share one live stream: session, tool, flow and status lines at `quiet`, `normal` or `verbose`. Optional `.board/config.yaml` `observability` sets the level, the groups (add `text` to record and show model text), activity retention and an NDJSON copy of the lines. `tail` adds `--role`, `--card`, `--session` and `--json`.

### Changed

- `npm run typecheck` checks the TypeScript in `src/`.
- Tool targets in the activity log are stored relative to the project or the card worktree. Paths outside stay absolute. A shell command keeps its text, with a leading project or worktree root shortened the same way, and the 80-character cut still applies after that.

### Fixed

- `openboard init` in a linked git worktree stops and writes nothing, in that worktree or in the main checkout. `domain install`, `remove` and `upgrade` do the same from a linked worktree. Run them in the main checkout or in a separate clone.
- `openboard domain install <name> --force` replaces a file that is already there but that OpenBoard did not install. Without `--force` that file stays, and the reason tells you to use `--force`.

## 0.7.4 - 2026-12-14

### Added

- Several roles paused for the same provider login are one line in status, tail, the web Needs you and activity views, and the session title. Each role line in status still names that role.
- A login done outside OpenBoard resumes those roles on the next sweep when the stored credentials change. `openboard up` and `openboard doctor` warn once when a configured provider has no stored credential.
- Runner sessions append a local activity log at `.board/state/activity/` (start, claim, tool, optional assistant text, and stop). The writer prunes day files older than 14 days. Stop lines and `runner_stopped` diagnostics include model, token counts and cost when the session info has them.



### Fixed

- `openboard status` shows when the writer started in local time with the zone, and UTC when that differs (`started 01:09 CET (00:09 UTC)`).
- One save of an agent file logs `agent files changed` once.
- When an agent `model:` line changes, `openboard up` runs `opencode reload` and logs `reloaded opencode: <role> model changed`. If reload fails, or opencode is not available, the log tells you to run `opencode reload` or restart `openboard up`.
- `openboard up` refuses to start when an opencode process it did not start holds the journal. The message names the pid and command. `openboard stop --force` stops it, or `opencode service stop` when that command is in `opencode --help`. `openboard doctor` names the same holder.
- `openboard status` no longer prints `claimMs` on a role line. The number stays on `board_status`, the agents view, and `runner_stopped`.
- The engineering planner files one spec for what was asked. Tests stay in that spec. A second spec, or a spec attached as a child, is refused. `planner.split_tasks` still files tasks.

## 0.7.3 - 2026-12-14

### Added

- `openboard doctor` audits git: it names a shared `.board` or `.opencode` path that a `.gitignore` rule hides and a local path that git tracks.
- `max_children` per role caps the linked records one call may create (strategist 0, others 10 by default), and the product domain has its own `draft` skill, so one brief gives one record.
- `openboard backup <dir>` copies the verified journal to a directory.
- `journal: { commit: true }` in `.board/config.yaml` opts in to committing the journal.
- `openboard login <provider>` runs `opencode auth login` and resumes the roles paused on that provider.
- `openboard stop [--force]` stops the running `openboard up` (including one started from a subdirectory or linked worktree of the board) or an opencode serve it left behind, and names any other holder. It still stops `up` when that holder is left alone. `--force` stops the holder as well, and only after the holder's start time matches at the moment of the signal. `doctor --fix` names the holder (pid, command, start) and points at it.

### Fixed

- Every runner hint and the running line is in English.
- `doctor --fix` drops every root `.gitignore` line that hides a shared path, including duplicates and overlapping patterns, and keeps local rules when `journal.commit` rewrites that file. `doctor` reports a local path still in the index after it is deleted, and it suggests `--fix` only for the root `.gitignore`.
- Correct opencode session export and model reload hints, report recovery after invalid config saves in the logs and the web activity feed, and clarify shell use in domain agent prompts.
- `openboard backup` writes the verified prefix (a torn last line is left out) and does not replace an earlier copy in the same directory.
- A role whose model opencode does not list is paused before a session starts, with a hint to set another model; `doctor` and `up` warn about it only while `runner.require_configured_model` is on. A `provider.no-route` error, including one while the prompt is sent, pauses only that role, keeps the daily session and the breaker clear, and other roles still start. Saving the corrected agent file resumes the role. A relative `OPENBOARD_OPENCODE_BIN` is the path you started from. A nested `provider` field does not skip the catalog check; a top-level key does, including one written with a JSON escape.
- Truncated text no longer ends in half of an emoji (a `�` in summaries, logs and status).
- `status` names a waiting record only on the roles that can write its kind, and no longer shows a session left open before a restart as running.
- `file` prints a sentence, and a record sent back by a verify reject prints the reason and the round.
- `init` and `doctor --fix` ignore `.board/log/` by default, plus staging directories and `.bak-*` backups. `doctor` warns when the journal is tracked and names `git rm --cached`; it never untracks it.
- A tool call clears `no claim yet` on the live `up` pulse.
- Times in `up`, `tail`, `status` and `doctor` use your local zone with its abbreviation, and UTC when the two differ (`retry at 21:01 CET (20:01 UTC)`).
- The startup banner no longer says a role is "waiting to start", the pulse says when a running session has not claimed a card yet, and the approval preview omits an empty evidence line.
- A provider login failure (opencode 2.5 failed idle with `provider.auth`, `invalid_grant`, expired token) ends the session at once with the provider named and pauses only the roles on that provider, with no retry or daily-session use, instead of a vague `no_progress` after 60 s.
- `openboard up` stops its opencode on SIGHUP, crashes, and startup errors after the serve is spawned. It records the serve in `.board/state/up-serve.json`, and the next `up` stops a serve left by a killed `up`, waiting until the process that still holds the journal has exited. A serve record another `up` writes during that wait is kept.
- `openboard approve`, `reject` and `requeue` print the new state, or say the item is still queued when the server has not applied it.
- `openboard show` prints verification evidence stored on the last verdict or the submission it judged.
- Doctor treats a gitignored journal as local. A journal that is neither tracked nor ignored still warns.
- Tail and `openboard up` include a held reason, and they print a provider status only when it is an HTTP error.
- The `openboard up` pulse names the retry time and the cause of the stop that set that backoff. A stop with no cause says `unknown`. A suspended role names its cause.

## 0.7.2 - 2026-12-13

### Added

- `openboard up` explains why queued work is idle in the startup banner and pulse.
- OpenBoard reloads board settings, workflows, and domains live and keeps the last good configuration after an invalid save.
- Runner stop diagnostics report claims, tool calls, elapsed time, and a sanitized assistant reply. `openboard up` shows runner claims and names running sessions in its pulse.

### Fixed

- Role prompts permit Git and test commands for verification within existing permissions. Doctor detects stored OpenCode provider credentials even when `auth.json` is missing.
- Runner failures recognize named opencode provider errors and explain where sessions stopped without progress.
- Ended runner sessions report failures as soon as opencode confirms completion. An inconclusive wait gets a short grace for streaming activity.
- New boards use class runner limits. `doctor --fix` backs up the config and removes legacy global overrides when class limits are present.
- Doctor reports stop files, suspended roles, ignored runner keys, and missing agent models. `doctor --fix` restores missing runtime directories and backs up `.gitignore` before appending missing runtime entries.
- Doctor warns when global runner step or idle limits override configured class limits and names the affected classes.

## 0.7.1 - 2026-12-13

### Changed

- The runner is enabled by default, including on boards without a `runner` config key.

### Fixed

- Doctor warns when runner triggers restrict automatic starts. `doctor --fix` backs up the config and removes the legacy trigger.

## 0.7.0 - 2026-12-13

### Added

- `openboard signal` queues local signals from configured sources and deduplicates ops incidents by source and signature while they are open.
- `openboard stats` reports owner filings and approvals by owner or policy, grouped by record kind.

## 0.6.1 - 2026-12-13

### Fixed

- Worktree builders claim their assigned cards and report progress to the principal runner.

### Verified

- Verified two overlapping builder sessions with separate worktrees, branches and leases on opencode 2.5.0 on Linux.
- Verified independent task completion, journals, and projections for two repositories served by one opencode 2.5.0 server on Linux.

## 0.6.0 - 2026-12-13

### Added

- `board_claim` and `board_get` return the last five validator rejections as `review_notes`, including loop exhaustion. The engineering build, plan, and verify skills read them alongside owner notes.
- Opt-in runner signals file an ops incident when failed runner stops for the same role and cause reach `runner.signals.incident_after` in a UTC day. Incidents deduplicate by signature while their workflow is open, and approval triggers the existing handoffs to engineering and product. Once an incident closes as approved, done, or failed, a later failure can file again if that UTC day's count meets the threshold. `openboard doctor` reports whether signals are enabled.
- `openboard stats` accepts an inclusive `--until <iso>` bound and reports per-role verifier rejections and median lease cycle time, including roles that verify outside runner sessions.
- Runner occupancy and parallelism include the portion of a session within the stats window even when its recorded stop comes after `--until`.
- Bundled assets: app.css 42 356 B (budget 44 000), app.js 127 070 B (budget 130 000).

## 0.5.0 - 2026-12-13

### Added

- `openboard --version`, `-v`, and `version` print `openboard <version>` and exit 0. No project is required. `openboard --help` lists them.
- `openboard worktree check <id>` exits 0 when the card branch changes nothing under `.board/` or `.opencode/`, and exits 1 naming those files otherwise. It also exits 1 when git cannot compute the diff. `openboard doctor` warns `self-hosting: runner from <path>` when the running CLI resolves inside the board checkout.
- Optional `approvals` in `.board/config.yaml`. A delegated kind closes its gate when a validator finished the step before it, no keep rule matches, and publication guards pass. The closing event is the same `advanced` transition as an owner approve, with `by: policy`. An absent policy leaves every gate with the owner. `openboard doctor` prints the policy or `approvals: every gate needs the owner`.
- Ops domain is full: kinds `deployment` (`Y-`), `incident` (`H-`), `audit` (`A-`) and `report` (`Q-`), with deployer, observer and auditor. An approved incident files one engineering spec row and, when product is installed, one product feedback, each with a ref to the incident. An auditor in the deployer's model family cannot accept that deployment.
- Bundled assets: app.css 42 356 B (budget 44 000), app.js 127 070 B (budget 130 000).
- Daily failure circuit breaker. `runner.breaker.max_failures_per_day` defaults to 10 (`0` turns it off). When that UTC day's failed starts and provider `resource_exhausted` causes reach the cap, the runner writes `.board/runner.stop`, journals `runner_breaker_tripped` with the count and cause, and a Needs me item says `openboard runner resume <role>`. An owner resume (`openboard runner resume` or the web action, `via` `cli` or `web`), `runner_breaker_reset`, or the next UTC day clears the count and a breaker stop file. A `runner_resumed` from backoff, a config change, or a model change keeps the day's tally. Needs me, `openboard list --needs-you` and `BOARD.md` follow that UTC day. The runner journals `runner_breaker_reset` when the day rolls over.

## 0.4.2 - 2026-12-13

### Added

- Canonical domain names `engineering`, `projects`, `product`, and `ops`. Legacy `code` and `pm` IDs still work. `openboard doctor --fix` migrates installed descriptors and keeps local edits.
- `openboard up` writes structured journal logs, with `--quiet` and `--verbose`.
- General domain with a read-only Primary orchestrator agent. It answers board questions and proposes actions for owner confirmation.
- Home screen with Pulse, chat, and proposals. Chat history is stored under `.board/chat/`.
- Agents drawer and New drawer. Safe `ui/` primitives for the Home screen and the Agents drawer.

### Changed

- Page, card, and inset surfaces use three elevation levels.
- The web file action accepts every board record kind, an optional domain, and up to eight record references.
- Bundled assets: app.css 42 356 B (budget 44 000), app.js 127 029 B (budget 130 000).

### Removed

- Compact toggle. The desktop right rail is gone; runner controls, writer status, and recent activity stay on Agents at every width.

## 0.4.1 - 2026-12-12

### Changed

- Shipped agents default to `openai/gpt-6.2-sol` for validators, `xai/grok-4.7` for the builder, and `xai/grok-4.5` for managers.
- Brief-to-epic and epic-to-spec-row handoffs carry source context, acceptance criteria, fields, and a source ref.

### Added

- `openboard file` accepts repeatable `--field` and `--ref` flags, and `board_file` accepts refs.

### Fixed

- `roadmap-planning` now runs with PM roles (roadmapper draft, challenger review, and owner approval). Roadmap review uses the roadmapper role, and release checks include epic tasks connected through spec rows.

## 0.4.0 - 2026-12-12

### Added

- Domains: `pm` and full `product` ship beside `code`. `domain.yaml` gains optional `owns`, `screens` (board / list / timeline) and `handoffs`. One writer per kind across installed domains; install and doctor refuse or report overlaps.
- Records: optional `refs: string[]` (validated ids) round-trip through files, journal and replay. Handoffs file the target kind with `refs: [sourceId]` when the source is approved or done; idempotent across restart and journal replay; skipped when the target domain is not installed. A pending handoff is derived (source approved/done, target domain installed, no downstream ref), shown by `doctor`, and retried on sweep/open without new event types.
- Views: additive `domains` and `records` (records rows carry additive `fields.date` / `fields.order` for timeline sort); additive `domain` on needs items and activity events. `NAME_LOCK` / `VIEWS_CONTRACT.md` updated.
- Web: with 2+ domains, a domain switcher after the brand (badge counts), domain chips on Needs me and Activity, and manifest screens via three generic layouts. With `pm` installed, Roadmap and Releases come from pm screens instead of More. Single-domain boards keep the v0.3.4 tabs and markup.
- Product domain ships `strategist` / `analyst` / `critic` agent templates; code gains `decision-record` so every owned kind has a default workflow.
- `openboard doctor --fix` migrates embedded v0.3.4 PM roles into the `pm` domain when they match the template; customised roles are reported, not overwritten.

### Changed

- Fresh `openboard init` still installs only `code`; PM roles leave `templates/board/config.yaml` (and their agent files leave the shared opencode agents folder) for the pm domain.
- Filing an owned kind without `--workflow` picks the owning domain’s first matching workflow (schedule / `file:` workflows stay opt-in by name).
- Web: spacing polish — shared `--gutter` for top/context/stage, status-pill and filter segment rhythm, list/timeline/Needs me/Activity alignment; domain label never truncates (project name yields first); mid-width nav keeps `--space-1` gap and `--space-2` padding on one row; detail drawer drops panel focus outline, keeps six tabs on one row at 480, Approve/Reject `--space-2`, drawer/composer padding `--space-5`/`--space-4`; `#project` divider uses equal `--space-2` sides (desktop) and equal `--space-1` sides at <=720px matching `.identity` gap; domain chip matches type pill height. CSS build whitespace-minified like JS. Bundled assets: app.css 39 292 (budget 45 056), app.js 118 499 (budget 125 KB).

## 0.3.4 - 2026-12-12

### Added

- Web: keyboard list cursor (j/k, Enter), approval shortcuts (a/r then Cmd/Ctrl+Enter), a full `?` shortcut sheet, and a client-side `/` quick-jump over loaded cards and Activity (`Searching N loaded items`).
- `openboard web --open` opens the printed fragment URL in the default browser after the server starts (injectable opener for tests; failure warns and keeps serving).

### Changed

- Web: sticky top bar puts nav tabs inline with brand and actions; screen filters sit in a thin context bar under the header; per-screen titles are visually hidden; Board opens on All when the default kind filter would be empty.

### Fixed

- Linux bubblewrap: `wrapShell` splits `OB_SB_ARGS` on newlines under dash/bash (command substitution no longer empties `IFS`), and `sandboxUsable` / `openboard doctor` probe the real wrapped invocation.
- Inbox and web file actions keep multi-line bodies (newlines and tabs); other C0/C1 controls stay rejected, and titles remain single-line.
- Activity actors use by/lease/last roles (`You` / `You (web)` / `You (cli)`, `Runner`, `System`) and optional event titles; claimed/advanced/held follow the active lease; filters are All / You / Agents / Problems with a Show system events toggle (off by default); `inbox_refused` and overlay rejections stay visible as Problems; the rail hides the same system rows; `countNewActivity` matches visible rows.
- Needs commands come from park helpers: gates keep approve/reject; held and blocked cards expose requeue only. Non-gate awaiting_approval park reason shows the question summary.
- Web: `countNewActivity` accumulates new row keys while scrolled away so the pill never drops when earlier events leave the activity window, drops keys that no longer match the filter or Show system toggle, and keys overlay `inbox_refused` rows by request id so refreshes do not inflate the pill; pasted URL token extraction; 401/403 kill auth instead of retrying; Offline/reconnecting wins over the rejected banner and flips within seconds on `navigator.onLine` / stream failure; empty Needs copy depends on runner state; `GET /favicon.ico` returns 204 without auth.
- `openboard status` keeps the journal runner while a server holds the lock, and mentions `OPENBOARD_RUNNER=1 is ignored` only when that env is set.
- `openboard up` SIGTERM stops the process group so a second up can take the lock cleanly.
- `scripts/release.sh` probes tar for `--no-xattrs` / `--no-mac-metadata` (macOS bsdtar) and expands the flag array safely under bash 3.2 `set -u`.

## 0.3.3 - 2026-12-12

### Added

- Web: `GET /api/inbox` returns writer liveness, optional plugin drift, and queued / refused / done / unreadable inbox items; `/api/stream` emits `event: inbox` when the inbox tree changes.
- Web: `DELETE /api/inbox/<requestId>` cancels a waiting web-deposited item (same Origin / Sec-Fetch-Site / token / rate checks as `POST /api/action`).
- Web: Needs me shows server-driven queued, stalled and refused states, cancels a queued web item, and keeps relative times live; Activity is newest-first with local day headings; Reject requires a note before it posts.
- `openboard up` and `openboard web` warn when `.board/install.json` drifts from the running CLI package; `openboard doctor` reports the drift with `openboard doctor --fix`.

### Changed

- `POST /api/action` dedupes approve / reject / requeue against waiting web items (200 `duplicate`, or 409 `already_queued` for a different action on the same target) and returns `requestId` on 202.
- Reject with an empty or whitespace-only note is 400 `note_required`.
- Web: token-based visual overhaul on `html[data-theme]` (graphite palette, soft mixes, type/spacing scales), SVG icon sprite, three-way system/light/dark theme, shell (56 px header with project name, status pill, collapsible runner rail, mobile bottom bar), Needs me / Board / Activity / Agents / Failures / Stats restyle, record drawer and composer as 480 px panels, keyboard polish (segmented Note action), activity filters and evidence tabs, Needs me expand toggle, type filters, sticky mobile actions, ui-spec conformance (Offline danger pill, active nav surface-2, Agents-only rail below 1100 px, independent Board column scroll, Runner controls only in rail), rail writer/recent-activity blocks, Activity `N new events` pill and Load older (200), Stats builder accent bars, rejected reasons in the status menu. Bundled `app.css` / `app.js`: app.css 24 142 (v0.3.2), 25 357 (post-#42), 38 134 (final); app.js 64 782, 83 356, 97 355.

## 0.3.2 - 2026-12-11

### Added

- `openboard up` starts `opencode serve` in the project and `openboard web` together, prints one status block, and stops both on Ctrl+C. It reuses an opencode that already holds the board and never signals a process it did not start.
- Web: a `+ New` button in the header (key `N`) opens a New record dialog with a Spec / Task switch, field counters, inline validation and a queued state.

### Changed

- New boards ship `runner.enabled: true`. Boards without a runner block stay off; `openboard doctor` warns and `doctor --fix` adds it. An explicit `enabled: false` is never changed.
- `openboard web` prints a short URL with one token (`#t=…`). In write mode that token also authorizes the inbox-only actions; `--read-only` still refuses writes. Existing `--token-file` files keep working.

### Fixed

- The opencode server takes the journal lock at startup even when the runner is off, so `openboard status` and `openboard web` no longer say no server is writing while opencode runs. `openboard status` names the writer, or says that no server holds the board.

## 0.3.1 - 2026-12-11

### Changed

- `openboard web` is now writable by default on loopback; `--read-only` opts out and is required on a non-loopback host; `--write` is a no-op alias; and in write mode the CLI commands of a Needs me card are folded under a "CLI commands" disclosure below the action buttons.

### Fixed

- Web: the stopped and missing-token banners keep their command and Copy button on the text line, use a small radius and no longer push the theme toggle onto its own row; the failures remedy keeps its command inline; Needs me evidence entries are spaced; Reject and Requeue show a border.
- `scripts/release.sh` sets `COPYFILE_DISABLE=1` so a macOS archive carries no `._*` entries.

## 0.3.0 - 2026-12-11

### Added

- Web: dark and light themes, a stats ledger, a runner rail, expandable Needs me cards, and persistent action toasts.
- Web: record text keeps its line breaks, and each approval command has its own Copy block.
- `openboard web --write` (loopback only) prints a separate write token. The page keeps it in `sessionStorage` for 30 minutes and can approve, reject or requeue a Needs me item, file a spec row or task, and start, stop or resume the runner. `POST /api/action` only queues a `.board/inbox/` item; the writing server applies it with `via: "web"`. A stale approval is refused.
- `openboard doctor --fix [--dry-run]` applies an `init --force` plan, keeps files you edited, and adds `task` to `roles.planner.writes` after writing `.board/config.yaml.bak-<version>`. `--dry-run` prints the plan and writes nothing. The TUI plugin, providers and tracked state files stay report-only.
- `npm run test:tear` runs `@anomaly/tear` model tests for the lease, the journal writer, runner limits, the inbox and the dependency gate.

### Fixed

- The planner files all the tasks of an approved spec, in as many `board_file` calls as it needs, and no longer asks for a split after approval.
- Forced runner starts are serialised, so overlapping ones cannot exceed the session cap, and a live session that stopped waiting gets its idle window before a `no_progress` stop.
- Overlapping inbox drains no longer apply the same item twice.
- A card that depends on a card whose worktree branch was deleted before merge keeps waiting until the commit that card submitted is in the base branch.
- A rebuild writes each output file in a staging directory inside `out` and renames it into place, so a concurrent build never exposes a half-written file.
- Lock advice for a live opencode holder says to check that pid, leave it running, and use `openboard file`, `approve`, `reject` or `requeue`. Any other holder is still "Stop that process, then start opencode again."
- An inbox request that no opencode server applies says why and how to apply it.
- `openboard init` in a git worktree prints that it installs into the main checkout.
- The config template says `isolation: worktree` is supported.

## 0.2.0 - 2026-12-11

### Added

- Web: all copy in English from one module; absolute times say UTC; the reply block explains that the page is read-only.
- Web: phone tab bar with Needs me, Board, Agents, Activity and a More sheet; no horizontal scrolling.
- Web: `debug=layout` accepts `scheme=light|dark`; `scripts/web-shots.mjs` takes 42 shots in both schemes.
- Web: spacing by tokens, content capped at 72rem, tabular figures; a token that arrives by `hashchange` leaves the address bar.
- `openboard file`, `approve`, `reject`, `requeue`, `start`, `runner stop` and `runner resume` write `.board/inbox/` and do not call a model. The writing server applies each item once (`via: "cli"`). With no server the CLI exits 2 and leaves the item queued.
- `openboard board` prints the shared read-only views. `views()` in `src/views.ts` is the only calculation. Names and bounds are in `docs/VIEWS_CONTRACT.md`.
- The TUI plugin shows those views from the read-only `view` and `status` RPC. `/board` opens the menu, Needs me first. Approve and Reject are a form reply when a form exists. Screen paint and keys are not verified (`docs/TUI_NOTES.md`).
- The desktop client registers a side panel of the same views, plus `/needs-you` and a title-bar count. `doctor` reports the bundle hash and does not say the app works (`docs/DESKTOP_NOTES.md`).
- `openboard web` serves a read-only page. It does not take the journal lock and it does not call the opencode server. A bearer token is printed once in the URL fragment.
- One `.board` in the main checkout. A card with `isolation: worktree` gets one worktree and one `board/<id>-<slug>` branch. The person merges. Snapshot format is 4 (a `worktrees` table). Format 3 still loads.
- A board card carries `work` from the journal only: branch, worktree path, and the submitted commit truncated to 7 characters.
- After `human.approve`, `spec-change` continues with `planner.split_tasks`. The spec stays `approved`. Submit is refused until a task cites it.
- The owner can send a parked record back with `board_requeue` and `/requeue`. The note is returned as `owner_notes` to every role that claims the record (see the `owner_notes` entry above).
- A writer that takes over releases `leased` records whose claim belongs to an earlier server (`lease_released`, `reason: "server_restart"`). The next claim gets `resumed_from`.
- opencode 2.5.1 is a verified version (`src/versions.ts`). `openboard doctor` prints `ok` for a verified version and a warning for any other. That line is never `FAIL`.
- The sandbox hides credential paths from agent shells. `sandbox.allow_read` puts one back and is logged on `server_started`.
- Seatbelt does not grant `/bin/ps`. When that call is denied the lock stores `start: "unknown"` and compares the pid only.
- `openboard stats [--json] [--since <iso>]` reads the journal without the lock: finished task timings, human wait kept apart from machine time, sessions per role, and real parallelism (`test/stats.test.ts`).
- A `parallel` profile is documented in `docs/OPERATING.md` (Parallel profile). It is off by default.
- `board_get` and `board_claim` return `owner_notes` (requeue, reject and approve notes) for every role. They are read from the journal, so snapshot format 4 does not change. `approve` keeps its note on the transition event (`test/owner-notes.test.ts`).

### Changed

- A card whose dependency's worktree branch is not merged into its base now waits (`waiting: merge <branch> into <base> first`) instead of starting on a base without that code. A squash or rebase merge keeps the card waiting until that branch is deleted.
- A free lock is taken even when the 2 second budget has elapsed (`test/lock.test.ts`).
- `openboard status` says to check the pid of a live opencode process, not to stop it (`test/status_advice.test.ts`).
- `openboard web` installs its shutdown handlers before it prints the URL.
- `scripts/web-shots.mjs` exits 1 when Chrome starts without a DevTools port or a page target (`test/web_shots.test.ts`).
- The torn-journal, phone-form and domain-install spikes wait until the server is the writer.
- A server without `runner.enabled` does not take the journal lock until the first write. A reader retries and becomes the writer after the holder exits, including after `SIGKILL`.
- The runner starts when `runner.enabled` is true. `OPENBOARD_RUNNER=1` is ignored. `OPENBOARD_RUNNER=0` stops it.
- An executor stays at one session unless `isolation: worktree` is set. `idle` and `limit` are not failures. Three without progress suspend the role. `runner.triggers` chooses which eligible steps start.
- A runner session stops with `model_mismatch` when the live model is not the configured one, unless `runner.require_configured_model` is false.
- Snapshot format is 4. Format 3 and format 2 snapshots still open. Format 2 rebuilds runner state from the journal. An unknown or newer format is ignored and the journal is replayed (`docs/DESIGN.md`, Snapshot format).
- `openboard status` names tasks waiting behind a parked record, and a reader shows `lease expired (not yet recorded)` without writing that event.
- A Needs you line in `BOARD.md` is at most 240 characters. `openboard show` keeps the full text.
- The installed builder refuses `opencode` in any shell command, including `opencode --version`.

### Security

- `/approve` through the owner agent is mediated by a model. The deterministic paths are the approval form and `openboard approve --yes` (`docs/THREAT_MODEL.md`).
- When the lock holder is a live opencode server, `openboard status` says what to check. It does not tell you to stop that process.
- Runner sessions answer shell themselves only when the sandbox is on. Three identical refusals stop the session as `permission_denied`.
- The permission `evaluate` hook cannot change `save` or replace `resources`. An interactive "always" reply can allow every shell. `doctor` warns.

### Known issues

- D26-OB19-4: the reviewer leaves temporary git worktrees. Remove them with git after review.
- D26-OB16-1: `/approve` by the owner agent is mediated by a model. Use the form or `openboard approve --yes` (`docs/THREAT_MODEL.md`).
- D26-OB19-3: two executor sessions on one tree were not reproduced. The OB19 journal shows `runner_stopped` for builder `ses_d9f6f86…` at 15:54:32.600Z and the next `runner_started` (`ses_d9f56295…`) at 15:54:33.042Z, with no event of the old session after the stop and no double lease. No guard was added; `test/runner.test.ts` keeps the one-session invariant.
- D26-OB19-5: fixed. A card is claimable only when every `depends_on` target is `approved` or `done`. Limits: the dependencies of a target are not followed, and the planner is not forced to declare `depends_on`.
- `model: "cli"` is a placeholder on a forced start. The lease and the views can show it instead of the agent's model.
- D26-OB22-1: fixed. `openboard init` inside a git worktree installs into the main checkout and prints that it does.
- While the runner is off, an approval form is not reissued after a server restart until that process is the writer (the first write). Workaround: any write, or `openboard runner resume`.
- TUI select `value` and `current` are not length-bounded and do not strip LF (`clients/tui/index.ts`). Titles and alerts are bounded.
- `formsFor` matches `Approve ${id}:` after `plain()` on the id, so a hostile id can miss the form and fall through to `/approve`.
- `openboard doctor` warns when a card worktree has a `.board/log` newer than the main journal; that branch has no dedicated test (`src/cli.ts`).
- `openboard verify` after two runner sessions in parallel on two worktrees has no dedicated test; the parallel runner path is covered without `verify` (`test/worktree.test.ts`) and two live sessions were not run (see Not verified).
- An empty column header is still the mark plus the label (`✓ Done · 0`). The compact `Done · 0` label was not applied. `src/web/` is out of this prep.
- Seatbelt cannot limit a card session's writes to `refs/heads/board/<id>*`: `refs/heads/board/*` and `objects/` are shared by all card sessions (`docs/THREAT_MODEL.md`).

### Not verified

- TUI paint and keys (`docs/TUI_NOTES.md`).
- The desktop panel in OpenCode Desktop (`docs/DESKTOP_NOTES.md`).
- A real phone and a tunnel.
- The bubblewrap profile on Linux.
- Two live opencode executor sessions in parallel on two worktrees.
- A real model end to end.
- A person's look at the web page, the TUI and the desktop panel: layout and taste were checked only through headless Chrome captures and tests.
- Unload of the project after 60 minutes of inactivity (not measured).
- The `refs/heads/board/<id>*` limit under Seatbelt.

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
- Runner: `max_sessions_per_day` counts a UTC day (`src/runner.ts`, `docs/DESIGN.md`). `roadmap-planning` (a `file:` flow entry) is refused with `workflow_unsupported` (`test/projects.test.ts`). Lease renewals are not journaled, so the displayed expiry can be behind the in-memory one (`docs/DESIGN.md`). The runner refuses to run without an enforced sandbox, including when `OPENBOARD_UNSAFE_NO_SANDBOX` is set (`test/runner.test.ts`).
- `t7_second_machine` still loads the old spike view (`spikes/client-plugin/boardview`, `spikes/tests/t7_second_machine.mjs`). The supported view is verified by `t18_clients_push` (`spikes/tests/t18_clients_push.mjs`).
- No real model, real phone or second machine was used (`docs/DESIGN.md`, `spikes/REPORT.md`). Options C (several machines) and S1 (paid) are non-goals (`docs/DESIGN.md`, `spikes/PLAN.md`).
- The shell permission prompt shows the Seatbelt or bubblewrap profile. The command is at the end of that text. opencode does not give the plugin a separate display string (`README.md`, `docs/OPERATING.md`).
- A model that matches no `families:` pattern is `unknown:<provider>`. Two such models from the same provider are one family, so verification is refused (`src/config.ts`).
- A reviewer of the same family can claim. `same_family` is refused only at verify. The lease lasts `lease_minutes` until then. `openboard doctor` warns (`src/cli.ts`).
