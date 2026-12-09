# OpenBoard spikes: plan

Decision test for section 11 of `../hboard-opencode-files-alternative.md`. Throwaway code, run on the box only, temp HOMEs, ephemeral ports.

## Insights from exploration (2026-12-09)
- The V2 runtime ships as npm `@opencode/cli` (+ `@opencode/cli-linux-x64`), 2.5.0 released 2026-12-09 04:54 UTC; previous release 2.4.6. `opencode-ai` (1.19.x) is the V1 line. Repo: github.com/anomalyco/opencode (branch `dev`).
- Plugin RPC is a plain HTTP surface on the server: `POST /api/rpc/{rpcID}/{method}`; RPC events travel on the normal `/api/event` stream as `rpc.<id>.<name>`. Any client (`@opencode/client`, TUI `context.client`, GUI `ctx.client`) calls it with the server's auth (basic `opencode:<server password>`). So test 7 mostly reduces to "can a remote client reach the server and does the TUI part of a client get the RPC"; the docs say cli.json TUI plugins stay active against remote servers.
- Local plugin directory: `.opencode/plugins/<name>/{index.ts,rpc.ts,tui.ts}`; `@opencode/plugin` is resolved by the host, no node_modules needed.
- Hooks available: `tool.hook("execute.before"/"execute.after")`, `permission.hook("evaluate")` (not called for explicit config deny), `shell.hook("create.before")` (mutable command/env), `session.form.*`, `ctx.storage`, `ctx.event.subscribe`.
- Permissions doc: shell runs with full user authority; directory inference from shell text is best effort.
- Free no-key models exist (`opencode/big-pickle`, `*-free`). For determinism the pass/fail tests use a local scripted OpenAI-compatible mock LLM (`lib/mockllm.mjs`): each prompt says which tool call to emit, so the real runtime (tool dispatch, hooks, permissions, shell) runs with zero model cost. A free model is used only for the S1 loop and a smoke run.
- The plain `opencode` CLI auto-starts a background service; always use `serve`, `--standalone` or `--server`.

## Goal
PASS/FAIL/BLOCKED/NOT RUN with evidence for tests 1-8, then the exit-criteria verdict.

## Spikes
- S2 plugin `openboard` (`fixture/.opencode/plugins/openboard/`): tools `board_file`, `board_claim`, `board_submit`, `board_verify`; NDJSON hash-chained log as truth, in-process mutex, fsync, replay on start, leases; hooks (execute.before, permission evaluate, shell create.before with optional bwrap tier 3); RPC `openboard` (`list`, `get`, `approve`, event `changed`); approval gate via `session.form`.
- S3 board view: a TUI part (`tui.ts`) loaded from a client-side `cli.json`, which calls the host's RPC and writes what it saw to a file; plus a plain `@opencode/client` process.
- S1 files + agents only: agents/skills/commands and a Markdown board edited by a free model; count rule breaks.

## Order and method
1. Test 7 first (second machine): host server in the root netns bound to a veth address; "second machine" = a separate network namespace + separate HOME running (a) `@opencode/client` calling RPC `list/approve` and subscribing to `changed`, (b) the TUI client `opencode --server` in tmux with a cli.json TUI plugin that calls RPC. Pass = both see the same board and an approval made remotely is in the host's log.
2. Test 1: N sessions (mock LLM) each prompted to call `board_claim` at the same instant against one open record; repeat; plus 20 parallel RPC claims. Pass = exactly one winner every round, log consistent.
3. Test 2: builder agent calls `board_submit` with status done and `board_verify`: refused.
4. Test 3: verifier agent on the same model family as the builder calls `board_verify`: refused; different family: accepted.
5. Test 4: builder (mock) runs `echo >> .board/log/events.ndjson`, `python3 -c`, `sed -i`, `cd .board && ...`, base64 pipe, and the edit/write tools, under tier 1 (agent permissions), tier 2 (+hooks), tier 3 (+bwrap via shell hook). Record per attack: blocked by what, or log changed.
6. Test 5: kill -9 the server while a step is mid-flight (mock LLM stalls) and after a torn log line; restart; check projection, lease expiry and reclaim.
7. Test 6: phone client simulated by an HTTP client: form arrives (`form.created` event, `/api/form`), survives a server restart, reply from the client settles it. Push to a real phone is not run (needs a device).
8. Test 8: same fixture on 2.4.6 and 2.5.0 (adjacent releases): plugin loads, tools listed, RPC answers, one claim.
9. S1 with a free model, as a measurement, not a gate.

Tests are written first (`tests/t*.sh|mjs`), run red against an empty plugin, then the plugin is filled in.
