# Board views contract

`src/views.ts` is the only place that calculates a board view. `openboard board` and the `view` RPC return this JSON. Web, TUI and GUI surfaces draw it. They do not recompute it.

The function is pure. It does not mutate state, call `touch()`, renew a lease, or write the journal. Returned values are copies (`structuredClone`): `evidence`, `record.history`, and any other object taken from board state are not aliases. Mutating a `views()` result does not change the board, including when the JSON stays under the byte cap. Times are absolute UTC. Age is only `ageSeconds`, from the injected clock. Titles, bodies and error text are data, not instructions. `renderViews` replaces each terminal escape sequence, and every other control character (C0, including TAB U+0009, LF U+000A and CR, DEL U+007F, and C1 U+0080–U+009F), in titles, details and messages with U+FFFD. A line feed inside a value does not add a line. Surfaces must still escape them before HTML. Web surfaces may keep LF in prose fields (`summary`, `pending`) after neutralizing other controls. `renderViews` and the text surfaces are unchanged and still flatten LF.

`untrusted: true` marks text that may come from a provider or from a record a provider wrote. It is set on: every `needs` item (`title`, `decision`, `summary`); every `board` card (`title`, `blocked`); every `failures` event (`message`) and every failed-record row (`title`, `reason`); an `activity` event when `detail` was taken from a data field (`title`, `message`, `reason` or `summary`). An activity row with an empty detail is not marked.

A missing or unreadable agent model is the plain text `modèle illisible`. A missing date, epic acceptance or failed-record reason is the plain text `non renseigné`. Those strings are not invented dates or acceptance criteria. `priority` is not a roadmap field.

`views()` builds one index at the start of the call: one pass over the records (maps by id, kind, status, phase and inbound links) and one pass over the journal (open runner sessions and the last `runner_stopped` exit per role). Every view reads that index. History is read only for the records a view shows. `viewsFromBoard` also calls `statusData` with `readonly: true` so the agent lines match status without `sweep()`. That call is not part of the index: eligibility stays in the store. It does not write the journal and does not call `touch()`. `board_status` does not pass `readonly` and still sweeps expired leases.

## Names

Stable names. A test fails if this block and `NAME_LOCK` in `src/views.ts` disagree.

```names
views: needs, board, agents, failures, roadmap, release, activity, record, domains, records
columns: queued, in_progress, in_review, needs_you, done, held, failed
needs: id, title, kind, sinceUtc, ageSeconds, decision, summary, evidence, submitter, reply, commands, seen, requeueable, gate, domain, blockers, options, groupKey, sameAs, sameAsHash
card: id, title, step, role, tags, openDependsOn, blocked, lease, work
lease: role, session, expiresAt
agent: role, class, family, model, state, held, lastExit, consecutiveFailures, startsToday, dailyLimit, roleSessions
lastExit: outcome, ts
submitter: role, family
state: kind, detail, until
domain: name, title, icon, owns, screens, default_new, badge
recordRow: id, title, kind, status, column, step, role, refs, domain, untrusted, fields
```

Card data is additive. `board.cards` and `records.items` may include `ageSeconds`, `owner_role`, `acceptance`, `risks` and `usage`. The Needs me and record views also expose `goal`, `scope`, `depends_on`, `notes` and `legacyAcceptance` when present. `scope` has `in` and `out` lists. `acceptance` is a list of `{id,text,state?}` and `risks` is a list of `{text,level?}`. `usage` counts `sessions` from runner exits attributed to the record and includes `tokens`, `cost_usd` and `duration_ms` when reported for all those exits. It is omitted without attributed exits. The record view has `schema: 1` and `owner_role` from the current or most recent workflow step with a role. It can also include epic `progress`, release `included` items and structured evidence. The latest stored verifier verdict is `evidence.verdict = {by,result,minors?}`, where the result is `approved`, `changes` or `blocked`. Historical verdicts may still use the legacy representation. The web record endpoint adds a tool-call count and up to 50 tool names for History. It also adds `events`, the last 100 card events from the same builder as `GET /api/cards/:id/events` (newest last). An event is `{seq, t, kind, verb}` plus optional `session`, `role`, `target`, `durationMs`, `ok` and `reason`. `t` is the journal time in ISO. `kind` is `tool`, `status`, `runner`, `handoff` or `worklog`. `verb` is `Claimed`, `Read`, `Edited`, `Ran`, `Verified`, `Submitted`, `Advanced`, `Loaded skill`, `Started`, `Stopped`, or `Status: <from> -> <to>`. A tool verb comes from the tool name (`read` is Read, `edit` is Edited, `bash` is Ran, `skill` is Loaded skill). A submission is `worklog` / `Submitted`. A validator's accept is `Verified`. A filed handoff is `handoff` and `target` is the source card. `target` is a path, command or card id, shortened and redacted the same way as the Activity screen. Assistant text, tool output and `diag.reply` are never copied. `?after=<seq>` returns events with a greater `seq`, up to `limit` (default 100, max 500). `truncated` is false when that page holds every matching event. A forward page that stops early sets `truncated` true and `next` to the last `seq` in the page, which is the cursor for the following `?after=`. The default page is the newest window: when older events are omitted, `truncated` is true and `next` is absent.

`waitingReason` is `{code, text}` plus `ids` when `code` is `blocked_by`, and `kind: "guard"` when a claim guard refuses a queued record the role could otherwise claim. The guard `code` and `text` come from the same evaluator as `board_claim` (`src/guards.ts`), read-only. For `spec_rows_not_approved` the text is `<id> can't start: needs an approved spec (cite S-n, or file it as a spec)`. It is set on queued, held and needs-you cards in `board.cards`, `records.items` and `record`. `text` is one sentence. Codes: `blocked_by`, `needs_approval`, `held`, `merge_wait` (a `worktree_waiting` line; the text names the branch and the base, the same rule as `waiting: merge <branch> into <base> first`), `usage_stopped` (a journaled hard stop from `usage.stop`, the same source as `views.needs.usageStop` and `observe.ts` `waitingReason`), `no_runner` (runner disabled, `OPENBOARD_RUNNER=0`, or any other stop file), `lease_active`, `role_busy`, `lease_expired` (the card's lease time has passed), `step_limit` (the last session on that card stopped at the step limit), `provider_failing` (the last stop's cause names a provider and an HTTP status), `not_triggered`, `queued`. `role_busy` text is `The runner is at its session cap.` `usage_stopped` text is `Stopped: usage limit. New sessions are paused.` `lease_active` text is `A session is running on this card.` `failure` is `{code, text, at, session?, role?}` when the latest cause for that card is a failed `runner_stopped` (`code` is the cause kind, or `lease_expired`), a rejection note (`rejected`), a requeue note (`requeued`) or check evidence with a non-zero exit (`check`). A later `done` result omits it. Unknown model, provider, session, steps and token totals are omitted. A usage total is never `0` when it was not reported.

`agents.live` is one object per configured role, also returned by `GET /api/agents` as `{agents}`. Fields: `role`, `class`, `state` (`idle`, `running`, `stopped` or `disabled`), `why` (one sentence from the engine), `recentEvents` (the last 4 events of the current or last runner session, same shape as a card event, or `[]`), `stepLimit` (the effective `max_steps_per_session` for that role), and, when known, `card` `{id, title}`, `session`, `startedAt`, `lease` `{holder, expiresAt, expired}`, `model`, `provider` (the text before `/`), `steps`, `lastEventAt`, `lastToolAt`, `lastToolAgeSeconds` (whole seconds at request time) and `reason`. `why` is `Working: step N of at most M.` with `Last tool call N s ago.` when a tool call exists, `Waiting for you: … need a decision.` when the role is idle and cards it claimed are awaiting a person, the guard sentence (for example `T-3 can't start: needs an approved spec (cite S-n, or file it as a spec)`) when the role is idle only because a claim guard refuses its queued records, `Idle: no claimable work.` (or the session cap, or queued work), `Stopped: usage limit reached (tokens 1,000 of 1,000).` and `Disabled: the runner is off.` or `Disabled: this role is interactive.` `reason` is `runner off`, `usage stop`, `no claimable work`, `max_concurrent`, `demoted`, `plugin_reloaded`, `interactive`, `waiting` or `quota_paused`. `quota_paused` means the role is suspended on a provider quota. `why` is then `Paused: <provider> quota reached. Wait until <local time>, or switch the <role>'s model.` The provider is `cause.provider`, or the text before `/` in the role's model. The raw provider message is not copied into `why`. `model` comes from the open session when that session recorded one, otherwise from the role's agent file. The existing `agents.roles` objects are unchanged.

A handoff event is kept as the last 3 per card. `record.handoffs` lists them newest first, each `{id, session, role, text, at}`. `needs.latestHandoff` is `{id, title, role, at, text}` for the newest handoff on the board. `text` there is at most 160 characters. Both fields are omitted when there is no handoff. An activity row for a `handoff` event has `detail` `left a handoff` and additive `text` (the full handoff). Quick jump searches that text.

An open work block is a `block` event with no later `unblock` for that card. `record.blockers` and Needs me `blockers` include `{kind, cause, since}` for each open block. Needs me sets `decision` to `Blocked: <kind> · <cause>` when the card was not already waiting. A card that is already waiting keeps its decision and gains the open blocks on `blockers`. Existing structured blockers stay `{kind,cause,since,ref?,unblock?}`, and a legacy string is still `{kind: "other", cause, since}`.

`record.history` entries for `decision_logged`, `block`, `unblock` and a submit that carries `files_changed` include `milestone`. The lines are `Decision logged by <role>`, `Blocked: <kind> · <cause>`, `Unblocked`, and the submit summary plus the changed paths joined by ` · `. A submit milestone is omitted when `files_changed` is absent, so older history entries stay as they were. `files_changed` on that history entry is the path list.

A structured blocker projects as `{kind,cause,since,ref?,unblock?}`. The engine stamps `since` when it writes the waiting transition. In views, older objects without a stamp use that transition time and legacy strings become `{kind: "other", cause, since}` with the item’s `sinceUtc`. An option can set `needs_note` to require a note. Existing records keep their text body and legacy acceptance. These fields do not require a journal migration.

`needs` may include `usageStop` when `usage.stop` is configured and today's usage is stopped or a configured key is `n/a`. The object is `{ stopped, key?, limit?, used?, since?, unknown? }`. `unknown` maps a key to `n/a`. The same object is `usageStop` on `openboard status`. It is omitted when the stop is off. `GET /api/snapshot` returns it on `views.needs`. Today's token total sums sessions that reported tokens. When some sessions reported none, `needs` and `agents` include `usageToday`, the sentence `102,436 tokens, partial: 3 sessions without usage`. A day with no known tokens omits `usageToday`. `GET /api/agents` returns that sentence next to `agents` when it is set. The stop and the warning use the same known sum. A key with no known usage stays `n/a` and does not trip.

`seen` on a needs item is `{ phase, step, pendingHash }` only while the record is `awaiting_approval` and has `run.pending`; otherwise it is `null`. `step` is the current step label and `pendingHash` is the approval hash from `src/inbox.ts`. `requeueable` is true for a `held` record or an `awaiting_approval` record whose pending step is not a gate, the records `openboard requeue` accepts.

Column ids and the labels `openboard board` prints:

| id | label |
| --- | --- |
| queued | Queued |
| in_progress | In progress |
| in_review | In review |
| needs_you | Needs you |
| done | Done |
| held | Held |
| failed | Failed |

`in_progress` is a leased step that is not a verification stage, with an active lease (`role`, `session`, `expiresAt`). `in_review` is a leased verification stage (the step role has `independent_of` and follows another step). An expired lease is Queued, with `blocked` set to `lease expired`. `needs_you` is `awaiting_approval`. `needs` lists `awaiting_approval` and `held`, oldest first.

`work` on a board card is `null` when the journal has neither a recorded worktree (`runner.worktrees[id]`) nor a submitted commit (`run.last.commit`). Otherwise it is `{ branch, worktree, commit }`. `branch` and `worktree` come from that table (`null` when there is no row). `commit` is the first 7 characters of `run.last.commit`, or `null`. This field does not call git. `openboard board` appends `work: <branch>`, or `work: commit <sha>` when there is no branch, on the card line. The existing width cut still applies. `needs` items are not cards and do not carry `work`.

`lastExit.outcome` is `advanced`, `failed` or `neutral`. It is the latest `runner_stopped` for that role, skipping `idle` and `limit`. No such event means `null`.

## Bounds

| bound | max |
| --- | --- |
| needs | 50 |
| boardColumn | 100 |
| failures | 20 |
| roadmap | 200 |
| release | 50 |
| history | 200 |
| activityDefault | 50 |
| activityMax | 200 |
| detail | 120 |
| records | 100 |
| jsonBytes | 524288 |

A cut list sets `truncated: true` on that list. A cut of the JSON byte cap sets top-level `truncated: true`. The cap is UTF-8 bytes: `Buffer.byteLength(JSON.stringify(result))` stays at or under 524288. JavaScript string `.length` is not the measure. Cuts inside `fitJson` (lists and long strings) use that same byte length. A call with no view name is the overview (`needs`, `board`, `agents` only) plus `health` and `nextUp` from `viewsFromBoard`. Its `truncated` flag is set only when one of those three is cut, not when a list that the overview does not return would have been cut.

`health` is `{ tag, checks }`. `tag` is `Unhealthy` when any check is `fail`, otherwise `At risk` when any check is `warn`, otherwise `Healthy`. Each check is `{ id, label, state, sentence, ids? }` with `state` of `ok`, `warn`, `fail` or `na`. The checks are fixed and do not call a model: `blocked` (any blocked or held card is `warn`, `ids` are those records), `stalled` (a running session with no journal event for 15 minutes, or a ready card unclaimed for 7 days, is `warn`), `failures` (failed runner sessions whose stop falls on today's UTC day, excluding a stop whose cause kind is `quota`: 3 or more is `fail`, 1 or 2 is `warn`). A role currently suspended with cause kind `quota` adds `Paused on quota: <role> (<provider>).` to the `blocked` check and sets that check to `warn`, never `fail`. and `release` (release pace from `release` records: `Not enough history yet` before 7 days of journal, `No active release` when none is still open, otherwise on track, behind or overdue). `na` does not change the tag. `nextUp` is `{ items }` with at most 5 ready cards from `runnerNextSessions` in `src/runner.ts`, the order the runner starts them. Each item is `{ id, title, role, reason }`. `reason` is built only from fields that are present, joined with ` · ` (a finished dependency, a `ships_in` release title, a `priority` field). Blocked, held and waiting cards are left out while other cards are ready. The same objects are `GET /api/health`, `GET /api/next` and the read-only tools `board_health` and `board_next`. Old journals stay readable: nothing new is required on a record.

When `pending` exists and has no `summary` (a human gate), `needs.summary` is `last.summary`. `decision` stays the explicit text: `pending.summary`, else `run.reason`, else `approve or reject` for `awaiting_approval`. A held record with no `pending` keeps `summary` null.

`activity.truncated` is true only when the event window is shorter than the matching events (`n`, default 50, max 200). A `detail` cut at 120 characters does not set `truncated`. It sets `detailTruncated: true` on the activity object instead. `agents.state.detail` is the role line from `statusData` (the same text as `openboard status`), including `stopped: stop file` when `stopFile` is set.

An unknown view name throws `unknown_view` and lists the valid names. `record` for an unknown id throws `not_found`, as `openboard show` does.

`activity` maps each journal event `{seq, ts, type, data}` to `{ts, actor, verb, record, detail}` plus optional `title`, `item` (inbox item id when present) and `untrusted: true` when `detail` was taken from `title`, `message`, `reason` or `summary`. `verb` is the event type. `record` is `data.id`, else `data.record`, else `data.result.id` when present, else null. `title` is `data.title` or the current record title. `actor` reuses history attribution: `data.actor`, else `data.by` / `data.lease` / `data.last` / `data.role`, else the active lease role for `advanced` / `held` / `released` / `lease_*` when those fields are absent; owner actions are `You (web)`, `You (cli)`, or `You` from `via`; `runner_*` is `Runner`; server and inbox bookkeeping events are `System`. A policy approval stores additive `data.by: "policy"` and the activity actor is `policy`. `detail` is the first of `reason`, `summary`, `title`, `message`, cut at 120 characters. A `config_reloaded` event instead uses `config reloaded: recovered (no changes)` when `recovered` is true and `changed` is empty, otherwise `config reloaded:` followed by the `changed` names. That line is not marked `untrusted`. The record filter compares that `record` field. The `type` filter compares the event type. The RPC `view` input accepts `type` for that filter.

## Examples

`needs` item:

```json
{"id":"T-4","title":"Needs a person","kind":"task","sinceUtc":"2026-12-10T12:00:30.000Z","ageSeconds":30,"decision":"please decide","summary":"please decide","evidence":{"check":"npm test","exit_code":0},"submitter":{"role":"builder","family":"openai"},"reply":"Answer the approval form, or /approve T-4 or openboard approve T-4 / openboard reject T-4 --note \"…\"","commands":["/approve T-4","openboard approve T-4","openboard reject T-4 --note \"…\""],"seen":{"phase":"awaiting_approval","step":"human.approve","pendingHash":"…"},"requeueable":false,"gate":true,"untrusted":true}
```

`board` card:

```json
{"id":"T-3","title":"Blocked work","step":"1/2","role":"builder","tags":[],"openDependsOn":["T-2"],"blocked":"waiting on T-2","lease":null,"work":null}
```

`agents` role:

```json
{"role":"builder","class":"executor","family":"openai","model":"openai/gpt-6.2-sol","state":{"kind":"waiting","detail":"waiting: retry at 2026-12-10 12:02 UTC (quiet 1/3: unknown, « cause not available from opencode »)","until":null},"held":null,"lastExit":null,"consecutiveFailures":0,"startsToday":0,"dailyLimit":20,"roleSessions":0}
```

`failures` event: `{ts, role, causeKind, message, untrusted: true, record}`. A failed record is `{id, title, reason, untrusted: true}`. `runner_refused` is included with `runner_stopped` (`outcome: failed`) and `runner_suspended`. The bound of 20 applies to `failures.events` and, separately, to `failures.records` (cards in `failed`). Either cut sets `failures.truncated` and the top-level `truncated`.

`roadmap` node: `{id, title, kind, date, counts, percent, children}`. An `epic` also has `acceptance`. `percent` is a finite integer. Missing date or epic acceptance is `non renseigné`. There is no `priority` field.

`release` item: `{id, title, status, phase, ships, blockers, checklist}`. `checklist` steps are `done`, `current` or `pending`.

`activity` event: `{ts, actor, verb, record, detail}` plus optional `title`, `item`, additive `domain` (null when unknown), and `untrusted: true` when `detail` comes from `title`, `message`, `reason` or `summary`.

`activity` also carries a page for the Activity screen. `range` is `24h` (default), `7d` or `30d`. `filter` is `all` (default), `you`, `agents` or `problems`. `summary` is `{sessions, cardsDone, mostActiveRole, perHour}`. `perHour` has 24 hour buckets for `24h` and one bucket per day for `7d` and `30d`, oldest first. `problems` is the count of problem rows in that range after `q` and before the segment filter and the page cut. `rows` is at most 50. A further older page sets `cursor`. Pass that `cursor` back to continue. A row is `{ts, day, clock, icon, kind, card, actor, summary, eventCount}` plus optional `title`, `role`, `outcome`, `updates`, `changes` and `problem`. `day` is the UTC date. `clock` is UTC `HH:MM`. `kind` is `session`, `person`, `agent`, `problem`, `edit`, `handoff` or `runner`. One session is one row. The summary includes the failure cause when the session failed. `eventCount` is the number of folded events, not their text. Consecutive `edited` rows by the same actor on the same card within 10 minutes fold into one row with `updates` and `changes` of `{field, from, to}` for short values (at most 80 characters). Longer values are left out. A handoff event is a row whose summary is `left a handoff`. Journals with no handoff events omit that row. Consecutive runner events that are not part of a session and share one plain-language summary fold into one runner row. The web draws that summary from the event type and reason (`runner_tool` is “Agent used a tool”, a `claim_none` stop is “Session ended: nothing to claim”) and never the raw snake_case name. Home’s Today list omits `runner_tool` rows. A queued card whose `waitingReason.kind` is `guard` is drawn with the Blocked pill in Needs you. `you` is owner actions. `agents` is every other non-system row. `problems` is failed sessions, rejections, lease expiries and check failures. Assistant text, tool targets and handoff bodies are not copied. Old journals that lack these events still return `events`.

`domains` item: `{name, title, icon, owns, screens, default_new, badge}`. `badge` counts needs items plus active work (queued / in progress / in review / held) for kinds the domain owns. `screens` are the domain.yaml screen objects. A screen can include `new: {kind, child_of?}`, where `child_of` maps an open record kind to a child kind. A same-kind mapping keeps the open record’s parent. The domain can specify `default_new`. These fields are optional for existing manifests and records.

`records` row: `{id, title, kind, status, column, step, role, refs, domain, untrusted}` plus optional additive `fields` (`date`, `order`, `goal`, `acceptance` count and `risks` count when present) and additive `epic` (the epic id when the row is `part_of` or `targets` that epic). A `decision` row also has `tags` and `domainTag` (`domainTag` is the domain id on the record, or null). The `record` view already has `tags` and adds `domainTag` for a decision. Filter with `kind` (comma-separated) and optional `status` (comma-separated). Bound 100.

The web snapshot includes `needs.ids` so the top bar can count beyond the card limit and exclude queued actions. Needs items also carry additive `domain` (from the record or the owning domain; null on a single-domain board is fine).

When a needs item has a structured reason, its `summary` and `blockers` carry that reason. `options` contains the supplied choices, and `groupKey` groups cards under the oldest waiting item. The lead lists the other card IDs in `sameAs` and carries a `sameAsHash` for checking the group at confirmation.

OB14b changes how the page draws these objects. The names, fields and bounds in this contract are the lock; new views and fields are additive.

`openboard web` is an HTTP envelope around this JSON. Write mode is the default on loopback. `--read-only` opts out and is required on a non-loopback host (with `--allow-lan`): `POST /api/action` is refused. Over an SSH tunnel to loopback write mode works. One 128-bit token in the URL fragment (`#t=…`) authorizes reads; in write mode it also authorizes `POST /api/action`. `GET /api/snapshot` returns `{ version, seq, hash, generated_at, journal, write, views }` where `write` is a boolean and `views` holds `needs`, `board`, `agents`, `failures`, `roadmap`, `release` and `activity` from `viewsFromBoard`, plus web-only `stats` (`boardStats` in `src/web/server.ts`, `tasks` capped at 50). `journal` is `live` when `readLock` sees a holder and `stopped` otherwise. `GET /api/view/<name>` accepts `kind`, `tag` and `role`, the same filters as `openboard board`. `GET /api/record/<id>` is the `record` view. `GET /api/stream` sends `hello` `{ seq }`, then `changed` (`seq`, `ids`, `views`, `journal`) or `reset`. `journal` is `live` or `stopped`. A lock acquire or release emits `changed` even when `seq` is unchanged (`ids` and `views` empty). `reset` is sent when `Last-Event-ID` is not the current seq, or when it equals the current seq but the chain hash differs from the one pair `(seq, hash)` this process stored. After that reset the pair becomes the hash just read, so a later lock change still emits `changed` with `journal`. A same-size rewrite is seen by the poll (mtime and inode of each file in `.board/log/`), not only by size. A process that starts on an already rebuilt journal only knows the hash it read at startup, so it cannot detect that earlier rebuild. Text fields stay data. The page escapes them. The page reloads the snapshot on `changed` and `reset`, so a `journal` of `stopped` shows `journal stopped`. New lines in `.board/state/activity/` are an `activity` event `{ lines }` on the same stream (at most 200 sanitized lines; a `text` line is included only when `observability.show` contains `text`). A new card event is an `event` message on the same stream: the card-event object plus `card` (the record id). It uses the same bearer as the rest of `/api/stream`. `GET /api/activity?since=<iso>&session=<id>` returns the same shape `{ lines, text }` with the same bearer check, including `--read-only`.

`record.decisionFile` is set on the record view when a `decision_recorded` or `decision_file_failed` event names that card. A recorded file is `{ state: "committed", path?, commit? }`. A failure is `{ state: "failed", path?, reason? }`. The field is omitted when neither event exists. The page does not invent a commit state from the status alone.

`record.branch` is `{ name, head, ahead, merged, base }` or `null`. `base` is the branch the worktree was cut from, omitted when that name was not recorded. It is set only on the `record` view, from `runner.worktrees[id]`, by read-only git (`rev-list --count`, `merge-base --is-ancestor`, `rev-parse`) with a short timeout. `head` is at most 64 characters. `viewsFromBoard` uses the caller’s `project` when it is passed, otherwise the parent of `.board` on the journal path (`boardRoot`). A board card’s `work` field does not call git.

`record`: the fields `openboard show` prints, plus `history` (at most 200 entries in JSON). An active `lease` is `{role, session, expiresAt, model}`. `last` is `{role, family, model, summary, commit, evidence}` or null. `model` is the same string `openboard show` prints in parentheses for the lease and the last submission. The text of `openboard board record` shows the step, cites, lease, pending summary, last verdict, reason and history. History text is the last 20 lines; a longer history prints `…` on its own line before those 20.
