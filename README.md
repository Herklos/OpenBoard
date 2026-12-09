# OpenBoard

OpenBoard is a board inside [opencode](https://opencode.ai) V2. It tracks records, workflows, claims with leases, a check by a different model family, and a decision by a person. The truth is an append-only journal under `.board/`. The runtime is an opencode plugin, not a daemon.

It is early. `npm test` covers the engine with Node alone. The spikes under `spikes/` run the plugin on opencode 2.5.0 and 2.4.6 with a scripted model. A real model, a real phone and a second machine are not verified. Lot verdicts are in `docs/PLAN-STATUS.md`. The design notes are in `docs/DESIGN.md`.

## Prerequisites

- Node >= 22.18 (`package.json` `engines`).
- bubblewrap (`bwrap`) on Linux, or Seatbelt (`sandbox-exec`) on macOS. Without one of these, work agents do not start.
- opencode V2 2.5.0 or 2.4.6. Those are the versions the spikes run (`spikes/setup.sh`).

## Install

The one-liner needs a GitHub release of OpenBoard that ships `SHA256SUMS` and `openboard-<version>.tar.gz` (what `scripts/release.sh` produces), so it works once v0.1.0 is published. It installs the latest release. It needs Node >= 22.18 and installs to `~/.local` without sudo:

```sh
curl -fsSL https://raw.githubusercontent.com/Herklos/OpenBoard/main/install.sh | bash
```

Update and uninstall:

```sh
curl -fsSL https://raw.githubusercontent.com/Herklos/OpenBoard/main/install.sh | bash -s -- update
curl -fsSL https://raw.githubusercontent.com/Herklos/OpenBoard/main/install.sh | bash -s -- uninstall
```

| Command or option | Effect |
| --- | --- |
| `install` (default) | Install the latest release |
| `update` | Install a newer release, or the one given with `--version` |
| `uninstall` | Remove the command and the files this script installed |
| `--version` | Use that release instead of the latest release |
| `--prefix` | Install under this directory (default `~/.local`) |
| `--dry-run` | Print the version and the paths, and change nothing |
| `--force` | Reinstall the same version, or allow a downgrade on update |
| `--help` | List the commands and options |

Uninstall removes `$prefix/bin/openboard` when that link points at this install, and `$prefix/share/openboard`. Projects keep `.board/` and `.opencode/`. No shell profile is edited. There is no global data directory, so there is nothing else to remove.

If `~/.local/bin` is not on `PATH`, the installer prints `Add ~/.local/bin to PATH.` It does not edit a shell profile.

### From a checkout

```sh
npm ci
npm run build
openboard init ~/my-project
cd ~/my-project && openboard doctor
```

From a checkout, `bin/openboard` is the same command before it is on `PATH`. `init` copies the plugin to `.opencode/plugins/openboard.js`, the templates into `.opencode/` and `.board/`, and a SHA-256 of each file into `.board/install.json`. Running it again changes nothing you edited. `--force` replaces only untouched originals.

Then set the model of each agent in `.opencode/agents` (builder and reviewer from different families) and start opencode in the project.

## Your first board in 10 minutes

1. `npm ci`, `npm run build`, and `openboard init` in an empty project directory.
2. `openboard doctor`. A `FAIL` line must be fixed before agents work. `warn` is worth reading.
3. In `.opencode/agents`, set `builder` and `reviewer` to models from different families. `owner` is the person.
4. Start opencode in that directory.
5. In the owner agent, file a spec row: `/file spec_row Retry bound` (the command is `templates/opencode/commands/file.md`).
6. Approve it: `/approve S-1 approve` (`templates/opencode/commands/approve.md`). A person can also answer the OpenBoard approval form.
7. File a task that cites that row: `/file task Honor the bound`, and say it cites `S-1` when the agent asks. The task stays queued until the cited spec rows are approved.
8. Let the builder claim and submit, then the reviewer verify. `/needs-you` lists records waiting for a person (`templates/opencode/commands/needs-you.md`).
9. `openboard list` and `openboard show T-1` read the board without writing the journal.

Command names are the ones in `src/cli.ts` and `templates/opencode/commands`.

## Domains

A domain is a folder of workflows, skills and roles. `openboard init` installs `code`. The others are skeletons.

```sh
openboard domain list
openboard domain show ops
openboard domain install ops
openboard domain remove ops
```

Install checks the result, then writes files and `.board/domains/installed.json`. It does not replace a file you changed. `remove` keeps a file another domain still lists, and refuses while an unfinished record uses one of the domain's workflows. The CLI does not write the journal; the plugin records the install or removal at its next start.

## Readable projections

The server writes `.board/BOARD.md`, one Markdown file per record in `.board/records/`, and a snapshot in `.board/state/`. These are derived. The journal is the source of truth. Shown leases are the expiry on the claim event, because renewals are not journaled.

`openboard rebuild` regenerates them. `openboard export <dir>` copies the Markdown. `openboard verify` checks the hash chain and the files on disk. None of these write `.board/log/`.

## What the sandbox imposes

Agent shells run in bubblewrap on Linux or Seatbelt on macOS. `.board/`, `.opencode/`, `opencode.json` and `opencode.jsonc`, and opencode's config, data and state directories are read-only. `OPENCODE_*` is removed from the environment. On Linux the wrapper also uses a separate PID namespace.

File tools are refused on those paths by a hook. Plugins and MCP servers run in the server, outside the sandbox. The server password is the owner boundary: RPC has no caller identity and no approve or decide method.

Without a usable sandbox, claims and agent shells are refused. `OPENBOARD_UNSAFE_NO_SANDBOX=1` opts out and is logged. The runner will not start in that mode. See the tiers in `docs/DESIGN.md` and the threats in `docs/THREAT_MODEL.md`.

## Runner

The runner is off by default. Set `runner.enabled: true` in `.board/config.yaml` and start the server with `OPENBOARD_RUNNER=1`.

Defaults: one session at a time, one per role, 20 starts per UTC day, 30 tool calls per session, 120 seconds idle. A session that claims nothing is not a failure. A session that claimed and then stopped without submitting, verifying or asking for approval is one. After three failures a role waits until the owner calls `board_runner_resume`.

Create `.board/runner.stop` to stop active sessions and block new ones. Remove it to allow starts again. `roadmap-planning` stays `workflow_unsupported` because `file:` workflow entries are outside the runner.

## What it enforces

- A task is claimable only when the spec rows it cites are approved and its dependencies are done.
- A submit needs `{check, exit_code: 0}` evidence for the role's check.
- The verifier's model family must differ from the author's, and a session cannot verify its own work.
- Three rejected rounds hand the record to a person. Only the owner agent calls `board_decide`. Decisions do not go over RPC.

## Further reading

- `docs/OPERATING.md` — start, approve, backup, evidence, a bad journal.
- `docs/THREAT_MODEL.md` — assets, actors, what is checked.
- `docs/PLAN-STATUS.md` — each lot, its merge SHA, and the verdict.
- `docs/DESIGN.md` — the design and the spike findings.
- `CHANGELOG.md` — 0.1.0 and the known limitations.
- `docs/agents/REVIEW.md` — checklist for a review of a change.

## Develop

```sh
npm test
npm run conformance
```

`npm test` is Node only. `npm run conformance` replays the shared scenarios. The live gate is `spikes/run_all.sh` after `spikes/setup.sh`, on 2.5.0 and 2.4.6. Do not commit a Linux evidence directory as is (`docs/OPERATING.md`).

MIT licensed. See `LICENSE`.
