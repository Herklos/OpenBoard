# OpenBoard Desktop client

The `/needs-you` command shows the number of waiting records and up to three record IDs from the current session’s server. The title bar shows the count. A side panel lists the seven shared screens and draws each one with `renderViews` from `clients/shared/render.ts` (the same module as the TUI). The client reads the board through its RPC. It does not decide.

Run `npm run typecheck` from the repository root.

Compiled and typed; never executed in OpenCode Desktop. UNVERIFIED (no desktop): no promise that it works.

Checklist in the app, for a person:

1. Start OpenCode Desktop on a project whose server plugin is running.
2. The title bar shows `OpenBoard: N need you` when records are waiting, and nothing while the count is still loading.
3. Run OpenBoard: Needs you. A toast shows the count and up to three record ids, or `OpenBoard board unavailable`.
4. The side strip lists Needs me, Board, Agents, Failures, Roadmap, Release and Activity.
5. Needs me text starts with `needs` and the waiting records, the same lines as `openboard board`.
6. Board text uses the column labels Queued, In progress, In review, Needs you, Done, Held, Failed.
7. Agents, Failures, Roadmap, Release and Activity are the other tabs, from the same render.
8. The panel does not approve or reject. A decision is still the approval form or `openboard approve` / `openboard reject`.
