# TUI surfaces

Measured by `spikes/tests/t27_tui_surfaces.mjs` on 2026-12-10. The trial plugin is plain JavaScript. It uses only members of the public TUI context (`app`, `ui`, `keymap`, `storage`, `renderer.width`, `theme`, `themeMode`). It does not patch opencode and does not import opencode internals.

Safety, checked by the spike: temporary HOME under the system temp directory, project directory outside this repository, ephemeral port (not 49374), no `models` subcommand, no `auth list`. `opencode --version` was run only after a check that the process exits. On this machine it exited 0 in under 100ms and printed `opencode v2.5.0` or `opencode v2.5.1`. It did not stay running. Port 49374 was already listening before the spike and was not used.

Binaries: `spikes/oc/2.5.0` is the npm install (plugin types at `spikes/oc/2.5.0/node_modules/@opencode/plugin/dist/tui/context.d.ts`). `spikes/oc/2.5.1/node_modules/.bin/opencode` is a symlink to the operator binary, which reports `opencode v2.5.1`. The `@opencode/plugin` type package is not installed beside that binary, so 2.5.1 type-level members are not measured. Runtime on 2.5.1 was measured. The live context reported `app.version` `2.5.1`.

Proof: `spikes/evidence/t27_tui_surfaces-2.5.1.json`, `spikes/evidence/t27_tui_surfaces-2.5.0.json` and `spikes/evidence/t27_tui_surfaces-2.4.6.json`.

## Verdicts

| Version | Capability | Verdict |
| --- | --- | --- |
| 2.5.1 | full-frame route/screen | not measured |
| 2.5.0 | full-frame route/screen | not measured |
| 2.5.1 | side panel/slot | present |
| 2.5.0 | side panel/slot | present |
| 2.5.1 | dialogs (select, confirm, free text, full-screen) | present |
| 2.5.0 | dialogs (select, confirm, free text, full-screen) | present |
| 2.5.1 | dialog select | present |
| 2.5.0 | dialog select | present |
| 2.5.1 | dialog confirm | present |
| 2.5.0 | dialog confirm | present |
| 2.5.1 | dialog free text | present |
| 2.5.0 | dialog free text | present |
| 2.5.1 | dialog full-screen | absent |
| 2.5.0 | dialog full-screen | absent |
| 2.5.1 | commands/keybinds | present |
| 2.5.0 | commands/keybinds | present |
| 2.5.1 | live component update | present |
| 2.5.0 | live component update | present |
| 2.5.1 | long-text scroll | absent |
| 2.5.0 | long-text scroll | absent |
| 2.5.1 | terminal width | present |
| 2.5.0 | terminal width | present |
| 2.5.1 | theme | present |
| 2.5.0 | theme | present |
| 2.4.6 | full-frame route/screen | not measured |
| 2.4.6 | side panel/slot | present |
| 2.4.6 | dialogs (select, confirm, free text, full-screen) | present |
| 2.4.6 | dialog select | present |
| 2.4.6 | dialog confirm | present |
| 2.4.6 | dialog free text | present |
| 2.4.6 | dialog full-screen | absent |
| 2.4.6 | commands/keybinds | present |
| 2.4.6 | live component update | present |
| 2.4.6 | long-text scroll | absent |
| 2.4.6 | terminal width | present |
| 2.4.6 | theme | present |

## What was measured

Full-frame route/screen is not measured on both versions. `ui.router.register`, `navigate` and `current` are functions. `register` returned a disposer. `navigate({ type: "plugin", name })` and the same call with an id left `current()` at `{ type: "home" }`. The render function returned the string `OB15ROUTE`, which never appeared in the pty. The documented render return is JSX. This probe did not execute a JSX element, so a full-frame page is not claimed.

Side panel/slot is present. `ui.slot({ append: "home.footer.status" })` returned a disposer, and that render ran. `ui.panel.open` is a function. Called with no session open, it returned `false` and `panel.current()` stayed empty. A session side panel was not shown. Slot paths declared on 2.5.0 (`session.panel`, `sidebar.content`, `sidebar.footer`, `home.footer`, `home.footer.status`) were not all mounted.

Dialogs: select, confirm and free text (`prompt`) exist on both versions. Each call settled after `dialog.clear()`, value `null`. Full-screen does not exist. The live `dialog` object has `show`, `set`, `clear`, `alert`, `confirm`, `prompt`, `select` and no `fullscreen`. On 2.5.0, `DialogSize` is `"medium" | "large" | "xlarge"`. `set({ size: "fullscreen" })` did not throw. There is still no fullscreen member and no way to read a fullscreen presentation back. 2.5.1's type file is absent, so that union is not measured there. The runtime object matches 2.5.0.

Commands and keybinds is present. `keymap.layer` registered a palette and slash command (`ob15-probe`) with `bind: "ctrl+g"`. `shortcuts` returned `["ctrl+g"]`. `dispatch` ran the command.

Live component update is present. A `home.footer.status` render that read `storage.memory` ran again after the store mutation (count 4, then 5) on both versions. A mounted slot does not need a poll.

Long-text scroll is absent. `ui.scroll` and `dialog.scroll` are absent (2.5.0's TUI `context.d.ts` has no `scroll` either). `dialog.alert` with 40 marked lines painted `OB15LINE00` through `OB15LINE13` only. Page-down, down arrow, space and ctrl+n did not reveal `OB15LINE14` or `OB15SCROLLEND`. A plugin must truncate long text itself. About 14 lines fit in an alert on an 80x24 terminal.

Terminal width is present. `context.renderer.width` was `80` and `height` was `24`, matching the pty size set with `TIOCSWINSZ`. Only the public `width` and `height` fields were read.

Theme is present. `themeMode` was `dark`. `theme` is an object whose keys include `background`, `border`, `text`, `syntax`, `markdown`, `scrollbar`.

## What later TUI work should use

Do not open views as a full-frame route. This spike did not show one. Do not open a session side panel. `panel.open` returned false with no session, and no session was created (that would risk a model call).

Use dialogs and slash commands, which both versions ran. `/board` and `/needs-you` can stay `keymap` slash commands. A visible counter can go in `home.footer.status`, which updated live. Do not put a long record in `dialog.alert` and expect scroll. Truncate, or page with `dialog.select`. There is no full-screen dialog. Read width from `context.renderer.width` and colours from `context.theme`.

## What the TUI plugin does

`clients/tui/index.ts` follows those measurements. It does not open a full-frame route. `/board` and `/needs-you` are slash commands. Views are dialogs. Needs me is first. `/needs-you` opens Needs me. `/board` opens the menu: Needs me, Board, Agents, Failures, Roadmap, Release, Activity. A record opens from a card. Column labels match `openboard board`.

Data comes from the read-only RPC `view` and `status` only. The plugin does not read `.board/` and does not call a write method. `src/rpc.ts` has no write method.

An open view refreshes from `changed` after 200 ms. If `home.footer.status` can be claimed, it shows `OpenBoard: n need you · m running · runner on|off` and nothing polls in the background. If the slot cannot be claimed, there is no counter, and an open view polls every 2 seconds. Nothing polls while no view is open.

When a record is `awaiting_approval` and its form exists, the dialog offers Approve and Reject (a form reply). Otherwise it shows `/approve <id> approve|reject`, and `openboard approve <id>` / `openboard reject <id> --note "…"`. A toast still fires for `awaiting_approval` and `held`, and for a new role suspension with the cause and the Fix line from `status`.

## not verified

`spikes/tests/t18_clients_push.mjs` on 2.5.1 loaded the plugin and saw a `view` read (`spikes/evidence/t18_clients_push-2.5.1.json`). It did not look at the screen and it did not press keys. Screen paint and key handling are not verified. No screenshot is attached: there is no driven terminal. Follow these 8 lines in the TUI. The same list is in `spikes/README.md`.

1. Open Needs me with /needs-you. The waiting record, its summary and the reply line are on screen.
2. Press r. Needs me refreshes. The paint of that refresh is not verified.
3. Open Board from /board. Column names match openboard board.
4. Open Agents. State, why it is waiting or suspended, and the last exit are on screen.
5. Open Failures. `causeKind` and `message` are on screen. The `Fix:` line is on Agents and on the suspension toast, not on Failures.
6. Open Roadmap, then Release.
7. Open Activity, then one record.
8. On an awaiting_approval record, Approve or Reject the form, or follow the printed /approve line. The key that chose it is not verified.
