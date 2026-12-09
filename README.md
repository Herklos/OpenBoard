# OpenBoard

An [HBoard](https://github.com/Herklos/Board)-style board that runs inside [opencode](https://opencode.ai) V2: records, workflows, claims with leases, independent verification across model families, human approval, and an audit log. State is plain files in `.board/`; the runtime is an opencode plugin instead of a daemon.

**Status: early.** The engine (`src/`) is tested with Node alone. The plugin glue (`.opencode/plugins/board.ts`) runs against opencode 2.5.0 and 2.4.6 in the tests under `spikes/`, with a scripted mock LLM; it has not run with a real model, phone or second machine. See `docs/DESIGN.md` for what is verified and what is not, and `docs/REUSE.md` for what comes from HBoard.

```
.board/config.yaml          roles, model families, lease time
.board/workflows/*.yaml     HBoard workflow shape
.board/log/events.ndjson    append-only, hash-chained truth (created at first run)
.opencode/agents/           planner, builder, reviewer, owner
.opencode/skills/           plan, build, verify
.opencode/commands/         /needs-you /approve /file
.opencode/plugins/board.ts  the board_* tools, read-only RPC, approval forms, sandbox and guards
src/                        engine (event log, store, guards, tools), sandbox helpers, RPC contract
spikes/                     live-opencode tests and the spike report (spikes/README.md)
```

## Try the engine

```sh
npm install
npm test
```

## What it enforces

- A task is claimable only when the spec rows it cites are approved and its dependencies are done.
- Submitting needs `{check, exit_code: 0}` evidence naming the role's check.
- Verification is a separate stage: the verifier's model family must differ from the author's, and a session cannot verify its own work.
- Three rejected rounds hand the record to a person. Only the owner agent can call `board_decide`.
- Agents cannot write `.board/` or opencode's own files: file tools are refused by a hook, and every shell command runs in bubblewrap with those paths read-only. Without bubblewrap the work agents do not start (`OPENBOARD_UNSAFE_NO_SANDBOX=1` opts out and is logged). See the enforcement tiers in `docs/DESIGN.md`.
- Owner decisions never go over RPC (it has no caller identity): they go through the owner agent's `board_decide` or the approval forms, which are re-issued after every restart.

MIT licensed.
