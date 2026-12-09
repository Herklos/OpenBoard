# OpenBoard

An [HBoard](https://github.com/Herklos/Board)-style board that runs inside [opencode](https://opencode.ai) V2: records, workflows, claims with leases, independent verification across model families, human approval, and an audit log. State is plain files in `.board/`; the runtime is an opencode plugin instead of a daemon.

**Status: early.** The engine (`src/`) is tested with Node alone. The plugin glue (`src/plugin.ts`, installed as `.opencode/plugins/openboard.js`) runs against opencode 2.5.0 and 2.4.6 in the tests under `spikes/`, with a scripted mock LLM; it has not run with a real model, phone or second machine. See `docs/DESIGN.md` for what is verified and what is not, and `docs/REUSE.md` for what comes from HBoard.

```
src/                        engine (event log, store, guards, tools), sandbox helpers, RPC contract, plugin glue, CLI
templates/board/            .board/config.yaml, copied by `openboard init`
templates/opencode/         agents (planner, builder, reviewer, owner), commands (/needs-you /approve /file)
templates/domains/<name>/   domain.yaml, workflows/, skills/: code (full), product, growth, security, ops (skeletons)
scripts/build.mjs           esbuild: dist/plugin.js (autonomous, imports nothing from the project), dist/cli.js and dist/tui.js
clients/                    TUI view (supported, installed by `init --clients --client-config <dir>`) and GUI view (UNVERIFIED, no desktop)
bin/openboard               the CLI
spikes/                     live-opencode tests and the spike report (spikes/README.md)
```

## Install in a project

```sh
git clone https://github.com/Herklos/OpenBoard && cd OpenBoard
npm ci && npm run build
bin/openboard init ~/my-project      # or: npm link, then `openboard init`
cd ~/my-project && openboard doctor
```

`init` copies the built plugin to `.opencode/plugins/openboard.js`, the templates to `.opencode/` and `.board/`, and records a SHA-256 per file in `.board/install.json`. Running it again changes nothing. It never overwrites a file you changed or one it did not install; `--force` only replaces untouched originals with a newer template. It refuses `node_modules` and a journal written by another log format. Then set the model of each agent in `.opencode/agents/*.md` (builder and reviewer from different families) and start opencode in the project.

Read-only commands, safe next to a running server (they never write the journal): `openboard list [--needs-you] [--status s]`, `openboard show <id>`, `openboard verify` (hash chain and projections), `openboard doctor` (Node, bubblewrap, opencode version, install hashes, journal, protected directories; exit 1 on a blocking failure).

## Domains

A domain is a folder of files (manifest, workflows, skills, roles) installed into a project. `openboard init` installs `code`; the others are valid skeletons (`content: skeleton`) that reuse the code skills.

```sh
openboard domain list                # installed and available
openboard domain show ops
openboard domain install ops [--force]
openboard domain remove ops
```

Install validates first (YAML, workflows load, roles and skills exist), then writes atomically, the manifest `.board/domains/installed.json` last (name, version, SHA-256 per file). Reinstalling never replaces a file you changed; `remove` deletes only untouched originals, keeps files another domain still lists, and is refused while an unfinished record uses one of the domain's workflows. The CLI never writes the journal: the plugin records `domain_installed` / `domain_removed` lines at its next start. `board_file` accepts an optional `domain`; the record carries it and gets that domain's workflow for its kind.

## Readable projections

The server generates `.board/BOARD.md`, one Markdown file per record in `.board/records/`, and a snapshot cache in `.board/state/`. These files are git-ignored. The journal is the source of truth. Displayed leases show the expiry granted by the claim event because renewals are not journaled.

Use `openboard rebuild` to regenerate the files and remove stale record pages, `openboard export <dir>` to copy the readable views, and `openboard verify` to check the journal and existing projections. These commands leave the journal untouched.

## Develop

```sh
npm ci
npm test                  # engine, init, CLI, build: Node alone, no opencode
npm run build && bin/openboard init .   # this checkout's own dev install (git-ignored)
```

In this repository `.opencode/plugins/board.ts` is a thin entry that loads `src/plugin.ts` directly, so `init .` does not add the bundle as a second plugin; the agents, skills, commands and `.board/` files it installs are git-ignored.

## What it enforces

- A task is claimable only when the spec rows it cites are approved and its dependencies are done.
- Submitting needs `{check, exit_code: 0}` evidence naming the role's check.
- Verification is a separate stage: the verifier's model family must differ from the author's, and a session cannot verify its own work.
- Three rejected rounds hand the record to a person. Only the owner agent can call `board_decide`.
- Agents cannot write `.board/` or opencode's own files: file tools are refused by a hook, and every shell command runs in bubblewrap on Linux or Seatbelt on macOS with those paths read-only. Without a usable sandbox the work agents do not start (`OPENBOARD_UNSAFE_NO_SANDBOX=1` opts out and is logged). See the enforcement tiers in `docs/DESIGN.md`.
- Owner decisions never go over RPC (it has no caller identity): they go through the owner agent's `board_decide` or the approval forms, which are re-issued after every restart.

MIT licensed.

## Runner

The runner is disabled by default. Set `runner.enabled: true` in `.board/config.yaml`
and start the server with `OPENBOARD_RUNNER=1` to let it start role sessions for queued work.
The default limits are one concurrent session total, one per role, 20 starts per UTC day,
30 tool calls per session, and 120 seconds of inactivity.

The runner starts sessions only under an enforced sandbox: it refuses when the sandbox is
unavailable and when it is switched off by the unsafe override. A session that finds nothing to
claim from the start is not a failure (another session took the work); a session that claimed a
record and ended without submitting, verifying or requesting approval is one.

After three consecutive failures, a role appears under **Needs you** until the owner calls
`board_runner_resume`. Create `.board/runner.stop` to stop active runner sessions and prevent
new starts. The journal records runner starts, stops, refusals, suspensions, and resumes.
`roadmap-planning` still returns `workflow_unsupported` because `file:` workflow entries are
outside the runner's scope.
