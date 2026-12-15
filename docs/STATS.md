# `openboard stats`

`src/stats.ts` is the only place that calculates these figures. `openboard stats` prints them. `openboard stats --json` prints the same object as one JSON line. `openboard list` reads through `Board.openReadOnly`. `openboard stats` reads the raw journal (`EventLog.openReadOnly`): no lock, no server, no snapshot write.

`--since <iso>` and `--until <iso>` set the inclusive window bounds. The defaults are the first and last journal timestamps. An explicit end before an explicit start is a usage error. Task durations still use events from before the window. Rates, parallelism, occupancy and `requeued` use the window. `held` counts records in the held phase at the end of the window.

Times are milliseconds. `tasksPerHour`, `average` and `occupied` are rounded to 6 decimal places. `occupied` is the share of the window in which the role had at least one session, from 0 to 1. `average` is the time-weighted count of simultaneous sessions of that role. `max` is the peak of that count. Sessions are `runner_started` to `runner_stopped` for the same role and session. A session with a recorded stop contributes only its overlap with the window, even if it stops after `--until`. Stop outcomes count only when the stop falls within the window.

`finished` counts every kind that reaches `phase: "done"` or `status: "done"` on `advanced` or `held` inside the window. `count` is that number. `byKind` is the same cards grouped by the kind on the filing. `medianMs` is the median wall-clock time from `filed` to done for those cards that have a filing. With none, it is `n/a (no finished cards)`.

A finished task has `kind: "task"` and a later `advanced` or `held` with `phase: "done"` or `status: "done"`. `waitMs` is filing to the first `claimed`. `buildMs` is that claim to the first `advanced` that carries `last` (the submission). `reviewWaitMs` is that submission to the next `claimed` whose role is a verifier (`class: validator` or `independent_of` in config). `reviewMs` is that claim to the next event that leaves the lease (`advanced`, `held`, `released`, `requeued`, `lease_expired`, `lease_released`). `totalMs` is filing to done. `humanMs` is time in `awaiting_approval` (`advanced` or `held` with that phase, until the next event that leaves it). Human time is subtracted from each machine span it overlaps. It is not added into `totalMs`.

`rejections` counts validator reject verdicts by role in the window, including rejects that exhaust the retry loop. `cycleMs` is the median time from `claimed` to `released`, `advanced` or `held` for leases ending in the window. The full duration counts if the claim predates the window. An even sample uses the mean of its two middle durations. A role with no qualifying lease duration reports `n/a (no leases)`. Roles with lease activity or rejections can appear with zero runner sessions and `n/a (no runner_started)` occupancy.

`ownerFiled` counts filings with `by.role: owner` in the window, including each child filed with a parent. `gates` counts `advanced` events in the window that leave `awaiting_approval`, grouped by the kind on the original filing. An event with `by: policy` counts under `policy`. Other approvals count under `owner`, including mid-step approvals. Rejections are excluded. Both maps have sorted kind keys and are empty when there are no counts.

A count of events that did not happen is 0. A duration whose endpoint is missing is `n/a (<reason>)`, never 0. Reasons include `no events`, `empty window`, `no runner_started`, `no runner_stopped`, `no claim`, `no submission`, `no verifier claim`, `no verification`, `no filed`, `awaiting_approval open`, `bad timestamp`. A failed stop with no `cause.kind` is counted under the key `n/a (cause absent)`.

`usage` totals `runner_stopped` events whose timestamp is inside the window. `total`, `byRole`, `byModel` and `byProvider` each map to `sessions`, `input`, `output`, `reasoning`, `cacheRead`, `total` and `cost`. `total` on a row is input, output, reasoning, cache read and cache write, summed over the sessions that reported them. A group with at least one report is numeric. `missingTokens` and `missingCost` are the sessions in that group that did not report, and they are omitted when every session reported or when none did. A group where no session reported stays `n/a (not reported)`. Those sessions still count in `sessions`. They are not added as 0. The provider is the part of `model` before the first `/` (`data.model`, or `diag.model` when the top-level field is absent). With no stop in the window, `usage` is `n/a (no runner_stopped)`, or `n/a (empty window)` when the window has no duration. `--json` keeps the raw numbers, including cost and the window as ISO timestamps. The text report and the Stats screen print the window in local time with the zone (`since 2026-12-07 07:14 CET (06:14 UTC)`). They print token counts and other counts with at most 3 significant digits and a k/M/B/T suffix (`725000` is `725k`, `1234567` is `1.23M`, `999950` is `1M`). The Stats screen puts the exact number on the cell title. Cost stays dollars with two decimals (`$0.14`). A non-zero cost under one cent is `<$0.01`. The text report says `1 session` when a role has one session and `N sessions` otherwise.

`tasks` is ordered by done time, then id. Role names and failure keys are sorted.

`chart` feeds the Stats screen. `days` is finished cards of any kind per local day from the start of the window through its end, the same cards as `finished.count`. `timeMs` is `working` (build plus review), `you` (human wait), `merge` (review wait) and `held` (time in the held phase inside the window). `occupancy` is the peak simultaneous sessions in each cell: 24 hour cells when the window is at most 36 hours, otherwise one cell per local day. `maxParallel` is the highest of those cells. The text report does not print `chart`. `--json` includes it. The Stats screen shows a 7 d or 30 d control and four headlines: cards done (`finished.count`, with the kind split), median cycle (`finished.medianMs`), tokens and spend (`usage.total`). A partial token or cost total notes how many sessions reported no usage. Throughput, where the time goes, usage by model, and the occupancy strip stay on the page.

## Names

```names
stats: window, tasksPerHour, parallelism, held, requeued, tasks, finished, chart, roles, ownerFiled, gates, usage
chart: days, timeMs, occupancy, maxParallel
window: since, until
task: id, waitMs, buildMs, reviewWaitMs, reviewMs, totalMs, humanMs
parallel: max, average
role: sessions, occupied, idle, limit, failures, rejections, cycleMs
gate: owner, policy
finished: count, medianMs, byKind
usage: byRole, byModel, byProvider, total
usage row: sessions, input, output, reasoning, cacheRead, total, cost, missingTokens, missingCost
```

## Example

```json
{"window":{"since":"2026-06-01T00:00:00.000Z","until":"2026-06-01T00:40:00.000Z"},"tasksPerHour":4.5,"parallelism":{"builder":{"max":2,"average":1.5},"reviewer":{"max":1,"average":0.3}},"held":1,"requeued":1,"tasks":[{"id":"T-2","waitMs":120000,"buildMs":600000,"reviewWaitMs":360000,"reviewMs":240000,"totalMs":1320000,"humanMs":0}],"roles":{"builder":{"sessions":2,"occupied":1,"idle":0,"limit":0,"failures":{},"rejections":0,"cycleMs":750000}},"ownerFiled":{"task":1},"gates":{"task":{"owner":1,"policy":0}},"usage":{"byRole":{"builder":{"sessions":2,"input":"n/a (not reported)","output":"n/a (not reported)","reasoning":"n/a (not reported)","cacheRead":"n/a (not reported)","total":"n/a (not reported)","cost":"n/a (not reported)"},"planner":{"sessions":1,"input":"n/a (not reported)","output":"n/a (not reported)","reasoning":"n/a (not reported)","cacheRead":"n/a (not reported)","total":"n/a (not reported)","cost":"n/a (not reported)"},"reviewer":{"sessions":1,"input":"n/a (not reported)","output":"n/a (not reported)","reasoning":"n/a (not reported)","cacheRead":"n/a (not reported)","total":"n/a (not reported)","cost":"n/a (not reported)"}},"byModel":{"n/a (not reported)":{"sessions":4,"input":"n/a (not reported)","output":"n/a (not reported)","reasoning":"n/a (not reported)","cacheRead":"n/a (not reported)","total":"n/a (not reported)","cost":"n/a (not reported)"}},"byProvider":{"n/a (not reported)":{"sessions":4,"input":"n/a (not reported)","output":"n/a (not reported)","reasoning":"n/a (not reported)","cacheRead":"n/a (not reported)","total":"n/a (not reported)","cost":"n/a (not reported)"}}}}
```
