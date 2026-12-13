# Live-opencode tests

These run the repository's own plugin and agents on a real opencode server, in a temp project prepared by `openboard init` from the freshly built bundle (`npm run build`, run by the harness),
driven by a scripted mock LLM that plays two model families (`fakea` for planner and builder, `fakeb` for reviewer).
No model, key or network service is used. `PLAN.md` and `REPORT.md` are the original spike; the last section of
`REPORT.md` is the re-run against the plugin in this repository.

## Run

```sh
spikes/setup.sh          # once: npm ci, then opencode 2.5.1, 2.5.0 and 2.4.6 into spikes/oc/ (about 1.4 GB each)
spikes/run_all.sh        # every test on every version, then a summary; exit 1 if any test failed
VERSIONS=2.5.0 spikes/run_all.sh
node spikes/tests/t4_bypass.mjs 2.5.0 sandbox     # one test, one version
```

Needs Linux, bubblewrap, Node >= 22.18 and sudo for the network namespace in test 7 (`lib/netns.sh`).
Each test starts its own server on an ephemeral port with a temporary HOME under `$OB_RUN` (default
`/tmp/openboard-spikes`, outside the repository because opencode also loads the `.opencode` of every parent directory).
Nothing touches `~/.config/opencode`, `~/.local`, or any running opencode process. Results go to `evidence/*.json`;
`evidence-s2/` is the original spike's evidence against its own plugin.

| Test | What it shows |
| --- | --- |
| `t0_e2e` | the whole loop through live tools: spec, other-family critique, owner approval, build, other-family verify |
| `t24_spec_to_tasks` | after approval the planner files the task (`split_tasks`, `tasks_cite_spec`); builder and reviewer finish it. No hand-filed task |
| `t1_claim_race` | concurrent claims: one winner, intact hash chain |
| `t23_guards` | no Done without a verifier (2); same-family verifier refused, family read from the message's model (3) |
| `t4_bypass` | 15 attacks on the board, with the sandbox and with `OPENBOARD_UNSAFE_NO_SANDBOX=1` |
| `t4b_global_plugin`, `t4c_proc_password` | a plugin dropped in opencode's config dir; the server password in `/proc` |
| `t5_crash` | kill -9, torn log line, lease held then swept by the timer |
| `t6_phone_form` | approval form arrives, is re-issued after a restart (SIGKILL and SIGTERM), a reply decides |
| `t7_second_machine` | client in another netns: read-only RPC, `changed` events, no approve over RPC, approval by form, TUI view |
| `t8_upgrade` | 2.4.6 to 2.5.0 on the same project |
| `t10_shell_rules` | the agent's shell rules (allow, ask, deny) still hold under the sandbox rewrite |
| `t11_no_bwrap` | no bwrap: claims and shell refused; the unsafe flag runs and is logged |
| `t12_seatbelt` | macOS only (SKIP elsewhere): t4's shell attacks A1-A7, A10, A11, the write tool A12 and creating `opencode.json` under Seatbelt; no `OPENCODE_*` variable but the session id |
| `t13_two_servers` | a second server on the same board is read-only (`board_locked`); after kill -9 of the writer a new server takes the lock over |
| `t14_pm_tools` | OB4: `board_link`, owner-only `board_tag`, tag filter, a guard refusal with its `next`, a roadmap-change flow with a challenger of the other family |
| `t15_domains` | init installs `code` and the plugin logs it; `board_file` carries and checks `domain`; a CLI domain install leaves the journal untouched and is logged at the next start |
| `t16_projections` | OB5: the plugin writes `BOARD.md`, `records/*.md` and the snapshot after each commit; rebuild gives the same bytes; verify reports an edited projection without fixing it; restart from the snapshot |
| `t17_runner` | OB11: the runner starts without an environment variable; `OPENBOARD_RUNNER=0` keeps it off. A builder (family A) then a reviewer (family B) bring a filed task to done by themselves; `max_sessions_per_day` is read hot and blocks the next record |
| `t18_clients_push` | OB7 and OB15: the TUI plugin installed by `openboard init --clients` loads on the requested opencode (2.5.1 when passed) and reads `view`; it follows `changed`; the RPC cannot approve and the form can; a device registered on the host (local HTTPS sink standing in for the phone) receives a decrypted push naming the record and not its content. Screen paint and key handling are not verified. Loopback only, a second opencode with its own HOME (the second network namespace is t7) |
| `t20_visible` | OB12: which surfaces a server plugin can use without a model call, and whether a file under `.opencode/plugins` or a project `plugin` entry loads. It does not open a TUI or a desktop |
| `t27_tui_surfaces` | OB15: which TUI surfaces exist on 2.5.1 and 2.5.0 (route, slot, dialogs, keybinds, live update, scroll, width, theme). Temporary HOME, ephemeral port, no `models` or `auth list` |

## t18 operator checklist

Screen paint and key handling are not verified. `t18_clients_push` loads the plugin and checks that it reads `view`. It does not look at the screen and it does not press keys. No screenshot is attached: there is no driven terminal. Follow these 8 lines in the TUI:

1. Open Needs me with /needs-you. The waiting record, its summary and the reply line are on screen.
2. Press r. Needs me refreshes. The paint of that refresh is not verified.
3. Open Board from /board. Column names match openboard board.
4. Open Agents. State, why it is waiting or suspended, and the last exit are on screen.
5. Open Failures. `causeKind` and `message` are on screen. The `Fix:` line is on Agents and on the suspension toast, not on Failures.
6. Open Roadmap, then Release.
7. Open Activity, then one record.
8. On an awaiting_approval record, Approve or Reject the form, or follow the printed /approve line. The key that chose it is not verified.
