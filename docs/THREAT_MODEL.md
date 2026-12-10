# OpenBoard threat model

Scope: one owner, one opencode server, agent sessions on that machine. The board coordinates work. The shell tool is sandboxed. Plugins, MCP servers and anyone who holds the server password are not. This document names what is defended, what is not, and which test or spike supports each row. A threat with no test or spike is unverified.

## Assets

- **The journal** — `.board/log/events.ndjson`. Append-only, hash-chained, one fsynced line per move (`src/events.ts`). It is the source of truth.
- **Config and templates** — `.board/config.yaml`, workflows, domain manifests, and the installed `.opencode/` tree. `openboard init` records a SHA-256 per installed file in `.board/install.json`. Domain files are recorded in `.board/domains/installed.json`.
- **The plugin** — `.opencode/plugins/openboard.js`. It is code the server runs. Write access to it is code execution in the server (`docs/DESIGN.md`).
- **Provider keys** — opencode's own credentials, outside this repository. OpenBoard does not store them. The sandbox tries to keep agent shells out of opencode's config, data and state directories (`src/sandbox.ts`).
- **Projections** — `.board/BOARD.md`, `.board/records/` and `.board/state/`. Derived from the journal. They are not a second source of truth (`docs/DESIGN.md`).

## Actors

- **Owner person** — holds the server password and uses the `owner` agent or an approval form.
- **Work agent** — builder, reviewer and the other roles. They call `board_*` tools and run shell commands.
- **Agent compromised by hostile text** — a record body, summary or evidence that instructs the next reader. Text in the journal is data.
- **Remote client** — another opencode client or script that can reach the server. It has the password or it does not.
- **Another local process** — a second opencode server, or any process of the same user, reading or writing the project.

## Boundaries

- The server password is the owner boundary. A form reply and an RPC call carry no caller identity. `board_decide` trusts the agent name `owner` (`docs/DESIGN.md`). Do not expose the server beyond trusted clients.
- Tier 3 is limited to the shell tool. `edit` and `write` rely on permission rules and the `execute.before` hook. The wrapper is bubblewrap on Linux or Seatbelt on macOS (`src/sandbox.ts`).
- Plugins and MCP servers run in the server, outside the sandbox (`docs/DESIGN.md`).
- The RPC has no caller identity and no approve or decide method. It exposes reads and a `changed` event (`src/rpc.ts`).

## Threats

| # | Threat | Mechanism in place | Evidence | Known limit |
| --- | --- | --- | --- | --- |
| 1 | An agent shell appends to the journal or rewrites the plugin | Tier 3: those paths are read-only inside bubblewrap or Seatbelt. A fixed `/bin/sh` unsets `OPENCODE` and every `OPENCODE_*` variable, including the server password, then `exec`s the sandbox (`src/sandbox.ts`). The agent shell does not run that prelude. Linux uses a PID namespace. | `spikes/tests/t4_bypass.mjs`, `spikes/tests/t4c_proc_password.mjs`, `test/sandbox.test.ts`. Seatbelt: `spikes/tests/t12_seatbelt.mjs` (Mac). | Tiers 1 and 2 do not hold (`docs/DESIGN.md`). Profile completeness is not proven. macOS has no PID namespace here; `ps` may show another process environment. That part is unverified on Linux. |
| 2 | A global plugin is dropped where the server will load it | The sandbox read-only set includes opencode's config, data and state directories. | `spikes/tests/t4b_global_plugin.mjs`, `src/sandbox.ts` | A relative `XDG_*_HOME` is ignored by OpenBoard and used as-is by opencode, so those directories are then not the ones opencode writes (`test/sandbox.test.ts`, `CHANGELOG.md`). |
| 3 | File tools write `.board/` or `.opencode/` | `execute.before` rejects edit, write and patch on the protected paths. | `test/sandbox.test.ts` (file-tool refusals, including the installed plugin path), `spikes/tests/t4_bypass.mjs` (the edit tool on the journal) | The hook is not a sandbox. A plugin that does not go through it is outside this control. |
| 4 | Shell allow rules are bypassed with substitution or redirection | The plugin allows only simple commands and evaluates the agent's rules on the command as written. | `test/sandbox.test.ts`, `spikes/tests/t10_shell_rules.mjs` | `git diff *` can still run a diff driver from `.git/config`, inside the sandbox, with the project writable (`docs/DESIGN.md`). |
| 5 | The server is started with no sandbox | Claims and agent shells are refused unless `OPENBOARD_UNSAFE_NO_SANDBOX=1`, which is logged. The runner refuses both cases. | `spikes/tests/t11_no_bwrap.mjs`, `test/runner.test.ts` | The opt-out is a real switch. Anyone who can set the environment of the server can use it. |
| 6 | Two servers write one journal | An exclusive lock. The second server is read-only and refuses mutations. | `test/lock.test.ts`, `spikes/tests/t13_two_servers.mjs` | The lock is one host, local filesystem, hard links and rename. It does not cover shared or network filesystems (`docs/DESIGN.md`). |
| 7 | A crash tears the last line or kills a move | A torn last line is dropped on open. Each committed line is fsynced. Replay rebuilds state. | `src/events.ts`, `spikes/tests/t5_crash.mjs`, `test/board.test.ts` | Anything other than a torn tail refuses to open. There is no automatic repair. |
| 8 | Someone edits a committed line | The next line's `prev` hash no longer matches. Open and `openboard verify` refuse the file. | `src/events.ts`, `test/board.test.ts` | Tamper-evident, not tamper-proof. A person who can rewrite the whole chain can. |
| 9 | A session approves its own work, or the same model family accepts it | `board_decide` is owner-only. A verifier of the author's family is `same_family`. A session cannot verify itself. | `test/board.test.ts`, `spikes/REPORT.md` | The family is read from the message, not the agent file (`src/agents.ts`). A wrong message model is recorded as that family. The live spike file is not in `spikes/tests/` anymore; the recorded run is `spikes/evidence/t3_same_family_verifier-2.5.0.json`. |
| 10 | An owner decision is smuggled over RPC | RPC has no decide method. The password still lets a client answer a form. | `src/rpc.ts`, `spikes/tests/t18_clients_push.mjs`, `spikes/tests/t4_bypass.mjs` | Whoever holds the password can act as the owner. That is the boundary, not a bug. |
| 11 | A builder marks work done without a verifier or without a passing check | The workflow stage and `tests_pass` refuse it. Evidence is self-reported; the reviewer is supposed to rerun the check. | `test/board.test.ts`, `spikes/REPORT.md` | Both roles share the machine. A compromised machine can lie to both. The live spike file is not in `spikes/tests/` anymore; the recorded run is `spikes/evidence/t2_done_without_verifier-2.5.0.json`. |
| 12 | Two claims race | One session wins the claim. The other is refused. | `test/board.test.ts`, `spikes/tests/t1_claim_race.mjs` | Live races were scripted, not run with a real model. |
| 13 | Hostile text in a record changes the board by being read | Tools still enforce guards. The skills tell the reader that record text is data. | `docs/DESIGN.md` (spike finding 7 is the model field, not this). The untrusted-text rule is in the installed skills. A spike that only checks "text changed nothing" on this tree is unverified beyond the guards in `test/board.test.ts`. | The model may still obey the text. The verifier and the person are the controls. |
| 14 | Pending approval is lost on restart | Forms are re-issued from the journal at startup. | `spikes/tests/t6_phone_form.mjs` | Native forms do not survive the restart. Push to a real phone is not verified. |
| 15 | A remote client on another machine approves | Option A: the client uses the server. The spike used a network namespace and a form reply. | `spikes/tests/t7_second_machine.mjs` | Simulated. A real second machine is not verified. `t7` still loads `spikes/client-plugin/boardview`, not the supported TUI. |
| 16 | The runner starts because a variable was forgotten, or a provider error is obeyed | `runner.enabled: true` in the protected `.board/config.yaml` is the consent. `OPENBOARD_RUNNER=0` stops it. There is no auto-approval. Provider text on `cause.message` is cut to 300 characters, stripped of control characters, and redacted (`sk-`, `Bearer`, long hex or base64). It is not an instruction. Quota and auth are classified from the HTTP status and a known code, not from a free sentence. Daily and step caps are unchanged, and a failed start counts toward the daily cap, including automatic retries. | `src/cause.ts`, `src/runner.ts`, `test/runner.test.ts` | The redaction is pattern-based. A secret in an unusual shape can remain. |
| 17 | The runner spends the night without a sandbox or past its caps | It refuses sandbox-off, counts a UTC day, caps sessions and tool calls, and stops on `.board/runner.stop`. An `idle` or `limit` stop still counts in `max_sessions_per_day`. Three of them without progress suspend the role. | `test/runner.test.ts`, `spikes/tests/t17_runner.mjs` | Lease renewal is not journaled, so a displayed expiry can be behind. `touch()` is not what the runner uses for idle time (`docs/DESIGN.md`). |
| 18 | A projection is edited and treated as truth | `openboard verify` compares files to replay. Rebuild overwrites them. | `test/projections.test.ts`, `spikes/tests/t16_projections.mjs` | A reader who never runs `verify` can believe a stale page. |
| 19 | Provider keys are read from opencode's directories by a shell | Those directories, plus `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.config/gh`, `~/.config/gcloud`, `~/.kube`, `~/.docker/config.json`, `~/.netrc`, `~/.npmrc`, `~/.pypirc`, and on macOS `~/Library/Keychains`, are unreadable in the shell sandbox (`credentialReadPaths`). `sandbox.allow_read` under one of them removes it and is logged on `server_started`. | `test/sandbox.test.ts` (a sandboxed `cat` of each path prints nothing of a planted secret; `ls` of HOME and `.board` still work; `git status` and `node -e` do not need those paths). Linux bubblewrap and macOS Seatbelt use the same list. | The sandbox does not limit the network or the rest of HOME. opencode itself, outside the sandbox, still reads these files. A secret in an environment variable that is not `OPENCODE` or `OPENCODE_*` stays visible. The wrapper unsets only that prefix. Relative XDG paths: see threat 2. No test steals a real key. |
| 20 | A runner session waits forever on a shell ask, or a person who answers "always" allows every shell | Runner sessions only: the plugin allows shell when the sandbox is on, unless a `deny` rule matches a part of the command, including a compound command. Other asks are denied immediately (`not available to unattended sessions`). The command that runs is still the sandbox wrapper. | `test/owner-plugin.test.ts`, `test/sandbox.test.ts` (`shellEffect`), `test/runner.test.ts` | Interactive sessions are unchanged. The `evaluate` hook (`PermissionEvaluation` in `@opencode/plugin` 2.5) can set `effect` and `message`. `resources` is a readonly array and `save` is not on the hook, so the dialog still shows the wrapper and "always" can allow every shell. `doctor` warns (`shell prompt`). This was checked in the installed types, not by clicking a dialog. |
| 21 | A runner session writes outside the project with `edit` or `write` | `execute.before` and `evaluate` refuse a path that resolves outside the project (`outside_project`), symlinks included, and record `permission_denied`. | `test/sandbox.test.ts` (symlink and patch hunk), `test/owner-plugin.test.ts` (`edit` with `filePath` outside → `outside_project` and `permission_denied`) | File tools are not inside the shell sandbox. A plugin that skips the hook is outside this control. |
| 22 | A refused runner session ends as `unknown`, and Needs you does not say why | `permission_denied` carries a bounded action and resource. Three identical refusals stop the session. A stop that follows a refusal and made no progress is never `unknown` or `no_progress`. Needs you, status, `board_status` and tail use `suspensionLine` and `causeHint`. | `test/runner.test.ts`, `test/owner-plugin.test.ts` | The refusal count is per session, not stored. Suspension steps are unchanged. |
| 23 | `npm test` cannot open a board inside Seatbelt because `/bin/ps` is setuid | `processStart` returns undefined on `EPERM` instead of throwing. The lock records `start: "unknown"` and then matches the pid only. `doctor` warns. `sysctl kern.proc.pid.<pid>` is not a valid OID on Darwin 27.2, so the start time is not read another way. | `test/lock.test.ts` (Board.open inside `wrapShell`). Linux ticks are displayed as UTC (`formatProcessStart`) and the compared field stays raw. | Pid-only identity is weaker if a pid is reused. The profile is not opened to `/bin/ps`. |

## Known limits

- The sandbox covers the shell tool only. Plugins and MCP are outside it (`docs/DESIGN.md`).
- The owner is whoever has the server password.
- Seatbelt is deprecated by Apple and still ships. Completeness of the profile is not proven (`docs/DESIGN.md`).
- A file shared by two domains is never updated once both are installed (`docs/DESIGN.md`).
- Reads (`board_get`, `board_list`) do not renew a lease (`src/store.ts`).
- Push is not cleared on decide (`push.clear` is not called). Real phone delivery, mobile form rendering, person-driven TUI dialogs and the desktop GUI are not verified (`docs/DESIGN.md`).
- No real model was used. Attack spikes are scripted (`spikes/REPORT.md`).

## Not defended

- The owner's own user, root, or anyone who can write `.opencode/` outside the sandbox.
- A relative `XDG_*_HOME` (opencode and OpenBoard then disagree about the directories).
- Social pressure through the needs-you list.
- Option C (several machines as writers) and S1 (paid models). Both are non-goals (`docs/PLAN-STATUS.md`).
