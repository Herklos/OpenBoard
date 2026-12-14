# Conformance scenarios

These JSON files are calls against the OpenBoard board tools. An executor on another product can replay the same files. This suite does not change that product.

Run them here with `npm run conformance`. That runs `conformance/run.ts`. Each file is one scenario on a fresh board. There are 40 scenario files. The process prints one line per scenario, then `N scenarios, P passed, F failed`. It exits 1 when any scenario fails.

## Format

Each file is one scenario:

- `name`, `description`, and `tags` (a list of strings).
- `domains` is optional. It names extra domain folders copied onto the board, besides `engineering` and `projects`. `ops-incident-handoff.json` lists `ops` and `product`.
- `steps`, in order. A step is either a clock move or one tool call.
- `advance_minutes` moves the board clock forward by that many minutes. The lease in `templates/board/config.yaml` is 40 minutes.
- A tool call has `as`, `tool`, optional `input`, and `expect`.
- `as` has `agent`, `session`, and `model`. `model` is a `provider/model` string. Two families used here are `openai/gpt-6.2-sol` and `anthropic/claude-opus-5-5`. An empty model is enough for the owner agent.
- `tool` is a board tool name from `src/tools.ts`, such as `board_file` or `board_decide`.
- `input` is the tool argument object. Omit it for an empty input.
- `expect` is `{ "ok": true }` when the call must not refuse, or `{ "error": "<code>" }` when it must refuse with that code. The code is the `error` field of the tool JSON result.
- `expect.result` is optional on an `ok` step. It is an object compared as a subset of the tool's JSON: each named field must be present and match, and nested objects are compared the same way. Arrays and scalars must be equal. `{ "ok": true }` alone does not look at the body, so a claim that returns `{ "none": true }` and a claim that returns a record both pass it. Use `"result": { "none": true }` when the call must claim nothing, or `"result": { "id": "T-1" }` when it must return that record.
- `approvals` is optional. When it is set, the runner appends that object as the `approvals` block of the scenario `config.yaml` before the first step. Other scenarios leave the template config unchanged, so every gate stays with the owner.
- `final.records` is optional. For each record id, the named fields are compared with the board record: `status`, `phase` (`run.phase`), `step` (the current flow entry: a step name or a gate name), `tags`, and `reason` (`run.reason`).
- `final.count` is optional. When it is set, the board must contain exactly that many records after the steps. An extra record of another kind fails the scenario.

Record ids are assigned in filing order per kind: `S-1`, `T-1`, `E-1`, `I-1`, `R-1`, and so on.

An owner-only tool (`board_decide`, `board_requeue`, `board_tag`, `board_runner_resume`) called by an agent other than `owner` fails with `owner_only` before the engine runs. That is the same gate as `src/plugin.ts`.

## How another executor replays a file

1. Open an empty board with the same workflows the scenario needs (code, growth, and ops) and a clock that starts at a fixed instant.
2. For each step, either advance the clock by `advance_minutes`, or call `tool` as `as.agent` in `as.session` with model `as.model` and the given `input`.
3. Compare the refusal code with `expect.error`, or require success when `expect.ok` is true. When `expect.result` is set, every field in it must appear in the tool JSON.
4. After the steps, read each id in `final.records` and compare the listed fields. When `final.count` is set, the board has exactly that many records.

`npm run conformance` is the OpenBoard executor. It uses `runTool` in `src/tools.ts` and deletes its temp directory when the scenario ends.

## Not applicable

Some HBoard behaviours are not applicable to this suite:

- Idempotency keys and replay of the same call are not applicable. OpenBoard does not take an idempotency key on these tool calls.
- The HTTP API and role tokens are not applicable. These files call tools, not HTTP.
- Owner decisions over HTTP are not applicable. The owner acts here as the `owner` agent through `board_decide`.
- SQLite storage is not applicable. OpenBoard stores the journal as a file.
- Multi-project is not applicable. Each scenario uses one board.
- The guard `tasks_cite_spec` and the `planner.split_tasks` step after `human.approve` are OpenBoard. They are not applicable to an HBoard replay until HBoard ships the same `spec-change` workflow. The scenario files still run here.
- `board_requeue` (sending a held record back with a note the next claim reads) is OpenBoard. HBoard has no matching tool in this suite. `owner-requeue.json` still runs here.
