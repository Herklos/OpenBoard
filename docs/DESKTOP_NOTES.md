# Desktop surfaces (OB16)

Measured by `spikes/tests/t28_desktop_surfaces.mjs` against the installed `@opencode/plugin` 2.5.0 (`node_modules/@opencode/plugin`). The spike reads `dist/gui/*.d.ts` and loads `dist/gui/registries.js`. It does not start opencode and it does not open OpenCode Desktop.

The package entry `@opencode/plugin/gui` did not evaluate in Node: `solid-js` does not export `./store` to Node (`reactive.js` imports it). `registries.js` did load. Its keys: CodeBlock, CodeBlockAction, Command, ComposerPill, LinkHandler, MenuItem, Panel, Server, SettingsPage, Slot, Style, Theme, TitlebarItem.

| Capability | Declared by the types | Loaded from registries.js | Seen working in OpenCode Desktop |
| --- | --- | --- | --- |
| Commands (`Command`) | yes | yes | not seen |
| Title bar (`TitlebarItem`) | yes | yes | not seen |
| Panels (`Panel`, region `side`) | yes | yes | not seen |
| Narrow-screen view (`MobileView` on `Panel`) | yes | no (type only) | not seen |
| Routes (`Router.path()` on the host) | yes | no (host API, not a registry) | not seen |
| Dialogs (`Dialogs.open`) | yes | no (host API) | not seen |
| Settings pages (`SettingsPage`) | yes | yes | not seen (OpenBoard does not register one) |

`Panel` is declared, so `clients/gui/index.ts` registers one. Each tab is a name from `VIEW_MENU` in `clients/shared/render.ts`. The text is `renderViews` of that one view. The `/needs-you` command and the title-bar count stay.

Label: compiled and typed; never executed in OpenCode Desktop.

## Surface → verified by → not verified

| Surface | Checked by | Not verified |
| --- | --- | --- |
| TUI | Plugin load and `view` read: `test/tui-plugin.test.ts`, `test/clients.test.ts`, `spikes/tests/t18_clients_push.mjs` on 2.5.1. Declared TUI surfaces: `spikes/tests/t27_tui_surfaces.mjs` (`docs/TUI_NOTES.md`). | Screen paint and key handling were not seen (OB15). |
| Desktop (`clients/gui`) | Types and `registries.js` without the app: `spikes/tests/t28_desktop_surfaces.mjs`. Shared `VIEW_MENU` / `COLUMN_LABELS` and the `doctor` desktop line: `test/clients.test.ts`. | Never executed in OpenCode Desktop. |
| Mobile (web view) | Headless Chrome: `test/web_browser.test.ts` (Needs me, `#token` leaves the address bar). `node scripts/web-shots.mjs` loads once with the token (Needs me is up and the token leaves the address bar), then captures the screens at 390, 768 and 1280. | A phone was not verified. A tunnel was not started. |

`openboard doctor` prints `desktop plugin`. The line is `not installed`, or `installed, bundle` plus the first 12 hex characters of the SHA-256 of `<client config>/openboard/gui.js`. It does not say the app works. `openboard init --clients` still copies only `tui.js`.

Checklist for a person, in OpenCode Desktop:

1. Start OpenCode Desktop on a project whose server plugin is running.
2. The title bar shows `OpenBoard: N need you` when records are waiting, and nothing while the count is still loading.
3. Run OpenBoard: Needs you. A toast shows the count and up to three record ids, or `OpenBoard board unavailable`.
4. The side strip lists Needs me, Board, Agents, Failures, Roadmap, Release and Activity.
5. Needs me text starts with `needs` and the waiting records, the same lines as `openboard board`.
6. Board text uses the column labels Queued, In progress, In review, Needs you, Done, Held, Failed.
7. Agents, Failures, Roadmap, Release and Activity are the other tabs, from the same render.
8. The panel does not approve or reject. A decision is still the approval form or `openboard approve` / `openboard reject`.
