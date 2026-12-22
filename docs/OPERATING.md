# Operating OpenBoard

Day-to-day use of one project. The journal `.board/log/events.ndjson` is the truth. Projections and the snapshot are rebuilt from it.

## Start and stop

Start opencode in the project directory. The plugin `.opencode/plugins/openboard.js` loads with the server. Scripts should use `opencode serve`, or `opencode` with `--standalone` or `--server`, because a plain `opencode` also starts a background service (`docs/DESIGN.md`).

`opencode serve` generates a password. A client or a probe that does not have it receives HTTP 401 and no other explanation. `openboard status` and `openboard tail` read the journal files, not that API, so they do not need the password.

Stop by stopping that opencode process. The journal is append-only and fsynced per line (`src/events.ts`), so a crash loses at most a torn last line.

`openboard` itself is not a server. `openboard --version`, `-v` and `version` print `openboard <version>` and exit 0 with no project. `openboard list`, `show`, `board`, `tree`, `verify`, `rebuild`, `export` and `doctor` never write `.board/log/` (`src/cli.ts`). `openboard show` follows `last verify:` with one indented `evidence:` line from that verdict, or from the submission it judged. A later submission is not used. The rejection that exhausts the review loop is that verdict, including when the journal records it as `held` or `failed` with a `loop_exhausted:` reason. The text is cleaned and cut to 400 characters.

The shell permission prompt shows the wrapper, `sandbox-exec -p "$OB_SB_PROFILE"` on macOS or a split of `$OB_SB_ARGS` for bubblewrap, and the command the agent typed as the last quoted argument. opencode does not give the plugin a separate display string (`src/plugin.ts`, `README.md`). The rules are still evaluated on the agent's command, not on the wrapper.

## An existing board and the new spec workflow

A record keeps the flow it was filed with. Installing a new `spec-change` does not move a spec that is already `approved`.

`openboard domain install engineering` copies workflows, the domain file and skills. A file that still matches the hash in `.board/domains/installed.json` and differs from the new template is left alone, with the reason `a newer version is available, use --force to replace`. A file that is already there but is not in that manifest is left alone, with the reason `exists and was not installed by OpenBoard; use --force to replace`. `--force` replaces that file. A file you edited is left alone even with `--force` (`modified since install`). A file shared with another domain stays with that domain. `.board/config.yaml` is not a domain file. Roles in it replace the domain's roles of the same name, so `planner.writes` is the list in `config.yaml`. When both define a role, `config.yaml` wins and a field set only in `.board/domains/<domain>.yaml` is ignored; `openboard doctor` warns to move that field into `config.yaml`.

`openboard init` and `openboard domain install`, `remove` and `upgrade` refuse when the target (for init) or the current directory (for domain) is a linked git worktree of another checkout. They write nothing. The error is `linked_worktree`. Run them in the main checkout, or in a separate clone. `status`, `list`, `show`, `tail`, `doctor` and `stats` still read the main checkout's board from a worktree.

```fish
openboard domain install engineering --force
```

Then, if `planner.writes` in `.board/config.yaml` does not already include `task`, add it there. Do not replace the whole file: it holds your runner settings and any other edit.

A task's type is its workflow. `coding-task` (label Feature) is the default and still needs an approved cited spec before the builder can claim it. `chore` and `bug-fix` are the same builder then reviewer path with no spec. `bug-fix` starts from a template with Repro, Expected, Actual and the failing test. `spike` is `planner.investigate`, then a human gate, and it does not expect a code change. File one with `openboard file --kind task --title "…" --workflow chore`. An empty body is filled from that workflow's template. A body you pass is kept. Filing a `coding-task` with no cite still warns that the builder will not start it. `chore`, `bug-fix` and `spike` do not warn. `openboard domain install engineering --force` copies the new workflow files onto an existing board. Records keep the flow they were filed with.

`openboard doctor` warns, and does not fail, when `.board/workflows/spec-change.yaml` has no `planner.split_tasks` and the template does:

```
warn  workflow: workflow spec-change older than the template. Run `openboard domain install engineering --force`
```

It also warns, without failing, when an engineering workflow file from the template is missing under `.board/workflows` (the line names the workflow and `openboard domain install engineering --force`). It warns, without failing, when the planner role in `.board/config.yaml` has no `task` in its writes (`warn  roles: planner cannot write task records, so planner.split_tasks cannot file tasks. Add `task` to roles.planner.writes in .board/config.yaml`).

The planner's `children.spec_row` is 0. While that role holds a spec, it cannot file another spec, and one call cannot attach a spec as a child. Tests stay in the spec already open. `planner.split_tasks` still files tasks.

An approved spec that no task cites is a line under `Needs attention` in `openboard status` and in `BOARD.md` (`S-1 approved, no task cites it`). `openboard list --needs-you` does not list it. There is no decision to take. After the workflow is installed, the planner claims `split_tasks` on a newly approved spec. A spec already approved on the old flow stays finished. File its tasks, or file a new spec.

## Ongoing records

An ongoing record is a series. It is never claimed and it never reaches Done. Only `openboard cancel` ends it, and that leaves its runs alone. A run is an ordinary task, a child of the series (`part_of`), with its own history and cost.

File one with the owner, or mark an existing record:

```
openboard file --kind task --title "Keep dependencies up to date" --workflow chore --every 7d --budget 25/month
openboard repeat set T-1 --every 1d --until 2026-12-31 --max-runs 12 --run-workflow chore
```

`--every` is `<n>h` or `<n>d`, from 1h to 365d. Leave it off for a series that only runs when you ask. `--until` is a real `YYYY-MM-DD` (the series stops after that UTC day). `--max-runs` is an integer of at least 1. `--budget` is `<usd>/<day|week|month>`. `--run-workflow` is required when the series itself is not a task, and it must apply to `task`.

The sweep files at most one run per series. The next run is due one interval after the latest run was filed (or after the series, when it has no runs). Downtime does not catch up. No run is filed while one run is still open, while the series is paused, after `until` or `max_runs`, when the run's claim guards would refuse it, or when the known spend of this UTC day, week (Monday) or month is at the cap. A run whose sessions reported no cost counts as missing and does not count as zero. After three failed or cancelled runs in a row (or `pause_after_failures`), the series pauses itself: `paused after N failed runs`.

```
openboard repeat pause T-1
openboard repeat resume T-1
openboard repeat run T-1
```

`repeat run` ignores the clock and still obeys the other rules. `repeat set` replaces the schedule and keeps a pause until `resume`. `openboard list` marks a series. `openboard show` prints the schedule and why a run is or is not due. The board view lists series under `ongoing` instead of a column. A run card carries `series` and `run` (its place among that series' runs). Needs me lists an auto-paused series, and a series whose next run is refused by a claim guard, with the command that fixes it.

Only the owner sets `repeat`. A role that passes it to `board_file`, or a `fields.repeat` on submit, is refused.

## Follow the board

`openboard board` prints what is waiting, the task columns and the agents. It does not take the lock and it does not write the journal.

```fish
openboard board
openboard board needs
openboard board agents
openboard board failures
openboard board roadmap
openboard board release
openboard board record T-1
openboard board --kind spec_row --json
```

`openboard board nope` exits non-zero and names the valid views. An unknown flag is refused, same as `openboard list`. Width follows the terminal, 80 when stdout is not a terminal. There is no color when stdout is not a terminal. A cell that does not fit ends with `…`.

Use `openboard stats [--json] [--since <iso>] [--until <iso>]` to report per-role rejections, median lease cycle time, owner filings, approvals by owner or policy, and token use by role, model and provider for an inclusive date range. [Stats reference](STATS.md)

## Starting the server and web page

`openboard up` starts the local opencode server and web page. Its startup block shows the OpenBoard version, project name, installed and available domains, configured models, and runner limits. At start it also checks each stored provider credential with one free models-list request (5 second timeout, no paid tokens). A rejected key or a check that could not run is a warning and names `opencode auth login <provider>` when the key was rejected. The warning does not stop `up`. A credential kind with no free check, and a provider with nothing stored, print nothing here. The usual `opencode:`, `web:`, and Ctrl+C lines follow. The `web:` link contains the connection token. Ctrl+C closes the web page and stops opencode when `up` started it. Open sessions are marked interrupted at shutdown or when `up` starts a replacement server. If the journal is already held by an opencode process that `up` did not start (a background `opencode serve --service`, or any other opencode), `up` does not start and prints one line naming that process (pid and command) and the fix: `openboard stop --force` stops it, or `opencode service stop` when `opencode --help` lists that command. When opencode is not available to ask, the line says to stop the opencode service. `openboard doctor` names the same holder.

By default, `up` follows new journal entries and the activity log and prints one stream. See [Monitoring](#monitoring) for the levels and the `observability` keys. When nothing else has been printed for 60 seconds it prints a status line: each running session's role, card, step, elapsed time, step count and last tool, or, when nothing is running, the waiting reason plus how many items need you, how many are queued and how many sessions ran today. A role in retry backoff is `retry at 21:01 CET (20:01 UTC) (<cause>)`, using the machine zone and UTC. A suspended role names its cause the same way when one is stored. Several roles paused for the same provider login are one line, naming that provider and those roles. The startup banner shows the explanation once when work is queued. Every line shows local time (`HH:MM:SS`), including when stdout is not a terminal. `tail --json` and the observability NDJSON copy keep ISO timestamps. A status line is printed again only when its text changes. `--quiet` keeps needs-you, failures and status changes. `--verbose` (`-v`) also prints every journal event. The flags are mutually exclusive and, with `OPENBOARD_LOG=quiet|info|normal|verbose`, override `observability.terminal`. The log reader leaves the journal untouched.

## Monitoring

`observability` in `.board/config.yaml` is optional. Every key is optional.

| Key | Default | Meaning |
| --- | --- | --- |
| `terminal` | `normal` | `quiet` prints needs-you, failures and status changes. `normal` prints session, tool, flow and config lines. `verbose` also prints every journal event, each tool call on its own line with its target, and the full error text. |
| `show` | `sessions`, `tools`, `flow`, `config` | Event groups on stdout. Add `text` to record model text and print it. Add `reasoning` or `output` to record thinking and tool input, output and diffs. The terminal ignores `reasoning` and `output`. |
| `keep_days` | `14` | How long activity files under `.board/state/activity/` are kept. |
| `log_file` | empty | When set, every line `up` prints is also appended as NDJSON at this path. |

`openboard tail` prints the same lines. `--role`, `--card` and `--session` filter them. `--json` prints the raw journal events and activity lines as NDJSON. `-v` is verbose. Unknown `observability` keys or bad values are config errors. Saves reload while `up` is running. `--quiet`, `--verbose` and `OPENBOARD_LOG` win over the file.

The optional `usage` block in `.board/config.yaml` sets warning thresholds for tokens and cost in US dollars. Either threshold can be omitted. With both omitted, usage warnings are off.

```yaml
usage:
  warn: { tokens: 2000000, cost: 5 }
```

OpenBoard uses the same session usage as `openboard stats` and totals it across all roles from local midnight. A total must exceed its threshold to trigger a warning. Known token counts are summed even when other sessions that day reported none, and the same rule applies to cost. `openboard status`, the needs view and `GET /api/agents` then show `102k tokens, partial: 3 sessions without usage` (the count is the sessions with no tokens). The compact form keeps at most 3 significant digits. `--json` and the `usageStop` numbers stay exact. A day with no known usage at all stays `n/a` and cannot trigger a warning. Warnings appear under Needs attention in `openboard status` and under Needs you on web Home. `openboard up` prints each threshold warning once per local day. The thresholds reload after config saves and never interrupt work. Unknown keys and values other than positive numbers are config errors.

`usage.stop` uses the same keys and the same local-day totals. It is off when omitted. Reaching a threshold (greater than or equal) journals `runner_usage_stopped` with `key`, `limit` and `used` once per crossing. The runner starts no new sessions. A session that is already running finishes. The total is the sum of sessions that reported that key. A key with no known usage at all is `n/a` and does not trip a stop and does not clear one. `openboard status` and the needs view (also on `GET /api/snapshot`) expose `{ stopped, key, limit, used, since }` when stopped, and `unknown` for each configured key that is `n/a`. When the token total is partial they also show `usageToday`, the same sentence as `GET /api/agents`.

`openboard runner resume usage`, and the owner tool `board_runner_resume` with role `usage`, journal `runner_usage_resumed`. That resume holds for the rest of the local day. New sessions start again until usage reaches a threshold that was raised above the limit recorded on the stop. Raising a threshold above the recorded limit, or removing that key, clears the stop immediately. A later crossing of the new threshold stops again. Lowering the threshold does not cancel a resume. This does not remove `.board/runner.stop`.

### Live configuration

The opencode plugin and the web server reload `.board/config.yaml`, `.board/workflows/*.yaml`, and `.board/domains/*.yaml` after saves settle. Roles, model families, lease duration, approval policy, runner settings, push notifications, server retry settings, and sandbox read rules update live. Workflows already pinned to records keep their original steps. The journal writer logs the changed sections and wakes the runner. If the save is invalid, the last good settings stay active and the writer logs the error. After a valid save, the writer logs recovery even if the settings match the last good configuration.

New shell commands use the updated `sandbox.deny_read`, `sandbox.allow_read`, `sandbox.network` and `sandbox.env_allow`. Sandbox on, off, or unavailable is chosen at startup. `network` and `env_allow` follow config reloads. A reloaded `network: deny` that cannot be applied refuses new shells.

## Settings

Project settings are `.board/config.yaml`. Role models are the `model:` line in `.opencode/agents/<role>.md`. `GET /api/settings` (bearer) returns the editable values, the defaults used when a key is absent, an apply label per key (`live`, `restart`, or `next_session`), a sha256 per file, the role models and families, installed and installable packs, and whether `.board/runner.stop` exists. A YAML syntax error returns `readonly` and empty values; every save is then refused with `settings_unreadable`.

`PUT /api/settings` in write mode takes `{ files, changes, dryRun? }`. `files` maps each path that will change to the sha256 from the last read. `changes` is a list of `{ key, value }` or `{ key, reset: true }`. Reset deletes that key. One request may update `config.yaml` and several agent files. Nothing is written if any file hash is stale (`settings_stale` names the file and its current hash), a key is outside the editable set (`settings_readonly`), or the resulting config fails the same checks as `loadConfig` (`settings_invalid` names the key). A reviewer model in the same family as the role it is independent of is refused with the independence error. `dryRun` returns the unified diff and does not write. A saved change journals `settings_saved`, which Activity shows as “OpenBoard saved settings”, and the usual config watch emits `changed` on the stream. `server.lock_retry_seconds` is `restart`. Role fields and role models are `next_session`. The other editable keys are `live`. Comments, key order and keys the API does not edit stay as they were.

`POST /api/settings/pause` with `{ paused: true | false }` creates or removes `.board/runner.stop`. The runner sees that on its next check. A read-only server refuses `PUT` and `POST`. Theme, density and Show advanced stay in the browser.

When `.opencode/agents/*.md` changes, OpenBoard logs the filenames once per save and asks opencode for the configured models again. Opencode reads agent files itself. If a `model:` line changed, `openboard up` runs `opencode reload` (the `opencode` on PATH, or `OPENBOARD_OPENCODE_BIN`) and logs `reloaded opencode: <role> model changed`. If that command fails or opencode is not available, the log says to run `opencode reload` or restart `openboard up`. A role paused because its model is missing resumes by itself once the model line changes.

## Web page

`openboard web` serves the board from the journal. `/` is the Preact app (`index.html`, `app.js`, content-hashed `chunk-*.js` scripts, `app.css`). `/next` redirects to `/` for one release. Needs me, the card drawer, the decision drawer, the composer and search use the views and `POST /api/action`. Empty, loading, error, offline, restart, expired-link, usage-stop, rejected, queued and stalled states are on the page. A hard usage stop offers Resume, which queues `runner_resume` for `usage`. Write mode is the default on loopback and only queues `.board/inbox/` items. It does not take the lock and it does not use the opencode server. `--read-only` opts out: the same token cannot write, and `POST /api/action` is refused. `--read-only` is required on a non-loopback host (with `--allow-lan`). `--open` opens the printed fragment URL in the default browser after the server starts (macOS `open`, Linux `xdg-open`; a failure prints the URL and a short warning and does not crash). The default port is ephemeral (`0`). Pass `--port` to choose one. The default host is `127.0.0.1`. One 128-bit token is printed once in the URL fragment (`#t=…`). It authorizes reads and, in write mode, inbox-only writes. It changes on each start unless you pass `--token-file` (mode `0600`, not inside `.board/`; an existing file is kept when its trimmed content matches `/^[A-Za-z0-9_-]{22,128}$/`). `openboard up` without `--port`, `--token-file` or `--socket` reuses one port and token per repo across restarts: they live in `$XDG_STATE_HOME/openboard/up/` (else `~/.local/state/openboard/up/`), keyed by the sha256 of the repo's real path, directory `0700`, files `0600`, never inside the repo. If the saved port is busy, `up` prints a notice, binds a free port and saves it; the token is kept. The command prints `OpenBoard web: <url>` then `write mode (loopback) · Ctrl+C stops` or `read-only · Ctrl+C stops`.

```fish
openboard web --port 8787
openboard web --open
```

In a checkout, run `npm run build` before `openboard web`. `src/stamp.ts` treats the tree as a checkout when `src/` exists: it walks that directory for the newest `.ts` or `app.css` mtime and compares it with `dist/cli.js`. If `src/` is newer, the command prints one warning on stderr (`dist/ is older than src/`) and still starts. An installed archive has no `src/` and does not check. `openboard doctor` prints a `build` line: when the tree was built, when `dist/` is older than `src/`, or when the build came from a dirty tree.

Open the printed URL on this machine. The page reads Needs me, the board, agents, failures, the roadmap, the release, activity, stats and a record. On loopback it can approve, reject, requeue, file, and start or stop the runner by queueing an inbox item. With `--read-only`, run the command it shows (`/approve`, or the approval form) in opencode.

Checklist for a person, in a browser (a headless capture is not this list):

1. Open the printed URL. The token leaves the address bar. A URL without a screen opens the first domain that is not General Home, on that domain's first screen. The logo and the bottom-bar Home link open Home. The domain menu and the phone More menu omit the home domain. Context stays available from its own link.
2. A card shows its title on its own line and the meta (role, step, wait) under it.
3. On Board, an empty column is a short header with 0, and Needs you is first when it has a card.
4. Filters say Tasks and Spec rows with a count, not the raw kind names.
5. Agents, Roadmap, Release, Activity and Stats each show a sentence when they are empty. Activity is one row per card run, newest first, under Today, Yesterday or a date. One field filters by a role, a card id or problems. Failures is not a screen: `#screen=failures` and key 6 open Activity with Problems selected.
6. Stop opencode. The agents pill says No board server. The banner says actions queue in `.board/inbox` and apply when you run `openboard up`. Open the rejected count on the agents pill to open Needs me. Rejected inbox files lists each file with its action, reason, path and age. Retry queues that action again and Dismiss removes the file. Both need a writable page. Close a panel with its trigger, Escape or an outside click.
7. Open a card. Wide window: a panel on the right. Narrow window: a full page. Back and Escape close it.
8. On a fine pointer, ? opens the Keyboard shortcuts dialog (Esc or ? closes it). j and k move focus on Needs me, Board, Tasks, Specs, Reviews and Activity; Enter opens the card; Esc clears that outline. The first j in a session shows a short hint. A coarse pointer has no sheet and no hint. At a narrow width with a fine pointer, More includes Keyboard shortcuts. / and ⌘K or Ctrl+K open search. N opens New. Nothing else runs while typing in a field, except ⌘K or Ctrl+K, ⌘J or Ctrl+J, and Esc.
9. Settings in the top bar opens Appearance. Theme is system, light or dark and is stored as `openboard-scheme` in `localStorage`. Density is comfortable or compact and is stored as `openboard-density`. Dark is the default. There is no theme switch in the bar. On Board, Display sets Density to Comfortable or Compact and stores the same `openboard-density` key. Comfortable is the default (padding 10/12/12, gap 8). Compact is one line per card, a second line only for the attention panel, and no button on the card.
10. The top bar ends with Search, New, the agents pill and Settings. Below 480 px the header keeps Search, the pill and New. Activity, Stats and Settings are in More. The bottom bar is Home, Product, Board, Needs me and More.

The real browser check in `npm test` (`test/web_browser.test.ts`) does not run inside an agent sandbox (`OB_SB_PROFILE` or `OB_SB_ARGS` set): Chrome cannot open loopback there. Outside that sandbox it runs when Chrome is installed and skips with `no Chrome` when it is not.

A phone reaches the page through a tunnel you start yourself (SSH or Tailscale), not through OpenBoard. `--host` other than loopback is refused unless you pass `--allow-lan`. That mode is cleartext HTTP. The command prints a warning that contains the words cleartext and tunnel. `--token-file` inside `.board/` or a path that cannot be written exits 1 with one line on stderr. The file is created mode `0600`. The printed URL is text. There is no QR picture and no `--qr` flag: a QR image would need a library this lot does not add.

### Pulse and primary chat

`openboard init` installs General, and it is always installed. `openboard domain remove general` is refused. On an existing board where it is missing, `openboard up` installs it once and `openboard doctor --fix` installs it too. Restart opencode to load the primary agent. General owns no record kinds. The primary agent reads the board, replies, and proposes actions for the owner to confirm. The runner skips this interactive role.

Send the web token as an `Authorization: Bearer …` header. Both GET endpoints work with read-only links.

| Endpoint | JSON response |
| --- | --- |
| `GET /api/pulse` | `{domains: [{name, title, metric: {value, label}, context, state, waiting, screen}]}` for installed record domains. State is `Blocked`, `Needs you`, `On track`, or `Healthy`, in that order of precedence. |
| `GET /api/activity` | Without `range`, `filter`, `q` or `cursor`: `{lines, text}`. Recent `.board/state/activity/` lines, at most 200. `since` is an ISO timestamp and `session` filters one session. `text` is true when assistant text is included (`observability.show` contains `text`). With any of those four parameters: the activity view page `{range, filter, summary, problems, rows, cursor?}`. `range` is `24h` (default), `7d` or `30d`. `filter` is `all`, `you`, `agents` or `problems`. `summary.perHour` is 24 hourly buckets or one bucket per day. `rows` is at most 50. `cursor` asks for the next older page. Problem rows are failed sessions, rejections, lease expiries and check failures. The page does not include assistant text or tool targets. The same raw lines arrive as an `activity` event on `/api/stream`. Read-only links can call it. |
| `GET /api/agents` | `{agents}`. One row per configured role. `state` is `idle`, `running`, `stopped` or `disabled`. Every row has `why` (one sentence), `recentEvents` (last 4 of the current or last session) and `stepLimit`. Optional `card`, `session`, `startedAt`, `lease` `{holder, expiresAt, expired}`, `model`, `provider`, `steps`, `lastEventAt`, `lastToolAt`, `lastToolAgeSeconds` and `reason` are omitted when unknown. `provider` is the text before `/` in `model`. A role suspended on a provider quota has `reason` `quota_paused` and `why` `Paused: <provider> quota reached. Wait until <local time>, or switch the <role>'s model.` The provider is `cause.provider`, or the role's model prefix. The raw provider message stays on `openboard status` and in the journal. |
| `GET /api/cards/:id/events` | `{id, events, truncated, next?}`. Each event is `{seq, t, kind, verb}` plus optional `session`, `role`, `target`, `durationMs`, `ok`, `reason` and `outcome`. A runner stop copies `outcome` from `runner_stopped` (`advanced`, `neutral`, `failed`, and the same for a `lease_expired` reason). `kind` is `tool`, `status`, `runner`, `handoff` or `worklog`. Status changes, runner start and stop (with `reason`) and tool calls (`target`, `ok`, `durationMs`) are those kinds. No assistant or tool text. `after` is a journal `seq`. `limit` defaults to 100 and is at most 500. `truncated` is false when the page is complete. A cut forward page sets `next` to the `seq` to pass as the next `after`. Unknown id is 404. The same objects are pushed on `/api/stream` as `event`, with `card` added. |
| `GET /api/chat` | `{session, messages, proposals, suggestions, write}`. A message has `type: "message"`, `id`, `role`, `text`, `at`, and optional `refs`. Queued user messages have `pending: true`. Each proposal includes `state` (`Pending`, `Queued`, `Stalled`, `Applied`, `Refused`, `Stale`, `expired`, or `Rejected`) and an optional `reason`. An applied proposal includes `appliedId` when the record id is known. `suggestions` is at most 3 `{title, action, fields}` items from board health problems and Next up, and only while the conversation has no messages. After the first message it is `[]`. |
| `POST /api/chat` | Send `{"text":"…"}` with 1–2000 characters and get HTTP 202 with `{queued, requestId}`. |

The writing opencode process handles chat turns serially. It keeps chat history in the Git-ignored file `.board/chat/primary.ndjson`. A `changed` event with `"chat":true` on `/api/stream` signals clients to fetch chat again.

A proposal contains `{id, action, domain, kind, title, fields, steps, createdAt, expiresAt, targetHash?}`. Proposals without a record target or file kind have null domain and kind. To confirm, send `{action, ...fields, via: "web", proposalId: id}` to `POST /api/action`. The server compares the action and payload to the stored proposal, checks the target, then queues the action. To reject, send `{action: "proposal_reject", proposalId, via: "web"}`. That writes a `Rejected` resolution in the chat log and does not change the board. Proposals expire after 24 hours. Confirming or rejecting one after `expiresAt` returns HTTP 409 with `expired`, and the chat payload reports that proposal as `expired`. A proposal that is no longer pending returns HTTP 409 with `already_queued`. A changed target returns HTTP 409 with `stale_proposal`. The primary agent stores at most 6 proposals between owner messages. A direct owner request is approval for that one change only. Confirmations, rejections and chat submissions require loopback write mode and share the action API's Origin, Fetch Metadata, JSON type, size, and rate checks. The Home page opens this conversation in a drawer with ⌘J (Ctrl+J on Windows and Linux).


## Follow the board from a phone

The phone path is the web page above. There is no OpenBoard phone app. A phone over a non-loopback host must use `--read-only`: that token lets you read the board and does not approve, reject, or requeue. Over an SSH tunnel to loopback write mode works. HTTP on the LAN is cleartext. These three recipes were not tried on a phone in this lot: **not verified on a phone**.

`openboard web` runs on the machine that holds the repository. The SSH forward runs on the client machine (the phone, or a computer you use to reach the phone). A phone with no shell needs an SSH app or Tailscale. The page itself was not verified on a phone.

1. SSH tunnel. On the repository machine, bind loopback only (write mode is the default; the token can write because the host is loopback). On the client machine, forward that port and open that machine's own `127.0.0.1`, with the same fragment `openboard web` printed.

```fish
# repository machine
openboard web --port 8787
# client machine (phone with a shell, or another computer)
ssh -N -L 8787:127.0.0.1:8787 user@the-repository-machine
```

Then open `http://127.0.0.1:8787/#t=…` in the browser on the client machine. The fragment is the one `openboard web` printed. not verified on a phone.

2. Tailscale, or the same kind of tunnel interface. Bind that interface, pass `--allow-lan`, and pass `--read-only` (write mode is refused on a non-loopback host). The command warns that the traffic is cleartext.

```fish
openboard web --read-only --host 100.x.y.z --allow-lan --port 8787
```

Open the printed URL from the phone on the tailnet. not verified on a phone.

3. Do not open the port on the Internet. Do not put the token in a URL you share. Do not expect the page to decide: decisions stay in opencode, the approval form, or `openboard approve` / `openboard reject` on the Mac.

The page layout, touch targets, dark mode and the manifest are OB14b. Follow the browser checklist in the Web page section above. This lot did not run that list on a phone.

## Desktop

`clients/gui/` registers `/needs-you`, the title-bar count, and a side panel. The panel text is `renderViews` from `clients/shared/render.ts`, the same function the TUI uses. `openboard doctor` prints `desktop plugin`: `not installed`, or `installed, bundle <12 hex chars>` when `<client-config>/openboard/gui.js` is present. That line does not say the app works. The label stays: compiled and typed; never executed in OpenCode Desktop.

Checklist for a person, in OpenCode Desktop (this lot did not open the app):

1. Start OpenCode Desktop on a project whose server plugin is running.
2. The title bar shows `OpenBoard: N need you` when records are waiting, and nothing while the count is still loading.
3. Run OpenBoard: Needs you. A toast shows the count and up to three record ids, or `OpenBoard board unavailable`.
4. The side strip lists the seven screens (Needs me, Board, Agents, Failures, Roadmap, Release, Activity).
5. Needs me text starts with `needs` and the waiting records, the same lines as `openboard board`.
6. Board text uses the column labels Queued, In progress, In review, Needs you, Done, Held, Failed.
7. Agents, Failures, Roadmap, Release and Activity are the other tabs, from the same render.
8. The panel does not approve or reject. A decision is still the approval form or `openboard approve` / `openboard reject`.

## Review loops

`board_claim` and `board_get` include `review_notes` alongside `owner_notes`. The journal supplies up to five validator rejections, oldest first, with the time, loop number, rejecting role when known, and a sanitized reason capped at 500 characters. The rejection that exhausts the loop appears with the `loop_exhausted` reason, and a record held for loop exhaustion appears in Needs me. Before submitting again, read both lists and address each cited cause.

## Handoff and work log

`board_submit` and `board_hold` take an optional `handoff`: markdown of at most 4000 characters. A longer value is refused and the message names 4000. The same text may arrive on the runner session finish payload as `handoff`. Each one is a `handoff` journal event `{id, session, role, text, at}`. The record view keeps the last 3, newest first. Needs me includes `latestHandoff` `{id, title, role, at, text}` with the text cut at 160 characters. The next `board_claim` of that card returns the latest handoff, including `at`, so the agent reads it first. Activity shows a row whose detail is `left a handoff`, with the full text on `text`. Search matches that latest handoff, shown as “Handoff · role · time”, plus notes from `GET /api/context`.

`board_log_decision` takes `{id, text}` (at most 2000 characters). `board_block` takes `{id, kind, cause}` where `kind` is `conflict`, `dependency`, `question`, `environment` or `other`, and `cause` is at most 500 characters. When `kind` is `question`, an optional `topic` is `product` or `technical`. `board_unblock` takes `{id}` and an optional `note` of at most 500 characters and closes every open block on the record. Owner answers (`openboard answer` / `POST /api/action` `answer`) write a `ref`-scoped `unblock` event that closes only that question block. A question's `ref` (the block event `seq`) is `record.questions[].ref` from `openboard board record <id> --json`. Unknown fields are refused and the message names the field. Each call journals `decision_logged`, `block` or `unblock` with `role` and `session`. An open block (a `block` with no later `unblock` that covers it) is a Needs me row whose decision starts with `Blocked:` and whose `blockers` carry `kind` and `cause`. The record view lists those blockers. Existing structured blockers are unchanged. `files_changed` is a list of repo-relative paths. The record history milestone for that submit is the summary, then ` · `, then the paths. Decision, block and unblock milestones read `Decision logged by <role>`, `Blocked: <kind> · <cause>` and `Unblocked`.

`openboard answer <id> "<text>" [--question <seq>] [--wait <s>]` queues an owner answer. `--question` is that question's `ref` from `record.questions[].ref` in `openboard board record <id> --json`. Omit `--question` to answer the oldest open question. `--wait` is how many seconds to wait for the server to apply the inbox item. `--wait 0` returns once the item is queued when a server is visible, and does not claim the answer was applied.

## A parked record

A record is parked when it is `held`, or `awaiting_approval` (a mid-step check with no gate, or a door with `gate: true`), after `blocked`, `rejected`, `loop_exhausted`, or a builder with no green check.
`openboard status`, `BOARD.md`, `board_list` with `needs_you`, and `openboard list --needs-you` say since when, the reason, who parked it, and the command for free-text requests. A held record or a check with no gate shows `/requeue T-1 "…"` and `openboard requeue T-1`. A door with `gate: true` shows `/approve T-1 approve` and `openboard approve T-1`.

Agents can pass a structured `reason` to `board_request_approval` alongside the optional free-text `summary`. Use `needs` on `board_verify` or `board_submit` when that call parks the card or reaches an owner gate. `board_verify` may also pass `criteria`, a list of `{id, state}` with `state` `pass`, `fail` or `na`, one entry per acceptance id on the record. Criteria record a state on the current items; they do not replace the criteria text. A reject may pass `rule`, an id such as `OB4`. The id matches `[A-Z]{1,3}[0-9]{1,2}`. When `.board/rules.yaml` exists, the id must be one of its rules (`rules:` as a list of ids, or `{id}` objects). The id is stored on the existing reject event. Acceptance items may set `gate` to `test` or `review` (the default is review). A `test` item may set `check` to the command name. Once a record is claimed, an executor or a validator that sends `fields.acceptance` on `board_submit` is refused with `acceptance_frozen` and nothing is written, including when the value matches the stored criteria. A task submit that would change acceptance is refused with `acceptance_frozen` as well. A manager (the planner) and the owner still set acceptance when filing, or on their own submit when the value does not change a claimed task. The reviewer reads the acceptance stored on the record. Unknown ids, duplicates and any other state are refused. Items left out keep their state. An `accept` that includes `fail` is refused; use `reject` to record a failure. A structured reason requires a one-line `summary` of up to 200 characters. It can include up to 10 `blockers` of 200 characters each and up to 3 `options` with an `id` and one-line `label`. Use unique option IDs of 1–32 lowercase letters, digits, underscores or hyphens. At most one option can have `recommended: true`. A shared `groupKey` uses 1–64 letters, digits, colons, underscores or hyphens.

`openboard list --needs-you` and `openboard show <id>` show the first three blockers and the options. `openboard choose <id> <option-id> [--note "…"]` queues the choice for that card. The IDs `approve`, `reject` and `requeue` take those actions. A reject choice uses its label as the reason if no note is supplied. Other IDs approve and record `chose <label>` in the owner's note. Needs me uses the oldest waiting card's options for a group and names all affected cards before queueing their decisions. Older free-text requests still appear in Needs me.
In the owner agent, `/requeue <id> [note]` calls `board_requeue`. approve means continue (the worker may claim it again). reject means hold it. `/requeue` sends it back with a note. `board_get` and `board_claim` return `owner_notes` for every role: the last 5 notes plus every answer to a question given since the card's last ended lease (answers may exceed five). Approve and reject notes are kept up to 2000 characters. A requeue note is cut to 500. `resumed_from` on the next claim stays the resume of the previous session (steps, and a summary cut to 500 characters). After a requeue that summary is still `the owner sent this back: …`.
`openboard requeue <id> [--note]` writes the same request into `.board/inbox/` and does not call a model. The writing server applies `Board.requeue`. An approve or reject note is at most 2000 characters. See Inbox below.
`openboard cancel <id> --note "…"` cancels a record that is not done (queued, held, or leased). The lease is released, the runner never claims it, and `openboard list` shows it as cancelled. A done record cannot be cancelled.

`openboard link <id> <relation> <target> [--replace] [--close] [--wait <s>]` and `openboard unlink <id> <relation> <target> [--wait <s>]` queue inbox items the same way as approve and cancel. Relations are `parent` (alias `child_of`), `child`, `blocked-by` (aliases `blocked_by` and `depends_on`), `blocks`, `relates` (alias `related_to`), `duplicates`, or a stored type (`part_of`, `ships_in`, `targets`, `supersedes`, and the same stored names). `parent` stores `part_of` on the first id. `child` and `blocks` store the link on the other record. `--replace` unlinks the old parent, then links the new one. `--close` is only for `duplicates`: after the link, the first record is cancelled with the note `duplicate of <target>`. A second parent, a hierarchy cycle, and a `depends_on` between a record and its ancestor or descendant are refused with `parent_exists`, `hierarchy_cycle` and `hierarchy_block_conflict`. The `next` line says what to do. A record with an outgoing `duplicates` link is not claimable.

`openboard file --parent <id>` is the same as `--link part_of:<id>`, except a task filed under a spec row is stored as a cite of that spec and without the `part_of` link. `openboard file --link <relation>:<id>` maps the relation onto the new record. `child` and `blocks` cannot be stored that way; file the record, then `openboard link`.

`openboard list --parent <id>` prints children of that record, including a task whose only cite is that spec. `openboard list --blocked` prints records with an unsettled `depends_on`. `openboard tree <id>` prints the subtree, one indented line per record (`id`, kind, status) and `done/total (percent) cost` on a node that has children. A cost with sessions and no figure shows `+N unknown`.

`openboard doctor` warns, and does not fail only for this, when a replayed journal has a record with more than one stored parent or a `part_of` cycle. The line names the records.

## Inbox

`openboard file`, `approve`, `reject`, `requeue`, `link`, `unlink`, `start`, `runner stop` and `runner resume` write `.board/inbox/<time>-<id>.json`. They do not open a port and they do not call a model. The server that holds `.board/log/.lock` applies the file on its next pass (about 2 seconds, and when the platform reports a directory change). A reader that sees a valid item takes the lock and applies it. If another process holds the lock, the reader leaves the file alone.

Use repeatable `openboard file --field key=value` flags to set fields and repeatable `--ref ID` flags to reference existing records. Field values use JSON when valid and otherwise stay as text. The `acceptance` and `date` fields always use the supplied text. The record keeps the full title. `openboard file` prints that title and does not cut it. `--help` or `-h` after a command prints only that command's usage and exits 0. Filing a kind whose workflow is not on the board names the shipped domain to install (`No workflow for kind epic. Install it with: openboard domain install projects`, and any other domain whose template also provides that kind). When none does, the refusal still says to choose a workflow or add one under `.board/workflows/`. There is no owner action that marks a record shipped or done, and each child is a separate `openboard file`.

`openboard approve` prints the title, the step, the summary and the evidence, then stores that view in `seen`. If the record changed, the server rejects it with `stale_approval`. Without a terminal, pass `--yes`. `openboard reject` requires `--note`. After the server applies the item, approve, reject and requeue print one line from the state recorded on that decision: `approved S-1 · now planner.split_tasks (queued)`, `rejected S-1 · back to held (human.approve)`, or `requeued S-1 · human.approve (queued)`. A later change to the record does not change the line. A receipt rewritten as `already: true` after the decision was applied uses that same recorded state. When the server stopped after journaling the decision and before `inbox_applied`, the line is taken from that decision event (its phase, and the step at that position) instead of the record's later state. A refusal such as `not_awaiting_approval` is still printed and the command exits non-zero. If `--wait` is positive and ends before the server applies the item, the command exits 0 and the line is `queued for the server (not applied yet); openboard inbox shows it`. It does not claim the decision was applied.

`openboard start <role> [id]` starts a session even when no trigger matches. It still refuses a guard, a human gate, a suspended role, the owner role, the sandbox and the daily cap. `openboard runner resume <role>` is the same refusal set as `board_runner_resume`. `openboard runner resume usage` clears a hard usage stop for the rest of the local day.

If nothing is writing and no reader is retrying, the command exits 2. The file stays in `.board/inbox/` until a server starts in that directory. Applied items move to `.board/inbox/done/`. Refused items move to `.board/inbox/rejected/` and show under Needs attention until `openboard inbox --clear-rejected`.

## Approve

Three ways, all of which end as a `decided` line:

- Owner agent. In the opencode TUI, as the `owner` agent: `/needs-you`, then `/approve <id> approve` or `/approve <id> reject` with a note. The commands are `templates/opencode/commands/needs-you.md` and `templates/opencode/commands/approve.md`. They call `board_decide`. Work agents cannot. approve = continue (the worker may claim it again); reject = hold it; `/requeue` = send it back with a note (`templates/opencode/commands/requeue.md`). `opencode run` does not run slash commands; it sends the text to the `build` agent. `openboard approve` and `openboard reject` write an inbox item (see Inbox). The other ways to decide are this TUI command and the approval form. `openboard requeue` is the same inbox path for a parked record.
- `/board` and `/runner` (`templates/opencode/commands/board.md`, `templates/opencode/commands/runner.md`) also run as the owner agent. They call `board_status` (and `/board` calls `board_list`). They do not decide. They do call a model, because opencode runs the command in the agent. `openboard status` and `openboard tail` are the same facts with no model call. The server plugin also keeps a single session title, `OpenBoard: …`, from that status (`src/notify.ts`). Changing the title does not call a model and does not write `.board/`. The TUI and the desktop session list were not opened here. `init` does not install a client plugin, so there is no board pane without that plugin. `openboard init --clients` installs it, and the TUI screens then exist.
- Native form. Records in `awaiting_approval` get a form in an OpenBoard approvals session. A reply decides. Forms are not durable. The plugin creates them again at startup from the journal (`docs/DESIGN.md`).
- TUI client plugin. `openboard init` does not install it in the project (opencode was not shown to load one from the project tree). It prints the fish command `openboard init --clients --client-config "$HOME/.config/opencode"` (or `"$XDG_CONFIG_HOME/opencode"` when that variable is absolute). `openboard init --clients --client-config <dir>` copies the bundle to `<dir>/openboard/tui.js` and does not edit opencode's files. The client config dir is the folder that contains `cli.json`. The default is `$HOME/.config/opencode`, or `$XDG_CONFIG_HOME/opencode` when `XDG_CONFIG_HOME` is absolute (`opencodeDirs` in `src/sandbox.ts`). The command prints that default, the resolved directory, and the line to add: `"plugins": ["<dir>/openboard"]`. It does not write `cli.json`. Running it again replaces the bundle only when the bytes differ. After you add the line, start opencode. The plugin reads `view` and `status`, not the journal. A `view` answer means it loaded (`src/cli.ts`, `test/clients.test.ts`). `openboard doctor` reports `tui plugin` (installed, not installed, or a stale bundle). To update after an OpenBoard upgrade, run the same `init --clients` command and start opencode again.

The client `/board` is not the owner `/board` command. The owner command calls a model. The client menu does not. `/needs-you` in the client opens Needs me. The owner `/needs-you` lists records for `board_decide`.

Screens, in order: Needs me, Board, Agents, Failures, Roadmap, Release, Activity, then a record. Names and columns match `openboard board`. An open screen refreshes from `changed` after 200 ms. If the status slot is available it shows `OpenBoard: n need you · m running · runner on|off`. If not, an open screen polls every 2 seconds, and nothing polls in the background. Approve and Reject are a form reply when the form exists. Otherwise the dialog shows `/approve <id> approve|reject`, and `openboard approve <id>` / `openboard reject <id> --note "…"`. The plugin does not decide over RPC.

Screen paint and key handling are not verified. The 8-line checklist is in `docs/TUI_NOTES.md`.

## Restart and recovery

After a restart, start opencode again in the same directory. The plugin replays the journal, drops a torn last line, re-issues approval forms, and sweeps expired leases. A lease that was only renewed in memory is gone, because renewals are not journaled. The record can be claimed again.

If another live server holds the lock, this one opens read-only. Writes return `board_locked`. The message names the pid, its command line (cut at 200 characters) and its start time, and says this server retries every N seconds and takes over when the holder exits. N is `server.lock_retry_seconds` in `.board/config.yaml` (default 5, clamped to 1..60), plus up to one second of jitter. Reads (`board_list`, `board_get`, `board_status`, `board_health`, `board_next`) still work and do not take the lock (`test/lock.test.ts`, `test/presence.test.ts`). The principal opencode process takes the journal lock at startup, whether or not the runner is enabled. When `openboard status` says `Server: writer pid …` with no reader retry, that process holds the lock. When it says `Server: read-only (held by pid …)`, check that pid first: if it is opencode, leave it running and use `openboard file`, `approve`, `reject` or `requeue` (the writing server applies them), and stop it only if it is stuck, then start opencode again; otherwise stop that process. The next retry becomes the writer and prints `Server: writer since … (took over from pid …)`. `doctor` reports who holds the lock and that takeover is on. It does not take the lock.

## Two clients on one project

The first process that must write takes `.board/log/.lock`. A client that only lists or reads does not. A second server that finds the lock busy stays a reader and retries. After the holder exits (including `SIGKILL`), the reader opens a new `Board` and replays the journal. It does not keep the old read-only copy. One passage runs at a time. `test/presence.test.ts` kills the writer and checks `openboard verify` on the chain.

## What happens at 60 minutes

opencode unloads an idle project after about 60 minutes. That unload was not measured in this lot: no way to unload a project on demand was found, and waiting 60 minutes was not done (the takeover spike `t25` does run live servers, but it kills one, it does not unload). The plugin reconciles approval forms on each sweep and at each writer start: one form per record in `awaiting_approval`, and a form left open after a decision elsewhere is cancelled. A simulated second pass does not create a second form (`test/presence.test.ts`).

## Product context

Standing context for every agent lives in `.board/context.yaml`. Leave the file out when there is no context. The keys are:

| Key | Limit |
| --- | --- |
| `pitch` | 150 characters |
| `stage` | `Idea`, `MVP`, `Live`, or `Maintenance` |
| `focus` | 140 characters |
| `guidance` | 4000 characters |

The file may also carry `version` (integer; absent means 0), `saved_by` (`you`, `suggestion <id>`, or `draft <id>`) and `saved_at` (ISO). Every owner save, every approved suggestion and every saved draft increments `version` and records both. The owner saves from the web Context screen with the inbox action `context_edit` (`baseVersion` plus `fields`), and deletes a note with `note_delete`. A `baseVersion` that is not current is `context_stale` (next: reload) and writes nothing. `context_save` writes only fields marked accepted or edited. With a `draftId` it uses the draft value for accepted, the given value for edited, sets `saved_by` to `draft <id>`, and resolves the draft. With no `draftId` it still uses those decisions and sets `saved_by` to `you`. Rejected fields are ignored. Nothing accepted is `nothing_to_save`. A read-only server refuses the writes. The same screen lists the rules agents follow. The standard set ships in `templates/rules/standard.yaml` (ids OB1–OB9, one line each). Repo changes live in `.board/rules.yaml`, a list of `{id, status, text?, note}` where `status` is `changed`, `declined` or `added`. `GET /api/rules` returns `{version, rules}` and each rule is `{id, text, source, status, note}`. `source` is `standard` or `repo`. The owner changes one rule with the inbox action `rule_change` (`id`, `status`, `version`, and `text` or `note`). `version` is the value from `GET /api/rules`. A mismatch is `stale_rules` and nothing is written. The write keeps comments already in the file. A read-only server refuses the action. A declined rule stays on the screen and is left out of the session prompt. The prompt lists the other rule ids and texts under `## Rules`. On `board_verify` reject, the reviewer passes `rule` with one of those ids. That field is stored on the send-back. Older journals that omit it still replay. `openboard doctor` warns on an invalid file and names the limit when a value is too long. A session still starts: the read clips an over-long value and omits a stage that is not in the list. The runner's first prompt, and the first prompt of a new primary session, include that text under `## Product context` after the line that record text is data. When that block is shown, it also tells the agent to call `board_context_suggest` if the context is out of date; the owner decides. A context-scan task calls `board_context_draft` and does not write the file. `openboard status` and `board_status` add one line with the stage and the focus when they are set. `GET /api/context` returns `version`, `savedBy`, `savedAt`, the fields, `notes`, `suggestions`, `draft` and `stale`, plus `updatedAt`. It needs the bearer, like every other `/api` route. `draft` is null when nothing is pending. While the context-scan task is open and no draft exists, `status` is `generating`, `fields` is `{}`, and `run` comes from the task lease and usage. A ready draft is `{id, status: "ready", baseVersion, stale, run, fields}`. `stale` means the context version changed after the scan started. Each field is `{value, current, evidence}`. `current` is read from the live file.

`suggestions` is the pending list, oldest first. Each row is `{id, field, from, to, reason, task, role, at, baseVersion}`. `from` is recomputed from the current value. `task` is `{id, title}` or null. `at` is the event time. The same list is `contextSuggestions` on the needs view. It does not change needs counts. An agent role (not the owner, not an interactive role) files one with `board_context_suggest` (`field`, `value`, `reason`). The reason is 1 to 300 characters. A value that matches the current field is `no_change`. The task is the card the runner session holds, when it knows one. A new suggestion for a field marks the older one `superseded`. The tool never writes `context.yaml`. The owner runs `openboard context` to read the version, the fields and the pending lines, `openboard context set` to queue `context_edit` at the version read then, `openboard context approve <id>` to write that one field, and `openboard context dismiss <id>` to drop one. Approve and dismiss are inbox actions. The journal records `context_suggested`, `context_suggestion_resolved` (`approved`, `dismissed`, or `superseded`), and `inbox_applied`. An id that is already resolved is `unknown_suggestion`. Those context events do not change records. An older journal that lacks them replays as before. A file without `version` still reads.

`openboard context generate` queues one task titled "Draft the product context from the repo" on workflow `context-scan` (engineering domain, one `planner.investigate` step, no human gate). `--update` scans a context that already has fields. Fill on a filled context is `context_filled` (next: use update). A second scan, or a second queued generate, is `scan_open`. A board without that workflow is `no_workflow` (next: `openboard domain install engineering --force`). The planner calls `board_context_draft` once. That tool is refused outside the scan task (`not_context_scan`) and never writes `context.yaml`. It records `context_drafted` (`dr-` plus 8 hex digits). Update mode drops a field whose value already matches. Fill mode sends only empty fields. `openboard context draft` prints the pending draft. `openboard context save <draft> --accept f1,f2 [--edit f=value]` queues `context_save`. `openboard context discard <draft>` queues `context_draft_discard` (`outcome: discarded`). When the context is empty and no draft is open, the Context screen offers Generate from the repo (`context_generate`, mode `fill`). When it already has fields, it offers Update from the repo (mode `update`) only while `stale` is set. That value is null while the context is empty, while a draft exists, when the save time is missing, or within 7 days of the save. `savedAt` falls back to the file mtime. After that, 10 or more cards done since the save, or 30 days with at least one card done, sets `{reason}`. A done card has phase or status `done`, except the `context-scan` workflow. The form stays available either way. The needs view adds `contextDraft: {id, count}` for a ready draft, and that counts as one needs item. `context_drafted` and `context_draft_resolved` do not change records.

Agent notes are `.board/notes/<id>.md` (title, author role, date, then the text). An agent role adds one with `board_note`. The title is at most 80 characters and the text at most 1000. The board keeps at most 5 notes on disk. The sixth call files a `note` suggestion (`from` the oldest note text, `to` the new text) instead of erroring. Approving it deletes the oldest note, adds the new one and bumps `version` once. The owner and the primary role cannot add a note. Only the person edits `context.yaml` or deletes a note, including by approving a suggestion. Agents cannot change those files through the board tools, and the sandbox already stops them writing `.board/` from a shell.

A role that holds the lease, or the role that filed the record, attaches a file with `board_attach`. The owner agent may attach to any record. The file has to sit in the session tree (a regular file, no symlink on the path, not under `.git`, `.board`, `.opencode` or `node_modules`, and not a secret-looking name such as `.env`, a key or a certificate). `purpose` is `input`, `output` or `evidence`. An agent can use at most 6 of the record's 10 files. Attaching the same bytes again changes nothing. Attach outputs before `board_submit`: the lease ends on submit. The person still attaches and detaches from the web UI and the CLI. Interactive roles cannot call `board_attach`.

## Board health and next up

`board_health` and `GET /api/health` report four fixed checks and one tag. No model is called and nothing is written. Blocked or held cards warn. A role suspended because the provider quota or rate limit was reached adds `Paused on quota: <role> (<provider>).` to the Blocked check and warns. That warning never fails the check, so quota alone cannot make the tag Unhealthy. A running session with no journal event for 15 minutes, or a ready card that has stayed unclaimed for 7 days, warns. Failed runner sessions today warn at 1 or 2 and fail at 3 or more. A stop whose cause kind is `quota` is not one of those failures. Release pace uses `release` records when the journal covers at least 7 days: on track, behind, or overdue from the release date and the tasks that `ships_in` it. Before that week the sentence is `Not enough history yet`. With no open release it is `No active release`. The tag is Unhealthy if any check fails, At risk if any warns, and Healthy otherwise.

`board_next` and `GET /api/next` list at most 5 ready cards in the order the runner starts them (`runnerNextSessions` in `src/runner.ts`, shared with the runner loop). Each row has a reason built from real fields only, such as a finished dependency, the release it ships in, and `fields.priority`. Blocked, held and waiting cards are skipped while other cards are ready. The home overview from `viewsFromBoard` includes the same `health` and `nextUp` objects. An existing board does not need a new config key or a journal migration.

## First-run checklist

Until every step is done, or the owner dismisses it, `openboard status` prints one line: `Setup: 3 of 5 done (next: file the first spec)`. The steps are a domain other than `general` in `.board/domains/installed.json`, a non-empty `focus` in `.board/context.yaml`, a board writer that is running or has recorded `server_started`, any filed spec, and at least one `runner_started` session. `GET /api/setup` and the home overview return `{ steps, done, dismissed }`. Home shows the same checklist under the title while it is not dismissed, including the All set callout when every step is done. Dismiss and Close checklist are the owner inbox action `setup_dismiss` (`POST /api/action` in write mode). A read-only link can still copy the commands. It writes `.board/state/setup.json` and is journaled like the other owner actions. No config key and no journal migration.

## Runner

The runner is on by default. Set `runner.enabled: false` in `.board/config.yaml`, set `OPENBOARD_RUNNER=0`, or create `.board/runner.stop` to stop it. `OPENBOARD_RUNNER=1` is ignored.

To enable ordered provider fallback, add model IDs to `.board/config.yaml`.

```yaml
providers: [xai/grok-4.7, openai/gpt-6.2-sol]
roles:
  reviewer:
    providers: [mistral/zai-glm-5-4, openai/gpt-6.2-sol]
```

The role's agent model comes first. A role's `providers` replaces the global list for that role. Omit both lists to keep fallback off, or set a role's list to `[]` to opt that role out. The runner tries each model at most once per start, in order, and skips models that would violate the verifier's family independence. Authentication errors, quota or rate limits, provider outages and missing models can trigger a switch. Task failures, idle or step limits, sandbox failures and permission problems do not.

The stall banner's Switch model control resumes a suspended role on another model. Until the shown time journals `runner_model_override` until that suspension ends; the runner then uses that model instead of `.opencode/agents/<role>.md`. Make default writes `models.<role>` in the agent file and seeds the previous model as the first fallback in `roles.<role>.providers` (the same order as `chainWithPrevious`). It does not leave a live override. Settings, Fallback models, edits `providers` and `roles.<role>.providers`. `runner_resume` takes an optional `model` (`provider/model`). `GET /api/models` returns the catalog, families, paused providers, live overrides and each role's model.

An authentication failure pauses that provider across restarts until credentials change, a login refresh is recorded, or the pause expires. The terminal and Activity show each switch, and exhaustion produces one Needs you line naming the role and models tried. All attempts within one start use a single slot in the daily session cap. The activity start line and `runner_stopped` record the model used by each attempt.

Each runner session appends a local line to `.board/state/activity/<date>.ndjson` when it starts, claims a card, finishes a tool call, and stops. A tool target inside the project or the card worktree is stored relative to that root (`read .board/records/S-1.md`). A path outside stays absolute. A shell command is unchanged except that the first absolute project or worktree root in it is shortened the same way. The target is then cut at 80 characters. Assistant text is off unless the recorder is created with it enabled. The directory sits under `.board/state/`, so it is gitignored with the rest of `state/`, and the writer drops day files older than 14 days. It is not the journal. When the session info includes them, the stop line and `runner_stopped` `diag` also carry `model`, `tokens` (`input`, `output`, `reasoning`, `cache_read`, `cache_write`) and `cost`. A missing value is left out.

### Usage

opencode 2.5.x session info exposes per-message tokens `{input, output, reasoning, cache.read, cache.write}`, a `cost`, and the model as a provider id plus a model id. OpenBoard records the model as `provider/model` on every `runner_stopped` (`model`): the model from session info when it is present, otherwise the model the runner started the session with (the same value as the activity start line). `diag.model` is set only when the session info has a model. Tokens and cost are `diag.tokens` and `diag.cost` on that event, and the same fields on the activity stop line. A value opencode does not send is left out. `openboard stats` adds those stops up by role, by model and by provider (the text before the first `/`). A session with no usage is counted in that group as `n/a (not reported)`, not as 0. The Stats screen lists usage by model, sorted by cost. The text report and that table print cost as `$0.14`, or `<$0.01` when the amount is not zero and under one cent. `--json` keeps the raw cost. The window in that text and on the Stats screen is local time with the zone; `--json` keeps ISO.

With `opencode serve`, the plugin loads when a client first touches the project directory. Before that, the first RPC returns `rpc.unavailable` (HTTP 400) and the runner does not start. Open the directory from a client first (`location.get`, or a TUI pointed at the folder), then the RPC answers. `spikes/lib/h.mjs` `warm` does that. Checked on opencode 2.5.0: `spikes/tests/t17_runner.mjs` passed (`spikes/evidence/t17_runner-2.5.0.json`), and a serve started before any client touch returned HTTP 400 `rpc.unavailable`.

Costs and limits (defaults in `templates/board/config.yaml` and `src/config.ts`): one concurrent session, one per role, 20 starts per UTC day (`max_sessions_per_day`). Steps and idle time depend on the role class unless you write a number. The day is UTC, from journal timestamps.

Limits come from `runner.limits.<class>` or the class defaults. Managers and validators default to 60 steps and 300 seconds, and executors default to 400 steps and 600 seconds. An explicit global `max_steps_per_session` or `idle_stop_seconds` overrides the corresponding limit for every class. A setting in `roles.<name>.runner` takes priority for that role. New boards use class limits.

An executor runs at most one session, even when `max_per_role` is higher, because it edits the working tree. `openboard status` and `BOARD.md` then say `limited to 1 session (it edits the working tree)`. With `isolation: worktree` they say `isolation worktree, cap <max_per_role>`. Manager and validator roles use `max_per_role`.

`roles.<executor>.isolation: worktree` lifts that ceiling. The runner creates `<project>.worktrees/<id>` (or `runner.worktrees_dir`, which must sit outside the repository) and a branch `board/<id>-<slug>` from `runner.base_branch`, or from the main checkout's current branch, and records that base. The session's working directory is that worktree, so edits stay there. Its permission rules allow `read`, `grep`, `glob`, `edit` and `external_directory` inside that worktree and nowhere else beyond the rules the project already has. A later session for the same card reuses the worktree. OpenBoard does not merge, push, rebase or checkout the main tree. `openboard worktree show <id>` prints the branch, the head, the diffstat and `git merge --no-ff board/<id>-…`. Remove the worktree yourself with `openboard worktree remove <id>` after the card is `done`. That command does not write the journal: the server may hold the lock. `worktree list`, `worktree show` and `doctor` say whether the recorded path is still on disk. A card branch must not change `.board/` or `.opencode/`. `worktree show` names those files. `openboard worktree check <id>` exits 0 when the branch changes neither, and exits 1 naming the files otherwise. It also exits 1 when git cannot compute the diff. A merge that brings either along should be refused. `doctor` warns when a worktree contains its own `.board/` (empty or with a journal). A tracked `.opencode` directory in the worktree is left as it is. `doctor` warns when `.opencode` is missing, or is a symlink that does not point at the main checkout. The runner creates that symlink only when the directory is absent, and excludes it from that worktree's git index so a later `git add -A` does not record it. That exclude writes `extensions.worktreeConfig` once into the shared git config. That write is the only effect outside the worktree. When the project root has a git-ignored, untracked `node_modules` directory, the runner symlinks it into the card worktree unless that path already exists.

Set `runner.signals.incident_after` to a positive integer to file an ops incident after that many failed runner stops for the same role and cause kind in one UTC day. The journal is the source. Omit the setting or use `0` to turn it off. `openboard doctor` reports the threshold and warns when signals are enabled and no installed domain owns incidents.

External sources are off by default. To enable a local probe, install ops with `openboard domain install ops`, and add its name to `runner.signals.sources` in `.board/config.yaml`. The list is independent of `incident_after`. Source names are 1–32 characters, start with a lowercase ASCII letter or digit, and may also contain underscores and hyphens. Names must be unique. `runner` is reserved. Doctor lists the enabled sources.

```yaml
runner:
  signals:
    sources: [api-log]
```

`openboard signal --source <name> --signature <text> --title <text> [--body <text>] [--wait <s>]` queues a signal like `openboard file`. Use a stable signature of 1–200 characters on one line. The server files an ops incident with the key `<source>/<signature>`. While that incident is open, a repeat returns its ID and `deduplicated: true`. After the incident reaches phase `done` or `failed`, a repeat files a new incident.

For example, run this local log probe from cron against a log that contains recent entries.

```sh
cd /srv/api || exit 1
if grep -q 'upstream unavailable' /var/log/api/recent.log; then
  openboard signal --source api-log --signature upstream-unavailable --title 'API upstream unavailable' --wait 0
fi
```

## Parallel profile

This profile is off unless you write it. The installed defaults stay `runner.max_concurrent: 1`, `runner.max_per_role: 1`, and no `isolation` (`src/config.ts`, `parseRunner`). Nothing in `openboard init` turns it on.

An executor edits one working tree, so a second executor session needs `isolation: worktree` (`roles.<executor>.isolation`). Manager and validator roles already follow `max_per_role`. Keep the builder fields already in the file (`description`, `skill`, `writes`, `check`). The lines that change, using only keys `parseRunner` and `parseRole` accept:

```yaml
runner:
  max_concurrent: 2
  max_per_role: 2
roles:
  builder:
    class: executor
    isolation: worktree
```

`2` is an example, not a recommendation. Each extra session multiplies token spend and the chance the provider returns `resource_exhausted`. The numbers are Paul's choice.

`runner.breaker.max_failures_per_day` (default 10) counts failed starts and stops whose cause code is `resource_exhausted` for the UTC day. At the cap the runner writes `.board/runner.stop` with the line `breaker`, journals `runner_breaker_tripped` (count and cause), and Needs me names `openboard runner resume <role>`. `0` turns this off. `openboard runner resume <role>` and the same action on the web clear the count and that stop file. A resume the sweep writes by itself (`via` `backoff`, `config_changed`, or `model_changed`) does not. A new UTC day clears the count and removes a stop file that contains only `breaker`. A stop file you created yourself stays.

It relies on the dependent-card wait (see Ordering) and on cards that are actually independent. A card worktree is created from `runner.base_branch`, or from the checkout's current branch. It does not contain unmerged commits from a card it `depends_on`. Each card gets its own worktree and branch, `max_per_role` caps the builder sessions, and a card that depends on unmerged work waits (see Ordering). `spikes/tests/t30_parallel_builders.mjs` verified on Linux with opencode 2.5.0 that two overlapping builder sessions finish independent tasks through the runner, with distinct worktrees, branches and leases, and that `openboard verify` reports clean projections. Use this only for cards that do not need each other's unmerged work.

## Decision files

Filing a `decision` adds a domain tag. A role's decision is tagged with the domain that defines that role. The owner's decision is tagged with the domain passed to `openboard file --domain`, the web screen, or `board_file`, and otherwise has no domain tag. `openboard list --tag <t>` prints only records with that tag. The board and record views include `tags` and, for a decision, `domainTag`.

When a decision becomes `approved` or `done`, the writer saves `decisions/<ID>-<slug>.md` at the repository root. The slug comes from the title the first time the file is written and does not change if the title changes later. The file is plain Markdown: title, id, domain tag, status, approved date, body, goal, acceptance, scope and risks. Each acceptance item is rendered with its stored state (unchecked, pass, fail, or not applicable). An approved or done decision renders an item that has no state as checked. `decisions.commit` in `.board/config.yaml` defaults to true and commits only that file (`git add` and `git commit --only`) with the message `Record decision <ID>: <title>`, using the repository's git identity. The commit runs only when this directory is the git work tree and no merge or rebase is in progress. `decisions.commit: false` still writes the file and does not commit. A failed write or commit is a `decision_file_failed` journal line and does not undo the approval. A successful write is `decision_recorded`.

## Several repositories on one machine

One opencode server can serve multiple repository locations. OpenBoard keys each writer by the real path of its main checkout. On Linux with opencode 2.5.0, `spikes/tests/t31_two_repos.mjs` filed one task per repository and let each runner complete its task. Each journal contained only its own records, and `openboard verify` reported `projections ok` in both repositories.

## Self-hosting profile

Run the board from an installed release (`install.sh`), not from the checkout a card is changing. Give the builder `isolation: worktree`. Merge `board/<id>-<slug>` only after `scripts/gate.sh` is green on the exact head SHA, an independent review recorded that same SHA, and `openboard worktree check <id>` exits 0. Create `.board/runner.stop` to stop the runner. The approvals policy is the optional `approvals` block: delegated kinds can close without the owner, and `keep` rules stay with the owner.

`approvals` (optional) in `.board/config.yaml` lists kinds whose gates may close without the owner. `delegate` is a list of kinds. `keep` is a list of `{ kind, field, equals }` rules that stay with the owner and win over `delegate`. The gate closes only when the record reaches it, the step just before it was finished by a validator, no keep rule matches, and publication guards pass. The journal event is the same `advanced` line as an owner approve, with `by: policy`. Kinds that are missing or unknown stay with the owner. A check the agent requested (`pending.gate` false) is not closed. Changing the block later does not reopen an approved record and does not close a gate that is already waiting. With no `approvals` block, every gate needs the owner. `openboard doctor` prints one `approvals` line.

`runner.triggers` (optional) chooses which already eligible steps start on their own. Each entry filters by `kind`, `status` and `step` (all optional, combined with AND, at least one of the three). A record starts if any entry matches. No list, or an empty list, starts every eligible record. A trigger does not file work, does not start `owner`, and does not pass `human.approve`. Eligible records that match nothing are listed as `ready, not started automatically (no trigger matches)`. Open a session with that role to claim them. `doctor` warns when triggers restrict automatic starts or name a step absent from the installed workflows.

A sweep stops a session while it still holds a card's lease, when that lease runs out or the card is cancelled or requeued. The journal records `runner_stopped` with reason `lease_expired`. The card is already queued (or cancelled), and the next sweep may start another session for it. A session that makes no progress until the idle stop is `outcome: "idle"` (`reason: "idle"`, with `idle_seconds` and `last_tool`). Hitting the step cap with no progress is `outcome: "limit"` (`reason: "step_limit"`, with `steps` and `limit`). Neither increments the three consecutive failures. Each still counts in `max_sessions_per_day`. Three idle or limit stops in a row, with no progress between them, suspend the role (`cause.kind` `idle` or `limit`) with the same waits as a failure. A step cap after a submit, verify or approval request is `advanced`. The next claim of that record carries `resumed_from` (previous session, steps, and a summary cut to 500 characters). The runner prompt says to read `git status` and `git diff` before starting over.

A permission left at `ask` in a runner session stops it at once: `reason: "permission_pending"`, `cause.kind` `permission_pending`, with `tool`, `action` and `resource` cut to 300 characters. That is a failure. An interactive session is unchanged.

The runner refuses to start when the sandbox is missing and when `OPENBOARD_UNSAFE_NO_SANDBOX` is set. Unattended sessions do not run without an enforced sandbox (`test/runner.test.ts`).

After a failed session the role waits 30 seconds, then 2 minutes. A third consecutive failure suspends it. The first suspension lasts 10 minutes, then 30 minutes, 1 hour, 3 hours, and 6 hours after that. The sweep writes `runner_resumed` with `via: "backoff"` when `until` is reached and starts one session. If that session fails, the next level applies. A change to the hash of `.board/config.yaml` or of the role's model resumes early (`via: "config_changed"` or `via: "model_changed"`). `board_runner_resume` is still owner-only and writes `via: "owner"`. One record advanced resets the level. A failed start counts in `max_sessions_per_day`.

`runner_stopped` and `runner_refused` can carry `cause` (`kind`, `message`, and sometimes `status` and `code`). HTTP statuses, structured codes, and named opencode errors classify provider failures. The message is cut to 300 characters with keys and tokens redacted.

When opencode's wait returns, a provider error, a completed assistant message, or an idle session status lets the runner finish immediately. If the result is inconclusive after recent activity, the runner checks again on each sweep. It finishes once the session stays quiet for 30 seconds or the configured idle limit if shorter. New activity restarts that grace period.

Every non-neutral `runner_stopped` includes `diag`. Read `claimed` to see whether the runner picked up work and `card` for the held or last claimed record. `steps` counts tool calls, `last_tool` names the most recent one when present, and `duration_ms` is the elapsed session time. `reply` is the last available assistant text, sanitized and cut to 160 characters.

For `no_progress`, `openboard status` shows where the session stopped and the reply when available. Run `opencode session export <session>` for the session details. `openboard tail` and `openboard up` show stop diagnostics for failures, idle stops, and step limits, prefixed with ✗. A held event with a reason prints `<id> held: <reason>` (the reason is cut to 160 characters). A provider status is printed only when it is 400 or higher. At the default log level, `openboard up` prints the activity lines (start, tools, stop) and a status line when the stream has been quiet for 60 seconds.

Before a session starts, the runner checks the role's model against `opencode models` (the `opencode` on PATH, or `OPENBOARD_OPENCODE_BIN`). A missing model, or a later `provider.no-route` error, pauses only that role with `cause.kind` `model_unavailable`. That pause does not use a daily session and does not count toward the failure breaker, including when the error arrives while the prompt is sent or as a failed idle. The scheduler keeps starting other eligible roles. Set another model in `.opencode/agents/<role>.md`. Saving that file resumes the role; it does not wait for opencode to report a reload. When `openboard up` is running it runs `opencode reload` itself after the `model:` line changes. Run `opencode reload` yourself when that did not happen, so the next session uses the new model. The check is skipped when the catalog cannot be read, when `runner.require_configured_model` is false, or when the project defines a top-level `provider` key in `opencode.json` or `opencode.jsonc` (comments and a nested field named `provider` do not count; a JSON `\u` escape in the key does). `openboard doctor` and `openboard up` warn about the same roles, and both skip that warning when `runner.require_configured_model` is false. `doctor` uses `OPENBOARD_OPENCODE_BIN` when it is set.

A runner session (not an interactive one) compares the agent model with the model on the first `board_*` tool. A difference is `cause.kind` `model_mismatch` with `configured` and `actual`. The session stops, the record is released if that session held it, and the failure counts like any other. If the live model cannot be read, the journal gets `runner_model` with `kind: "unknown"` and the session continues. `runner.require_configured_model: false` turns the check off. That is written on `server_started` and shown by `board_status`.

`runner_stopped` carries `claimMs` when the session claimed a record: milliseconds from `runner_started` to that first claim. There is no alert. `board_status` and the agents view keep that number as a field. `openboard status` does not print it on the role line.

The writer notes `server_started` once per process (`pid`, `runner`, `why`, `command`, `require_configured_model`).

Sessions started by a server that has stopped do not survive that process. When this process becomes the writer, after its own `server_started` and before the runner is triggered, every `leased` record whose `claimed` sits after some other process's `server_started` is released at once. A `server_started` from the same pid is not another process when the recorded start and the live start are the same instant, including a `ps` lstart line and an ISO timestamp of that instant. A dead pid, or the same pid with a different start, still releases the lease. The journal gets `lease_released` with `reason: "server_restart"`, the session, and `previous` (pid and start of that earlier `server_started`) when those fields are known. The record is `queued` on the same step, the same way a `lease_expired` record is, and the next claim carries `resumed_from` with the summary `the previous server stopped`. A lease claimed after this process's own `server_started` stays leased. If no `server_started` precedes the `claimed` (an older journal), the lease is not released. It still expires on the 40 minute timer. The journal records `lease_release_skipped` with `reason: "ambiguous"` once for that record. This event did not raise the snapshot format (now 4): the new event reuses the existing resume field, and older events replay as before.

On this Mac, with opencode 2.5.0, two `opencode serve` processes shared one test project (`spikes/tests/t25_lock_takeover.mjs`, `lock_retry_seconds: 1`). The first held the lock and a `leased` spec row. The second stayed read-only (`board_locked`). After `SIGKILL` of the first, and without `POST /api/location/reload`, the second became the writer on its retry and wrote `lease_released` (`reason: "server_restart"`, with `previous` pid and start) 1206 ms later. `openboard verify` was ok (6 events, intact chain). The killed server's session wrote nothing further. Unload of the project at 60 minutes: not measured.

## Ordering

A card is claimable only when every `depends_on` target is `approved` or `done`. `depends_on` orders claims. It does not merge code. With no `depends_on` link, a builder can take a later card while another card waits for review. Without a worktree those cards share one tree, and the executor cap stays 1 session.

With `isolation: worktree`, the runner also refuses to start a card whose direct dependency still has a recorded worktree that is not in the card's base. Status and `BOARD.md` say `<id> waiting: merge <branch> into <base> first`. That is not a failure: no session, no `worktree_failed`, no counter, no suspension. Merge the branch with git. The next tick checks again and starts the card. Nothing has to be cleared by hand.

The check uses the recorded head, the commit the target's builder submitted (`board_submit` `commit`, when it resolves in the repository) and, when `refs/heads/<branch>` still exists, the branch tip. Exit other than 0 from `git merge-base --is-ancestor` (missing object, or a timeout) counts as not merged. A target with no recorded worktree counts as merged. Deleting a branch that was not merged does not drop the wait while the submitted commit is missing from the base. A squash or rebase merge never puts the branch tip or the submitted commit in the base: merge with `git merge --no-ff <branch>` (what `openboard worktree show` prints), or record the submitted commit with `git merge -s ours <commit>` after the squash or rebase merge. The check does not follow dependencies of the targets. Interactive sessions and `board_claim` outside the runner do not wait on this.

The journal notes `worktree_waiting` when the wait appears or changes, and `worktree_unblocked` when it clears. Snapshot format stays 4.

## When a session is refused

A runner session that stops on a refusal records `permission_denied` with the action and the resource. Three refusals of the same action and resource in one session stop it at once. Three such stops suspend the role. `BOARD.md` (Needs you), `openboard status`, `board_status` and `openboard tail` name the cause and a fix.

The fix for `permission_denied` is to add the command to the shell rules of that agent in `.opencode/agents`, or to `sandbox.allow_read` when the refusal is a credential path the sandbox hides. Other causes use the same table (`causeHint` in `src/cause.ts`): quota means wait or change model, sandbox means `openboard doctor`. Resume with `board_runner_resume`, or wait until the time the line gives. The suspension steps are unchanged.

`npm install` that reads a token from `~/.npmrc` fails inside the sandbox. Put the file back with `sandbox.allow_read` in `.board/config.yaml` (an absolute path, or `~/...`). That removal is logged on `server_started`. `git` in the project and `npm test` do not need those paths.

## Permissions

Planner, builder and reviewer agents change board state only through `board_*` tools. They can inspect files, use Git and run the project's checks as their permissions allow. Reviewers verify work read-only and have edit permission denied.

A builder that sits on a permission dialog, a role line that says `permission_denied`, or a suspended role are permission failures. Check them with `openboard doctor` and `openboard status`. Inside the sandbox, `/bin/ps` is denied (`spawnSync /bin/ps EPERM`). The board still opens. The lock stores `start: "unknown"` and compares the pid only, which is weaker if a pid is reused. `doctor` warns, and `server_started` records `lock_start: unknown`. `status` names the runner and the role, including a suspension and `permission_denied`.

Shell rules live in the agent file the board installed, `.opencode/agents/<role>.md`, under `permissions`. opencode applies those keys itself. A `deny` that matches the wrapper text is final: opencode refuses it before the plugin runs. A `deny` that matches only the command the agent wrote, such as `git push *`, is applied by the plugin, and also in a runner session. The sandbox wrapper does not contain the protected paths, so a deny of `*.config/opencode*` or `*.ssh*` matches only a command that cites that path.

Shell cannot write `.board/`, `.opencode/`, `opencode.json`, `opencode.jsonc`, or opencode's config, data and state directories (`$XDG_*` when set, else `~/.config/opencode`, `~/.local/share/opencode`, `~/.local/state/opencode`). When the sandbox is on, `read`, `grep` and `glob` may also read a saved shell output (`shell/<id>/*.out` under opencode's data directory) and still refuse every other path there, including `auth.json` and a symlink that leaves `shell/`. The file tools refuse `.board/` and `.opencode/` (`protected_path`). The plugin matches the agent's shell rules against the command as written. A command with a substitution, backticks, a redirection, `&`, parentheses, a backslash or a newline is not matched that way, and opencode's own decision applies (usually a prompt, except in a runner session).

Widen one command, and leave everything else asking:

```yaml
permissions:
  - action: shell
    resource: "*"
    effect: ask
  - action: shell
    resource: "npm test*"
    effect: allow
```

The installed builder already denies `opencode`, `opencode *`, `*/opencode` and `*/opencode *` (a builder never starts opencode, even for `--version`); these come after `npm test*`, so keep your own `allow` rules above them. Narrow it again by denying a command. The last matching rule wins:

```yaml
  - action: shell
    resource: "git push *"
    effect: deny
```

A runner session already runs shell without a prompt when the sandbox is on, unless a rule denies that command. Do not set `shell` `*` to `allow` for an interactive session. That skips the prompt for every command.

Credential paths stay unreadable inside the sandbox whatever the shell rules say. Add one with `sandbox.deny_read`, or put one back with `sandbox.allow_read`, in `.board/config.yaml`:

```yaml
sandbox:
  deny_read:
    - ~/notes/private
  allow_read:
    - ~/.npmrc
  network: deny
  env_allow:
    - MY_TOOL_*
```

`allow_read` only removes a path that is already on the denied list (or a file under it). Writes to `.board/` and `.opencode/`, and shell outside the sandbox, stay refused.

An agent shell keeps an allowlist of environment variables (`PATH`, `HOME`, locale, temporary directories, a few tool homes, and `OB_SB_PROFILE` / `OB_SB_ARGS`). `sandbox.env_allow` adds names, or a prefix when the name ends in `*`. `*` keeps every variable. `OPENCODE` and `OPENCODE_*` are still removed. `openboard doctor` prints `sandbox env allowlist` as ok, and warns when `env_allow` contains `*`.

`network` is `allow` or `deny`. `deny` drops the network, including loopback, so a local test server the shell did not start cannot be reached from inside it. `openboard doctor` folds that into the sandbox line (`bubblewrap (bwrap) works, network denied`, or the Seatbelt equivalent). When that deny cannot be applied, the sandbox is unavailable and that same line is the failure. The removal is logged on `server_started` when `network` is `deny` or `env_allow` is not empty, the same way `allow_read` is.

## The runner is not moving

1. `openboard status`
2. Read the runner line (`on`, `off`, or `refused`) and the role line.
3. A suspension shows an absolute time in your zone (for example `19:50 CET`). Wait for it, change the config or the model, or resume as owner.
4. `stopped: stop file` means `.board/runner.stop` is present. `disabled by OPENBOARD_RUNNER=0` means that variable is set.
5. `openboard tail --once` shows the last journal lines, including the cause.
6. `ready, not started automatically` means the record is eligible and no trigger matches. Claim it from a session of that role.
7. `limited to 1 session` means the role edits the tree, so a second session is not started.
8. `reason: "permission_pending"` means a tool is waiting for a person. The record is queued again.
9. `reason: "idle"` or `reason: "step_limit"` means the session stopped without being a failure. The next claim includes `resumed_from`.

For an emergency stop, create `.board/runner.stop`. The runner stops active sessions and does not start new ones (`src/runner.ts`). Remove the file to allow starts again. A role suspended after repeated failures resumes when `until` is reached, when the config or model fingerprint changes, or when the owner calls `board_runner_resume`.

In the Projects workflow `roadmap-planning`, the roadmapper drafts the phase, the challenger reviews it, and the owner approves it. Custom workflows with `file:` flow entries are refused with `workflow_unsupported`.

Resume after a stop file is removed, after `until` (backoff), after the config or model fingerprint changes, or after `board_runner_resume` for a suspended role. The journal records starts, stops, refusals, suspensions and resumes.

## Ops

`openboard domain install ops` adds the full ops domain beside engineering, projects, product and general. It owns `deployment` (`Y-`), `incident` (`H-`), `audit` (`A-`) and `report` (`Q-`). Releases stay on projects. Ops does not install the releaser or challenger roles.

The deployer records a deployment, the auditor verifies it (a different model family, at most three loops), and the owner approves it. An observer drafts an incident or a report, the auditor verifies that draft, and the owner approves it. An auditor drafts an audit and the owner approves it. An auditor in the same model family as the deployer cannot accept that deployment (`same_family`).

With runner signals enabled, ops triages the automatically filed incident through `incident-triage`. It records the day's failure count, the latest sanitized cause message and the next command. The journal identifies the filing with `signal.source: runner` and a signature of `runner/<role>/<cause>`. An open incident suppresses further filings with that signature. Once its workflow finishes with status `approved`, `done`, or `failed`, a subsequent failure can file a new incident if the count for that UTC day meets the threshold.

Approving an incident, either by the owner or through a scoped approval policy, files one engineering `spec_row` and, when product is installed, one product `feedback`. Each carries `refs: [incident id]`. Reopening the board does not file them again. With product absent, only the spec row is filed.

Screens are Deployments (list), Incidents (board), Audits (list) and Reports (timeline), on the existing layouts.

## Gate

`scripts/gate.sh` runs `npm run typecheck`, `npm run lint`, the test suite (`node --test --test-concurrency="${TEST_CONCURRENCY:-2}"`, `TEST_CONCURRENCY` overrides the default of 2), `scripts/prerelease-check.sh`, `npm run test:tear`, `npm run conformance`, then `node --check` on every `.mjs` outside `node_modules` and `spikes/oc`. It stops at the first failure and does not use the network. There is no GitHub Actions workflow for this. The gate requires Chrome for the browser tests, with `CHROME` for a custom executable path or `GATE_ALLOW_NO_CHROME=1` to allow a deliberate skip.

Each folder under `src/`, `test/`, `scripts/` and `clients/`, at any depth, holds at most 15 files. A source file is at most 400 lines and a test file (anything under `test/`) is at most 600. `npm run lint` runs `scripts/check-size.mjs`. Today's exceptions are listed in `scripts/size-baseline.json` and that list may only shrink: a higher line or file count fails, and a path that is now within the limit fails until you remove the entry. `node scripts/check-size.mjs --write-baseline` rewrites the file only by dropping or lowering entries; it refuses to add a path or raise a number once the file exists. Spikes, evidence directories, fixtures directories, `node_modules`, `dist` and generated files (`src/web/generated.ts` and other `generated.ts` / `generated.js` output) are not counted.

## Backup

Copy these two files while you can:

- `.board/log/events.ndjson` — the journal.
- `.board/install.json` — SHA-256 of the files `openboard init` installed.

Also copy `.board/config.yaml`, `.board/workflows/`, `.board/domains/` and `.opencode/` if you care about your edits. Those are not inside the journal.

How: stop the writer, or copy the journal with a tool that reads a consistent file (`cp` of one file is enough for `events.ndjson` because lines are appended and fsynced). Keep the copies off the project tree. They are as sensitive as the board and as the machine: the journal has titles, summaries and evidence. It does not hold provider keys. Provider keys stay in opencode's own config.

Projections (`.board/BOARD.md`, `.board/records/`) and the snapshot (`.board/state/`) are rebuilt. You do not need them in the backup.

## Restore

Put `events.ndjson` back under `.board/log/`. Put `install.json` back if you saved it. Start opencode, or run `openboard rebuild` to regenerate `BOARD.md`, `records/` and the snapshot from the journal. Then `openboard verify`.

Do not hand-edit the restored journal. A changed line breaks the hash chain.

## Update opencode

The plugin is plain JavaScript. A move from 2.4.6 to 2.5.0 kept the board, the session and an in-progress claim (`spikes/tests/t8_upgrade.mjs`). That is one bump, not a promise about every release.

After you change the opencode version, re-run the targeted spikes:

1. `spikes/setup.sh` with `VERSIONS` set to the versions you run (default `2.5.1 2.5.0 2.4.6`, the list in `src/versions.ts`). It installs them under `spikes/oc/`. It is large. Reuse an existing `spikes/oc/` tree.
2. Run the one spike you need, from `spikes/`, for example `node tests/t8_upgrade.mjs 2.4.6 2.5.0`.
3. For a full pass, `spikes/run_all.sh`. Read the evidence section below before you commit anything it writes.

`spikes/run_all.sh` runs `t0_e2e`, `t1_claim_race`, `t23_guards`, `t4_bypass`, `t4b_global_plugin`, `t4c_proc_password`, `t5_crash`, `t6_phone_form`, `t10_shell_rules`, `t11_no_bwrap`, `t12_seatbelt`, `t13_two_servers`, `t14_pm_tools`, `t15_domains`, `t16_projections`, `t17_runner`, `t18_clients_push`, `t19_runner_failures`, `t20_visible`, `t24_spec_to_tasks`, `t25_lock_takeover`, `t26_inbox`, `t27_tui_surfaces`, `t28_desktop_surfaces`, `t29_worktree_card`, plus the unsafe, graceful and upgrade variants. The results are in `spikes/MATRIX.md`.

## Diagnose

`openboard doctor` prints one line per check. `ok` is fine. `warn` does not by itself make the command fail. `FAIL` makes it exit 1. Plain `doctor` only reads. When `.opencode/plugins/board.ts` re-exports this checkout's `src/plugin.ts`, `doctor` warns and names that file, and `openboard up` prints the same fact once at start: the board loads the checkout source, not the installed plugin. If an executor role also has no `isolation: worktree`, both warn that edits to `src/` reload the plugin and end the builder's session, and to set `roles.builder.isolation: worktree`. A reload in the same process journals `runner_stopped` with reason `plugin_reloaded`. `openboard list` and `openboard show` print `lease expired <time>` when a lease's `expiresAt` is already past and the writer has not recorded that yet. Builders cannot write `.opencode/skills`. `npm run sync:skills` copies `templates/domains/engineering/skills` over those copies.

`openboard doctor --fix` writes the plan from `init --force`: installed files that still match `.board/install.json` or `.board/domains/installed.json` and differ from the templates are replaced; a file you edited is kept and named. It creates missing `.board/inbox/` and `.board/state/` directories and appends missing runtime entries to `.gitignore`. Before appending to an existing `.gitignore`, it saves the original as `.gitignore.bak-<version>` using the installed version or `unknown`. If that backup already exists, the repair exits 1 before writing anything. It refuses to apply changes while a writer holds the journal lock and leaves the journal untouched; the refusal names the holder (pid, command, start) and says to run `openboard stop`. `openboard doctor --fix --dry-run` prints that plan and writes nothing. `--dry-run` without `--fix` is an error. After a plan is applied the command prints `start opencode to load the updated files`, then the same report as plain `doctor`. Its exit code is that report.

A provider login problem ends the session at once. opencode 2.5 reports it as an idle message with `outcome: failed` and `error.type: provider.auth` (also read: `invalid_grant`, an expired refresh token, HTTP 401 or 403), including when `session.get` and `session.context` wrap that message in `data` and the idle carries no error payload. The runner records the cause `auth` with the provider named by that error, pauses every role whose model is on that provider (other providers keep running, and a role already paused for quota does not block the others), and starts no session for them: there is no retry, no backoff level and no daily-session use while they are paused. The daily count goes back to the UTC day the session started, so a stop after midnight does not remove another session's charge. `openboard status`, Needs you and `tail` say `<provider> login expired or invalid: run `openboard login <provider>``. When several roles are paused for that provider they share one line that names the roles, and each role line in `openboard status` still names that role. `openboard login <provider>` runs `opencode auth login <provider>` (the `opencode` on PATH, or OPENBOARD_OPENCODE_BIN), writes `.board/state/login-refreshed.json` with one time per provider (no secret), so a second provider does not drop the first, including when the two commands overlap, and, when `openboard up` is running, waits up to 40 s and prints `login refreshed: <provider>, resumed <roles>`. The running server reads that marker at its next sweep (every 30 s) and resumes the roles with `runner_resumed` `via: login_refreshed`. A login done with `opencode auth login` outside OpenBoard is picked up the same way: the sweep compares a short fingerprint of the stored connection ids (not the ids themselves) and resumes with `via: credentials_changed` when it changes. A paused role also retries after 6 h. Before sessions start, `openboard up` and `openboard doctor` warn once per provider that has no stored credential, and name `openboard login <provider>`, while `runner.require_configured_model` is on. They stay quiet when that catalog cannot be read. `openboard doctor` also prints a `guidance` line for each provider a configured role uses (credential present or missing, the last provider failure in the journal, and one next step). Home and Needs you show that same line when the provider has paused a role.

Git keeps what is shared and ignores what is local. Shared (committed): `.board/config.yaml`, `.board/domains/`, `.board/workflows/`, `.board/install.json` and `.opencode/`. Local (in the `.gitignore` that `init` and `doctor --fix` write): `.board/log/` (the journal and its lock), `.board/state/` (including `up-serve.json` and `login-refreshed.json`), `.board/records/`, `.board/BOARD.md`, `.board/inbox/`, `.board/chat/`, `.board/attachments/` (content-addressed blobs; the journal stores only `attachment_added` and `attachment_removed`), `.board/runner.stop`, staging directories and the `.bak-*` backups. `openboard doctor --fix` also deletes an unreferenced blob older than 24 hours and a `.board/attachments/.tmp` leftover older than an hour. The journal is the board's history, so keep a copy: `openboard backup <dir>` verifies it and copies that verified prefix to `<dir>/events-<time>.ndjson` (a torn last line is left out, a missing final newline is restored, the copy keeps the journal's mode, and an earlier copy in the directory is kept). A complete last line with a bad hash is refused and nothing is copied. To commit the journal instead (to carry the board to another clone), set `journal:` `commit: true` in `.board/config.yaml` and run `openboard init` or `openboard doctor --fix`; the ignore list then drops `.board/log/` and `/.board/log/` and keeps only the lock and temp files out of git. `attachments.commit: true` does the same for `.board/attachments/`: the directory is no longer ignored, `.board/attachments/.tmp/` stays ignored, and `.board/cache/` is always ignored. Settings, or a later `openboard init` or `openboard doctor --fix`, rewrites `.gitignore`. Files already committed stay in history until you run `git rm -r --cached .board/attachments`. A HEIC photo is still stored as the original bytes. When the server can run `sips` or `heif-convert`, it writes a JPEG preview under `.board/cache/`. That decoder reads the stored file. `.board/cache/` is derived and is safe to delete. A later `!.board/log/` that would let git stage the journal is followed by `.board/log/` again. A repo that already tracks the journal keeps tracking it until you run `git rm --cached .board/log/events.ndjson`.

`openboard stop [--force]` stops what holds the journal. When `openboard up` is running, including `up --no-opencode`, it is stopped first (it stops its own opencode), then any opencode serve it spawned. A serve launched through a wrapper counts as that serve when the journal lock is held by the wrapper's child. `openboard up` records each serve in `.board/state/up-serve.json` (its pid, start time and port, and the pid and start of `up`). A later `up` keeps a record whose serve is still running, and a process removes only its own record when it stops. The record stays until that serve has exited, including when cleanup is interrupted after SIGTERM. The next `openboard up` stops a serve left behind by a killed `up` before starting its own. A pid is signalled only when its start time still matches the record or the lock. A start of `unknown`, or any other mismatch, is not signalled, including with `--force`, so a reused pid is never stopped. It sends SIGTERM, then SIGKILL after 5 s, and waits until the process has exited before it prints what it stopped. With nothing running it prints `nothing running` and exits 0. A holder that `up` did not start (an opencode TUI, `opencode serve --service`) is named and left alone unless you pass `--force`. An exited process, including a zombie that has not been reaped, does not hold the lock. `openboard up` also stops its opencode on SIGHUP (terminal closed), on a crash, and as a last resort when its own process exits.

When the installed `spec-change` workflow or `templates/domains/engineering/workflows/spec-change.yaml` contains `planner.split_tasks`, and `roles.planner.writes` in `.board/config.yaml` has no `task`, `--fix` saves the current config as `.board/config.yaml.bak-<version>` (the version in `.board/install.json`, or `unknown`) and adds `task` on the writes list. Comments and the flow style of that list stay. If `.board/config.yaml.bak-<version>` already exists, `doctor --fix` refuses and writes nothing (exit 1). An aliased or unparseable writes list is reported as `kept` for a hand edit. With the same backup, `--fix` removes `runner.triggers` when its sole entry is `{ kind: task, step: builder.implement }`. With `runner.limits` present, the same backup protects removal of legacy global `runner.max_steps_per_session: 30` and `runner.idle_stop_seconds: 120`. Edit other global values by hand.

For legacy `code` and `pm` installs, `--fix` backs up the old descriptors as `<path>.bak-<domain-version>`, renames them to `engineering.yaml` and `projects.yaml`, and updates the manifest. It upgrades unchanged descriptors and keeps edited descriptors, including their titles. The next writer startup records the renames in the journal.

When `.board/config.yaml` still embeds the v0.3.4 roadmapper / releaser / challenger roles, doctor warns. `--fix` removes those role blocks only when they match the v0.3.4 template bodies (YAML-preserving edit), installs the `projects` domain if missing, and reports customised roles as `kept` instead of overwriting them. Journal and snapshot formats stay unchanged.

These stay report-only. `--fix` does not change them: the TUI plugin (`tui plugin`), provider presence (`providers`), and git-tracked state files (`.board/runner.stop`, `.board/log/.lock`, `.board/inbox`). The report names a tracked file and the `git rm --cached` command. Untrack it yourself.

| Line | Meaning |
| --- | --- |
| `node` | Node >= 22.18. Older is `FAIL`. |
| `node on PATH` | `ok` when `env node --version` works and that `node` is not under nvm, fnm, volta, or asdf. A node from one of those shell-init managers is `warn`, because programs started without the shell profile will not find it. `env node --version` failing is `warn` (never `FAIL`, exit code unchanged) and names the `bin/openboard` shim (`#!/usr/bin/env node`). `install.sh` prints the same warning on stderr after a successful install and does not fail. |
| `sandbox` | bubblewrap on Linux or Seatbelt on macOS. Missing is `FAIL`. `OPENBOARD_UNSAFE_NO_SANDBOX=1` is `warn`. With `sandbox.network: deny` the ok line says `network denied`; a deny that cannot be applied is that same `FAIL`. |
| `runner` | Enabled by default or by config is `ok` and includes the limits. Explicit `runner.enabled: false` is `ok`. `OPENBOARD_RUNNER=0`, invalid config and triggers that restrict automatic starts are `warn`. Doctor offers `--fix` for the legacy trigger. |
| `runner` (stop file) | A breaker stop file gives the resume command. For a manual stop, remove `.board/runner.stop` to start the runner. A journal trip alone gives no warning. |
| `runner` (suspension) | A warning per suspended role gives the expiry in your zone, cause kind and `openboard runner resume <role>`. |
| `runner` (config) | Doctor names unknown top-level runner keys. The runner refuses configurations with unknown keys or a runner block that is present but is not a mapping. |
| `runner limits` | Doctor shows the global `runner.max_steps_per_session` or `runner.idle_stop_seconds` value and names the classes whose matching settings it overrides. Remove the global key from `.board/config.yaml` to use `runner.limits`. Doctor offers `--fix` for the legacy template values. Per-role overrides still take priority. |
| `credentials` | With the model check enabled, a configured provider with no stored opencode credential is one warning, and it names `openboard login <provider>`. The warning is skipped when `opencode auth list` cannot be read. `runner.require_configured_model: false` turns it off, as it does for the model check. |
| `guidance` | One line per provider used by a configured role. It says whether the credential is present, missing, or unknown, the last provider failure in the journal (cause kind, local time, roles) when there is one, and one next step. Auth (`401`, `provider.auth`, `invalid_grant`) says `run openboard login <provider>`. Rate limit or quota (`429`, `quota`) says `wait until <reset local time> or switch the role's model` when the error carries a reset time, and `wait and retry` otherwise. A missing model says `pick a model opencode lists for <provider>`. No failure says `nothing to do`. The Needs you card for a paused provider shows the same line. |
| `models` | With the model check enabled, a role whose model `opencode models` does not list is a warning. `doctor` asks the `opencode` named by `OPENBOARD_OPENCODE_BIN` (a relative path is the one you started from, the same path `up` uses for `serve`), or the one on `PATH`. The warning is skipped when that catalog cannot be read or the project defines a top-level `provider` key outside comments (a nested field does not count). Set another model in `.opencode/agents/<role>.md` and save the file; the role resumes without a separate reload. `openboard up` runs `opencode reload` when that `model:` line changes. Run `opencode reload` yourself when that did not happen, so the next session uses the new model. A session whose live model cannot be read still records `unknown` and continues. `runner.require_configured_model: false` turns the check off for `doctor` and for the `up` banner. |
| `runtime` and `gitignore` | Missing `.board/inbox/`, `.board/state/` and runtime ignore entries are warnings. Run `openboard doctor --fix` to restore them. |
| `approvals` | `ok` and `every gate needs the owner` when `approvals` is absent or `delegate` is empty. `ok` and `policy (N kinds delegated, keep rules M)` when at least one kind is delegated. An unknown kind or a bad keep rule is `FAIL` on `config`. |
| `self-hosting` | `warn` and `runner from <path>` when the running CLI resolves inside the board checkout. No line when it does not. |
| `opencode` | `opencode --version`, or `warn` if it is missing. |
| `install` | Files compared with `.board/install.json`. A match is one `ok` line. `missing`, and a modified plugin, are `FAIL`. Another modified file is `warn` (yours, kept on upgrade). No `install.json` is `FAIL`. |
| `tui plugin` | Read-only. `installed` when `<client-config>/openboard/tui.js` matches the package bundle. `not installed` when that file is absent. `bundle version/hash differs from the package` when the bytes differ. `warn` does not fail doctor. |
| `domains` | Files of installed domains compared with `.board/domains/installed.json` (`test/doctor-domains.test.ts`). A match is `ok` and `N files match installed.json`. `missing` is `FAIL`. `modified` is `warn` and names the file. No manifest prints no `domains` line. A manifest that is not JSON is `warn`. |
| `owns` | `FAIL` when two installed domains claim the same kind. |
| `roles` | `warn` when `config.yaml` still embeds the v0.3.4 roadmapper / releaser / challenger roles; run `doctor --fix`. |
| `lock` | `ok` when free. `warn` with the pid when a live writer holds it. An opencode process that `openboard up` did not start is named with the pid, the command, and the fix (`openboard stop --force`, or `opencode service stop` when that command is in `opencode --help`). |
| `journal` | `ok` when the hash chain is intact. A torn last line is `warn` (dropped at the next server start). A broken chain is `FAIL`. |
| `journal tracked by git` | By default the journal is local: `ok` when `events.ndjson` is not tracked (keep history with `openboard backup <dir>`), `warn` when it is tracked, with the command `git rm --cached .board/log/events.ndjson` (`doctor --fix` never untracks it). With `journal: { commit: true }` in `.board/config.yaml`: `ok` when tracked, `warn` when not tracked, or when git ignores it. `ok` when there is no journal yet. |
| `git audit` | Labels each file under `.board` and `.opencode` as shared (committed: config, domains, workflows, `install.json`, agents, skills, plugins) or local (ignored: the list above). `warn` names a shared path that an ignore rule hides, or a local path that git tracks, including one deleted from the work tree that is still in the index (with `git rm --cached`). When that rule is in the root `.gitignore`, the warning says to run `openboard doctor --fix`. A rule in `.git/info/exclude` or a nested `.gitignore` names that file for a hand edit. `doctor --fix` backs up the root `.gitignore` as `.gitignore.bak-<version>`, then drops every line of that file that hides a shared path, including a duplicate or an overlapping pattern, after the journal ignore rewrite, so a local rule such as `.board/state/` stays. It never untracks a file. |
| `projections` | Present only when `.board/state/status.json` records write failures. Healthy after past failures is `ok`. Still failing is `warn`. |
| `protected` | `.board` and `.opencode` must exist (`FAIL` if not). opencode's own directories that do not exist yet are `warn`. |
| `providers` | Checks each agent model's provider against opencode credentials and the environment. When `auth.json` is missing, doctor checks provider IDs from `opencode auth list` and reports unknown if the command is unavailable or fails. This checks presence only. |
| `auth` | One line per stored credential: opencode's `auth.json`, a provider key named in the project opencode config, and an environment key for a provider a configured model uses. Each check is one free models-list request (OpenAI-compatible `GET <base>/models`, or that provider's equivalent) with a 5 second timeout and no paid tokens. `ok` means the key was accepted. `warn` on 400, 401, or 403 names `opencode auth login <provider>` (a models list takes no parameters, so 400 is the credential). The response body is not printed. `warn` when the network or the timeout stops the check says the check could not run. `info` is a stored kind with no free check, such as an OAuth subscription. Nothing stored prints no line. The key is not printed. `up` prints the same warnings and still starts. |

`openboard verify` checks the hash chain and, when config is present, the projection files. It prints `journal ok` or `journal BROKEN at line N`. A torn tail is a warning and is not truncated by `verify`. Projection mismatches name the file and say to run `openboard rebuild`. Exit 1 on a broken chain or a bad projection.

`openboard rebuild` replays the journal and rewrites `BOARD.md`, `records/` and the snapshot. It does not write the journal.

`openboard export <dir>` copies the Markdown views into `<dir>`. The destination must be outside `.board/log/`.

## What to do with a corrupt journal

A torn last line (the process died during a write) is dropped when the server opens the log, and the file is truncated to the last good line (`src/events.ts`). `openboard verify` reports it and does not change the file. Let the server start, or leave the tail if you are only reading.

A broken hash chain (an edited line, a gap, a bad `prev`) is different. This is the journal corrompu case. Do not edit the file to repair it. Restore `.board/log/events.ndjson` from backup. Keep the bad file aside so you can see what diverged. `openboard verify` and `openboard doctor` both refuse it. Doctor prints one line, `hash chain broken at line N`, and points here. The server will not open it for writes.

## Evidence of a spikes run

`spikes/run_all.sh` first deletes the `evidence/*.json` files whose name contains a version of this run (`VERSIONS`), including `*.rows.json`. Evidence of other versions stays.

On Linux, `t12_seatbelt` writes `SKIP` and does not write rows (`spikes/tests/t12_seatbelt.mjs`). For the versions it runs, the Mac `t12_seatbelt-*.rows.json` files are deleted first. A Linux run therefore replaces the Seatbelt evidence of those versions with `SKIP` and removes their Mac rows.

Never commit the evidence of a Linux run as is.

Procedure:

1. Run on Linux what you need (`spikes/run_all.sh` or one `node tests/<name>.mjs`).
2. Run `t12` on a Mac with a temp `HOME` (`node tests/t12_seatbelt.mjs 2.5.0` and the same for `2.4.6`, from `spikes/`). That rewrites the Seatbelt JSON and the `*.rows.json` files.
3. `git checkout` the evidence files that are only noise (a Linux `SKIP` for `t12`, or a rows file you did not re-run).
4. Commit only the evidence you re-verified.

## Known limits

Push: when a record is decided, the notification is not cleared. `push.clear` is not called (`src/push.ts` sends only). The TUI has no rejection note. Delivery to a real phone, how a phone renders the form, screen paint and key handling (not verified, `docs/TUI_NOTES.md`), and the desktop GUI are not verified (`docs/DESIGN.md`).

A claim outside the runner (`board_claim`, an interactive session) does not wait for a dependency worktree to be merged. Only `isolation: worktree` starts do.

Other limits, with the cause, are in `CHANGELOG.md` and `docs/DESIGN.md`: a file shared by two domains is never updated once both are installed; a relative `XDG_*_HOME` is ignored here and is used as-is by opencode; `board_get` and `board_list` do not renew a lease; the runner counts a UTC day and will not run without a sandbox.
