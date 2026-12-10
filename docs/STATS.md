# `openboard stats`

`src/stats.ts` is the only place that calculates these figures. `openboard stats` prints them. `openboard stats --json` prints the same object as one JSON line. `openboard list` reads through `Board.openReadOnly`. `openboard stats` reads the raw journal (`EventLog.openReadOnly`): no lock, no server, no snapshot write.

`--since <iso>` sets the start of the window. The end is the last event timestamp. Task durations still use that task's events from before the window. Rates, parallelism, occupancy and `requeued` use the window. `held` is the number of records whose phase is `held` at the end of the journal.

Times are milliseconds. `tasksPerHour`, `average` and `occupied` are rounded to 6 decimal places. `occupied` is the share of the window in which the role had at least one session, from 0 to 1. `average` is the time-weighted count of simultaneous sessions of that role. `max` is the peak of that count. Sessions are `runner_started` to `runner_stopped` for the same role and session.

A finished task has `kind: "task"` and a later `advanced` or `held` with `phase: "done"` or `status: "done"`. `waitMs` is filing to the first `claimed`. `buildMs` is that claim to the first `advanced` that carries `last` (the submission). `reviewWaitMs` is that submission to the next `claimed` whose role is a verifier (`class: validator` or `independent_of` in config). `reviewMs` is that claim to the next event that leaves the lease (`advanced`, `held`, `released`, `requeued`, `lease_expired`, `lease_released`). `totalMs` is filing to done. `humanMs` is time in `awaiting_approval` (`advanced` or `held` with that phase, until the next event that leaves it). Human time is subtracted from each machine span it overlaps. It is not added into `totalMs`.

A count of events that did not happen is 0. A duration whose endpoint is missing is `n/a (<reason>)`, never 0. Reasons include `no events`, `empty window`, `no runner_started`, `no runner_stopped`, `no claim`, `no submission`, `no verifier claim`, `no verification`, `no filed`, `awaiting_approval open`, `bad timestamp`. A failed stop with no `cause.kind` is counted under the key `n/a (cause absent)`.

`tasks` is ordered by done time, then id. Role names and failure keys are sorted.

## Names

```names
stats: window, tasksPerHour, parallelism, held, requeued, tasks, roles
window: since, until
task: id, waitMs, buildMs, reviewWaitMs, reviewMs, totalMs, humanMs
parallel: max, average
role: sessions, occupied, idle, limit, failures
```

## Example

```json
{"window":{"since":"2026-06-01T00:00:00.000Z","until":"2026-06-01T00:40:00.000Z"},"tasksPerHour":4.5,"parallelism":{"builder":{"max":2,"average":1.5},"reviewer":{"max":1,"average":0.3}},"held":1,"requeued":1,"tasks":[{"id":"T-2","waitMs":120000,"buildMs":600000,"reviewWaitMs":360000,"reviewMs":240000,"totalMs":1320000,"humanMs":0}],"roles":{"builder":{"sessions":2,"occupied":1,"idle":0,"limit":0,"failures":{}}}}
```
