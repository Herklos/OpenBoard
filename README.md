# OpenBoard

A local board where agents do the work and a person approves it. The journal stays in the repo.

![The board, as a task is added, built, reviewed by another model family, and approved](docs/img/hero.gif)

A task goes from To do to Done. A builder works it in its own worktree, a reviewer from another model family checks it, and you approve. The loop is 12 seconds.

## How it works

A planner files the work, a builder implements it, and a reviewer from a different model family checks the evidence. The card keeps the steps, the check, and the cost.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/drawer-dark.png">
  <img src="docs/img/drawer-light.png" alt="Card drawer for Rate-limit POST /api/action, with the check, the cost, and Approve" width="1100">
</picture>

## Decide in one place

Needs me lists what is waiting on you. A question can offer up to three options, with one marked recommended.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/needs-dark.png">
  <img src="docs/img/needs-light.png" alt="Needs me, with a spike that asks you to pick one of three options" width="1100">
</picture>

## See what happened

Activity groups the journal by card and session and shows the cost.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/activity-dark.png">
  <img src="docs/img/activity-light.png" alt="Activity, with sessions grouped by card and the cost of each" width="1100">
</picture>

## Or stay in the terminal

`openboard up` prints the board and the web URL. `openboard approve` queues the decision. The light board is also saved for sharing.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/cli-dark.png">
  <img src="docs/img/cli-light.png" alt="Terminal output of openboard up --no-opencode and openboard approve T-24 --yes on the demo board" width="1100">
</picture>

![The board in the light theme](docs/img/social.png)

OpenBoard is a board inside [opencode](https://opencode.ai) V2. It tracks records, workflows, claims with leases, a check by a different model family, and a decision by a person. The truth is an append-only journal under `.board/`. The runtime is an opencode plugin, not a daemon.

One project has one `.board`, in the main checkout. An executor with `isolation: worktree` works on `board/<id>-<slug>` in a worktree beside the checkout. A person merges that branch. The journal is not merged.

Product Context includes the rules agents follow: a standard set (OB1–OB9) plus this repo's changes in `.board/rules.yaml`. Reviewers cite a rule id when they send work back. `GET /api/rules` returns the merged list.

`openboard web` shows the same views in a browser on this machine. `GET /api/settings` and, in write mode, `PUT /api/settings` read and save `.board/config.yaml` and role models. Home opens on a Today strip (sessions, done, failed, spend) that links to Stats, then what is running, what is waiting on you, and which roles are idle. Activity is one row per card run. A field filters by role, card or problems, and runner events sit on one line. Open **Agents** for runner controls, writer status, and recent activity. Write mode is the default on loopback: one 128-bit token in the URL fragment authorizes reads and inbox-only writes, and the page does not use the opencode password. `--read-only` opts out (that token cannot write, and `POST /api/action` is refused) and is required on a non-loopback host together with `--allow-lan`. `--open` opens the printed URL in the default browser after the server starts. A phone over a non-loopback host must use `--read-only`. Over an SSH tunnel to loopback write mode works. not verified on a phone (`docs/OPERATING.md`). The desktop client in `clients/gui/` is compiled and typed; never executed in OpenCode Desktop (`docs/DESKTOP_NOTES.md`).

It is early. `npm test` covers the engine with Node alone. The spikes under `spikes/` run the plugin on opencode 2.5.1, 2.5.0, or 2.4.6 with a scripted model. A real model, a real phone and a second machine are not verified. Lot verdicts are in `docs/PLAN-STATUS.md`. The design notes are in `docs/DESIGN.md`.

## Prerequisites

- Node >= 22.18 (`package.json` `engines`).
- bubblewrap (`bwrap`) on Linux, or Seatbelt (`sandbox-exec`) on macOS. Without one of these, work agents do not start.
- opencode V2 2.5.1, 2.5.0 or 2.4.6. Those are the versions the spikes run (`spikes/setup.sh`, `src/versions.ts`). `openboard doctor` prints `ok` for one of them and `warn: version X.Y.Z not verified` for any other. That line is never `FAIL`.

## Install

The one-liner installs the latest release from GitHub (the first is v0.1.0). It downloads `openboard-<version>.tar.gz` and checks it against the release's `SHA256SUMS`, both made by `scripts/release.sh`. It needs Node >= 22.18 and installs to `~/.local` without sudo. After a successful install, a `node` that resolves under nvm, fnm, volta, or asdf prints one stderr note (the install still succeeds), and `openboard doctor` reports the same fact on `node on PATH` (`warn`, never `FAIL`, when `env node --version` cannot run `bin/openboard`'s `#!/usr/bin/env node`).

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

Use this instead of the one-liner to run from source or to run the spikes.

Node must be 22.18 or newer (`node -v`) before this block. The block does not need root.

```sh
git clone https://github.com/Herklos/OpenBoard.git
cd OpenBoard
npm ci
npm run build
mkdir -p "$HOME/.local"
npm install -g --prefix "$HOME/.local" .
export PATH="$HOME/.local/bin:$PATH"
command -v openboard
( cd spikes && VERSIONS=2.5.0 ./setup.sh )
export PATH="$PWD/spikes/oc/2.5.0/node_modules/.bin:$PATH"
openboard init "$HOME/my-project"
cd "$HOME/my-project" && openboard doctor
```

`npm install -g --prefix "$HOME/.local" .` puts `openboard` on that prefix (`package.json` `bin`). No root is required. `spikes/setup.sh` with `VERSIONS=2.5.0` installs opencode under `spikes/oc/2.5.0` and does not touch `~/.config/opencode`. `init` creates the project directory when it is missing and prints `created <dir>` (`src/install.ts`, `test/install.test.ts`). It copies the plugin to `.opencode/plugins/openboard.js`, the templates into `.opencode/` and `.board/`, and a SHA-256 of each file into `.board/install.json`. Running it again changes nothing you edited. `--force` replaces only untouched originals.

`openboard init` does not install the TUI plugin in the project. It prints the fish command `openboard init --clients --client-config "$HOME/.config/opencode"` (or `"$XDG_CONFIG_HOME/opencode"` when that variable is absolute). `openboard init --clients --client-config <dir>` does not edit opencode's configuration. The client config dir is the folder that contains `cli.json`. The default is the first path from `opencodeDirs` in `src/sandbox.ts`: `$HOME/.config/opencode`, or `$XDG_CONFIG_HOME/opencode` when `XDG_CONFIG_HOME` is absolute. The command prints that default, the directory you passed, and the exact line to add: `"plugins": ["<that dir>/openboard"]`. It does not write `cli.json`. Running it again replaces the bundle only when the bytes differ. After you add the line and start opencode, a `view` answer means the client loaded the plugin (`src/cli.ts`, `test/clients.test.ts`). `openboard doctor` reports `tui plugin`. To update the bundle, run the same command and start opencode again.

The client `/board` opens the view menu (Needs me, Board, Agents, Failures, Roadmap, Release, Activity) and does not call a model. `/needs-you` opens Needs me. That is not the owner agent's `/board`, which does call a model. Screens, refresh and the 8-line checklist are in `docs/TUI_NOTES.md` and `docs/OPERATING.md`. Screen paint and key handling are not verified.

## Choose models

The models in `.opencode/agents` are examples. The defaults are `openai/gpt-6.2-sol` for validators, `xai/grok-4.7` for the builder, and `xai/grok-4.5` for managers. The owner agent has no model (`templates/opencode/agents/owner.md`). `families:` in `.board/config.yaml` maps a substring of `provider/model` to a family name. The independence rule compares those families (`src/config.ts` `familyOf`). A model no pattern matches gets `unknown:<provider>`. Two unrecognised models from the same provider are therefore the same family, and verification is refused.

```yaml
families:
  - { contains: "qwen2.5-coder", family: local-coder }
  - { contains: "llama3.1", family: local-chat }
```

`ollama/qwen2.5-coder` and `ollama/llama3.1` are different families. `ollama/phi3` and `ollama/mistral-nemo` are both `unknown:ollama` (`test/tools.test.ts`).

Then set the model of each agent in `.opencode/agents` (builder and reviewer from different families) and start opencode in the project.

## One command

After `openboard init`, `openboard up` starts `opencode serve` in this directory and the web page together. Ctrl+C stops both when this command started opencode. `openboard stop` stops it from another terminal, or an opencode left behind by a killed `up`. If another opencode already holds the board, `up` stops and names that process and the fix (`openboard stop --force`, or `opencode service stop` when the installed opencode has that command). Saving an agent file whose `model:` line changed makes `up` run `opencode reload`. Startup shows the project, domains, configured models, and runner settings. The command then streams the journal and the activity log; levels and the optional `observability` block are in [Operating OpenBoard](docs/OPERATING.md#monitoring).

## Your first board in 10 minutes

1. Install with the curl one-liner above. It does not install opencode: install a verified opencode yourself (Prerequisites: 2.5.1, 2.5.0 or 2.4.6). **From a checkout** above is the alternative (`git clone`, `npm ci`, `npm run build`, `npm install -g --prefix "$HOME/.local" .`, one opencode under `spikes/oc`). Then `openboard init` in an empty project directory (`src/install.ts` creates it).
2. `openboard doctor`. A `FAIL` line must be fixed before agents work. `warn` is worth reading. Start opencode in that directory (`openboard up`, or `opencode --standalone`). The server plugin keeps one session titled `OpenBoard: …` (record count, how many need a person, whether the runner is on). A read-only server uses `OpenBoard (read-only): journal held by pid …`. The title is written again at plugin start, on each runner cause, and when the runner resumes. It is not refreshed on a timer. A record waiting for a person uses the existing push (`src/push.ts`), not this session. That title does not call a model. The session list in the TUI and the desktop is where it shows; those apps were not opened here. `openboard status` prints the same facts and does not call a model. In the owner agent, `/board` and `/runner` (`templates/opencode/commands/board.md`, `templates/opencode/commands/runner.md`) summarize the same status. They do call a model.
3. In `.opencode/agents`, set `builder` and `reviewer` to models from different families. `owner` is the person.
4. Start the TUI with `opencode --standalone` in that directory. The spikes start `opencode serve` (`spikes/lib/h.mjs`). A plain `opencode` also starts a background service (`docs/OPERATING.md`, `docs/DESIGN.md`).
5. In the owner agent, `/file spec_row Retry bound` (`templates/opencode/commands/file.md`, `test/readme-flow.test.ts`). The owner may file any kind (`src/store.ts`). `/needs-you` is empty: the row is queued for the planner (`test/readme-flow.test.ts`).
6. In the planner agent, claim and submit `draft_spec`. Tests stay in that spec; the planner does not file a second spec for them. `/needs-you` is still empty. In the reviewer agent (a different family), claim and `board_verify` accept. S-1 is `awaiting_approval` and `/needs-you` lists it (`test/readme-flow.test.ts`).
7. In the owner agent, `/approve S-1 approve` (`templates/opencode/commands/approve.md`). A person can also answer the OpenBoard approval form (`docs/OPERATING.md`). The same decision from the shell is `openboard approve S-1 --yes` (`src/cli.ts`, `.board/inbox/`). approve continues the record. reject holds it. `/requeue <id> [note]` and `openboard requeue <id>` send a parked record back with a note.
8. The planner claims `split_tasks`, files one task per unit of work that cites `S-1`, and submits. Nobody files `T-1` by hand. The spec stays `approved`. The builder claims and submits with `{check, exit_code: 0}` evidence. `/needs-you` stays empty. The reviewer (other family) verifies. The task is `done` (`test/readme-flow.test.ts`).
9. `openboard list` and `openboard show T-1` read the board without writing the journal (`src/cli.ts`). `/file`, `/approve`, `/requeue`, `/needs-you`, `/board` and `/runner` run in the owner agent. `/board` and `/runner` only read (`board_status`, `board_list`, `board_get`) and still call a model, because they are agent commands. `opencode run "/file …"` sends that text to the `build` agent. Outside the TUI, `openboard list`, `openboard show <id>`, `openboard status` and `openboard tail` are the read commands, and they do not call a model.
10. The journal (`.board/log/`) stays out of git by default. Run `openboard backup <dir>` to keep a verified copy, or set `journal: { commit: true }` in `.board/config.yaml` to commit it. See `docs/OPERATING.md`.

`/needs-you` is empty until a record is waiting for a person. After the reviewer accepts a spec row, it lists that row. It does not list work that still belongs to the planner, the builder or the reviewer (`test/readme-flow.test.ts`).

| Record state | Who acts |
| --- | --- |
| `queued` on `planner.draft_spec` or `planner.split_tasks` | planner agent (`templates/domains/engineering/workflows/spec-change.yaml`) |
| `queued` on `reviewer.critique` or a verification step | reviewer agent (`test/readme-flow.test.ts`) |
| `awaiting_approval` with a gate | owner, `/approve` or the approval form (`docs/OPERATING.md`) |
| `held`, or `awaiting_approval` without a gate | owner, `/requeue <id> [note]` or `openboard requeue <id>` (`docs/OPERATING.md`) |
| `queued` on the builder step | builder agent (`templates/domains/engineering/workflows/coding-task.yaml`) |
| `done` | nobody (`test/readme-flow.test.ts`) |

Slash commands are TUI-only. The Seatbelt or bubblewrap profile is what the permission prompt shows; the command you typed is at the end of that line (`src/plugin.ts`). Same-family review is refused at `board_verify` (`same_family`), not at claim. The lease lasts `lease_minutes` until then (`templates/board/config.yaml`, `src/store.ts`). `openboard doctor` warns when the two families match, when a family is `unknown:<provider>`, or when an agent has no model (`src/cli.ts`). It also warns once per provider that has no stored credential, and names `openboard login <provider>`, while the model check is on.

Command names are the ones in `src/cli.ts` and `templates/opencode/commands`.

## What you do by hand

These commands write one file in `.board/inbox/` and do not call a model. The process that holds the journal applies it. `openboard inbox` only reads.

| Gesture | Command | No server |
| --- | --- | --- |
| File a record | `openboard file --kind spec_row --title "…"` with optional `--workflow name`, repeatable `--field key=value` and `--ref ID`. `--every`, `--until`, `--max-runs`, `--budget` and `--run-workflow` mark it ongoing | exit 2, the file stays queued |
| Pause, resume, run or edit a series | `openboard repeat pause <id>`, `resume`, `run`, or `set` with the same schedule flags | exit 2, the series is unchanged |
| Approve what you were shown | `openboard approve S-1 --yes` | exit 2, the record is not decided |
| Reject | `openboard reject S-1 --note "…"` | exit 2, the record is not decided |
| Send back | `openboard requeue T-1` | exit 2, the record stays parked |
| Start a role now | `openboard start builder` | exit 2, nothing starts |
| Stop or resume the runner | `openboard runner stop`, `openboard runner resume builder` | exit 2, the signal stays queued |
| Read or change product context | `openboard context` lists the version, the fields and pending suggestions. `openboard context set`, `generate`, `save`, `discard`, `approve` and `dismiss` queue an inbox item. `openboard context draft` prints a draft | `context` and `context draft` only read. The others exit 2 and stay queued |

Exit 2 prints:

```
queued in .board/inbox/ but not applied yet: no opencode server is running here, and OpenBoard runs inside opencode as a plugin, not as a standalone daemon.
Start opencode here (opencode --standalone or opencode serve) to apply it.
```

A reader (`reader.json`) is waited on like a writer. `--wait 0` does not wait. With a terminal, `approve` asks `[y/N]` unless you pass `--yes`.

## Runner

The runner is on by default. Set `runner.enabled: false` in `.board/config.yaml`, set `OPENBOARD_RUNNER=0`, or create `.board/runner.stop` to stop it. `OPENBOARD_RUNNER=1` is ignored. The desktop app does not set `OPENBOARD_RUNNER`.

Defaults: one session at a time, one per role, 20 starts per UTC day, 30 tool calls per session, 120 seconds idle. A session that claims nothing is not a failure. A session that claimed and then stopped without submitting, verifying or asking for approval is one.

In the Projects workflow `roadmap-planning`, the roadmapper drafts, the challenger reviews, and the owner approves. Custom workflows with `file:` flow entries are refused with `workflow_unsupported`.

What runs by itself: claiming the next record, retrying after a failure (30 seconds, then 2 minutes, then a suspension), and lifting a suspension when its time is up or when `.board/config.yaml` or the role's model changes. After a person approves a spec, the runner starts the planner on `split_tasks`, then the builder and the reviewer on the tasks that planner filed. A failed start counts toward `max_sessions_per_day`, so the daily cap also stops automatic retries.

What does not run by itself: `human.approve` and `/approve`, unless `.board/config.yaml` sets `approvals.delegate` for that kind. With no `approvals` block, every gate still needs the owner. A keep rule (for example a decision whose `impact` is `architecture`) stays with the owner. A read-only server retries and takes the lock after the holder exits.

Use `openboard stats [--json] [--since <iso>] [--until <iso>]` to report per-role rejections, median lease cycle time, and token use by role, model and provider for an inclusive date range. The Stats screen shows the same window as a 7 d or 30 d control, four headlines, and charts once three cards are finished. [Stats reference](docs/STATS.md)

## Follow the flow

`openboard status` prints the same view as `board_status` (server, runner, one line per role, the last errors). A recent error is listed only when it is newer than the current board server start and newer than that role's last successful session. With no server running, the previous window stays. It does not take the lock and it does not call a model. `openboard tail` follows the journal (`openboard tail -n 20`, `openboard tail --once` to print and exit). `BOARD.md` has the section "Runner: what runs, what failed and why". Colors in `tail` are used only when stdout is a terminal. Provider error text is data, cut to 300 characters, never a secret and never an instruction. The server also sets one session title from that status (`src/notify.ts`): `OpenBoard: 12 records, 2 need you, runner on`, `OpenBoard: runner off`, or `OpenBoard: planner stopped: quota exceeded (429)`. It rewrites the title only when the text changes, and at most once every 10 minutes for the same role's cause. A message in the session is not used: `session.synthetic` and `session.prompt` both reached the mock model (`spikes/tests/t20_visible.mjs`). The server plugin has no toast.

`openboard board` prints the shared views (what is waiting, the task columns, the agents) without writing the journal. `openboard board needs` is one view. `openboard board --json` is the same structure the RPC `view` method returns.

## Domains

A domain bundles roles (agents), skills, workflows, optional screens, and the record kinds it owns. `openboard init` installs `engineering`. general is always installed, and `openboard domain remove general` is refused. Add `projects` (roadmaps, epics, releases), `product` (ideas, feedback, briefs), or `ops` (deployments, incidents, audits, reports) as needed. These are full domains; `growth` and `security` are skeletons.

| Command | Effect |
| --- | --- |
| `openboard domain list` | List domains and installation status. `general` is `always`. |
| `openboard domain show <name>` | Show a domain and its files. |
| `openboard domain install <name> [--force]` | Install a domain. Safe to rerun. |
| `openboard domain remove <name>` | Remove an installed domain. `general` is always installed and cannot be removed. |

| Command | Effect |
| --- | --- |
| `openboard link <id> <relation> <target> [--replace] [--close]` | Queue a typed relation. `--replace` changes the parent. `--close` cancels a duplicate. |
| `openboard unlink <id> <relation> <target>` | Queue removal of that relation. |
| `openboard file --parent <id>` | File the record as `part_of` that parent. |
| `openboard repeat pause\|resume\|run <id>` | Pause, resume, or file one run of an ongoing record. |
| `openboard repeat set <id> --every <n>h\|<n>d` | Replace the schedule. Optional `--until`, `--max-runs`, `--budget <usd>/<day\|week\|month>`, `--run-workflow`. |
| `openboard list --parent <id>` | List children of that record. |
| `openboard list --blocked` | List records with an unsettled dependency. |
| `openboard tree <id>` | Print the subtree. Read-only. |

Install writes the files the domain ships: `.opencode/agents/*.md`, `.opencode/skills/*`, `.board/workflows/*.yaml`, and `.board/domains/<name>.yaml` (`screens`, `roles`, `owns`). It tracks the installation in `.board/domains/installed.json`. One installed domain may own a given kind. Installing a second owner is refused.

On an existing or upgraded project, `openboard doctor` lists missing full domains and the command to install each one. A missing `general` domain is a problem; `openboard doctor --fix` installs it, and `openboard up` installs it once and says so. Run `openboard domain install <name>` for any other domain you want, set each new agent's `model` line in `.opencode/agents`, then commit `.board` and `.opencode`. A running `openboard up` picks up the new roles, workflows, and screens without a restart.

Rerunning install leaves unchanged files alone. If you edited a file OpenBoard tracks, install reports it as left alone, even with `--force`. `--force` can replace only unmodified OpenBoard originals with a newer template, or files OpenBoard did not install.

`remove` keeps files another domain still lists and refuses while an unfinished record uses one of the domain's workflows. The domain commands do not write the journal.

Existing `code` and `pm` installations and commands still work. `openboard doctor --fix` can migrate installed descriptors. On a v0.3.4 board with roadmapper / releaser / challenger in `config.yaml`, it moves matching roles into `projects` and reports customised roles instead of overwriting them.

`general` provides the read-only primary agent, which answers board questions and proposes actions for the owner to confirm. See [Operating OpenBoard](docs/OPERATING.md#pulse-and-primary-chat) for `/api/pulse` and `/api/chat`.

The web header shows a compact logo, the selected domain, the project name and the domain screens, plus Needs me. With multiple domains, select the domain name to switch. The home domain (the one whose first screen is Home, today General) is not in that menu or in the phone More menu. Home opens from the logo and from the bottom-bar Home link. Activity, Stats and Agents are icon buttons on the right of the top bar, beside New and the live status. Below 480 px those three icons move to a bottom bar. A link without a screen opens the first other domain's first screen. Home is used only when no other domain is installed. General's other screens, such as Context, stay on their own links.

Needs me shows structured reasons and highlights a recommended option when an agent supplies one. Cards with a shared cause appear together, and the web confirmation names every affected card. In a terminal, use `openboard list --needs-you` or `openboard show <id>` to read the options and `openboard choose <id> <option-id> [--note "…"]` to queue a choice for one card.

## Readable projections

The server writes `.board/BOARD.md`, one Markdown file per record in `.board/records/`, and a snapshot in `.board/state/`. These are derived. The journal is the source of truth. Shown leases are the expiry on the claim event, because renewals are not journaled.

`openboard rebuild` regenerates them. `openboard export <dir>` copies the Markdown. `openboard verify` checks the hash chain and the files on disk. None of these write `.board/log/`.

## What the sandbox imposes

Agent shells run in bubblewrap on Linux or Seatbelt on macOS. `.board/`, `.opencode/`, `opencode.json` and `opencode.jsonc` are read-only. Credential paths are not readable: opencode's config, data and state directories, `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.config/gh`, `~/.config/gcloud`, `~/.kube`, `~/.docker/config.json`, `~/.netrc`, `~/.npmrc`, `~/.pypirc`, and on macOS `~/Library/Keychains` (`src/sandbox.ts`, `test/sandbox.test.ts`). Add a path with `sandbox.deny_read`, or put it back with `sandbox.allow_read` when a command such as `npm install` needs a token in `~/.npmrc`. The rest of the home directory stays readable. The network is open unless `sandbox.network` is `deny`. `deny` also blocks loopback, so a server on the host is unreachable from the shell. If that deny cannot be applied, the sandbox is unavailable. The wrapped command keeps an allowlist of environment variables (`PATH`, `HOME`, and the rest named in `src/sandbox.ts`). `sandbox.env_allow` adds names or prefixes (`MY_TOOL_*`). `*` keeps the other variables. `OPENCODE` and every `OPENCODE_*` variable are still removed. On Linux the wrapper also uses a separate PID namespace. Runner sessions may run shell, including a compound command, only inside that sandbox. A `deny` rule still wins. Other asks are refused. `edit` and `write` stay inside the project. An "always" reply on an interactive shell prompt is matched against the wrapper, so it can allow every shell (`docs/THREAT_MODEL.md`). `openboard doctor` warns about that.

File tools are refused on those paths by a hook. Plugins and MCP servers run in the server, outside the sandbox. The server password is the owner boundary: RPC has no caller identity and no approve or decide method.

Without a usable sandbox, claims and agent shells are refused. `OPENBOARD_UNSAFE_NO_SANDBOX=1` opts out and is logged. The runner will not start in that mode. See the tiers in `docs/DESIGN.md` and the threats in `docs/THREAT_MODEL.md`.

## What it enforces

- A task is claimable only when the spec rows it cites are approved and each `depends_on` target is `approved` or `done`.
- A submit needs `{check, exit_code: 0}` evidence for the role's check.
- The verifier's model family must differ from the author's, and a session cannot verify its own work.
- Three rejected rounds hand the record to a person. Only the owner agent calls `board_decide`. Decisions do not go over RPC.

## Further reading

- `docs/OPERATING.md` — start, approve, backup, evidence, a bad journal, and the Permissions section when a shell prompt or `permission_denied` blocks a role.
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

`npm test` is Node only. `npm run conformance` replays the shared scenarios. The live gate is `spikes/run_all.sh` after `spikes/setup.sh`, on 2.5.1, 2.5.0, or 2.4.6. Do not commit a Linux evidence directory as is (`docs/OPERATING.md`).

## Known limits

`/approve` from the owner agent goes through a model. The deterministic paths are the approval form and `openboard approve --yes` (`docs/THREAT_MODEL.md`).

MIT licensed. See `LICENSE`.
