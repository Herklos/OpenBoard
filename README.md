# OpenBoard

An [HBoard](https://github.com/Herklos/Board)-style board that runs inside [opencode](https://opencode.ai) V2: records, workflows, claims with leases, independent verification across model families, human approval, and an audit log. State is plain files in `.board/`; the runtime is an opencode plugin instead of a daemon.

**Status: first spike.** The engine (`src/`) is tested with Node alone. The plugin glue (`.opencode/plugins/board.ts`) has not been run against a live opencode. See `docs/DESIGN.md` for what is verified, what is not, and the spike plan; `docs/REUSE.md` for what comes from HBoard.

```
.board/config.yaml          roles, model families, lease time
.board/workflows/*.yaml     HBoard workflow shape
.board/log/events.ndjson    append-only, hash-chained truth (created at first run)
.opencode/agents/           planner, builder, reviewer, owner
.opencode/skills/           plan, build, verify
.opencode/commands/         /needs-you /approve /file
.opencode/plugins/board.ts  the board_* tools and the .board/ write guard
src/                        engine: event log, store, guards, tools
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
- Agents cannot write `.board/` through the edit tools (cooperative tier, plus a hook that rejects such calls). A shell can still bypass this: see the enforcement tiers in `docs/DESIGN.md`.

MIT licensed.
