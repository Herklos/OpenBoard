import { ACTION_TEXT, EMPTY, runnerTitle, writerAliveLabel, writerStoppedLabel } from "../text.ts"
import type { InboxOverlay } from "../render.ts"
import { agentRows, type AgentRole } from "../live.ts"
import { button, h } from "./dom.ts"

export type AgentsView = { roles?: AgentRole[] }
const stateColor: Record<string, string> = { running: "ok", waiting: "warn", suspended: "danger", blocked: "danger" }

export function agentsBody(
  view: AgentsView | undefined, runner: { state: string; why: string } | undefined,
  overlay: InboxOverlay | null, write: boolean, stopped: boolean,
  act: (action: string) => Promise<unknown>,
) {
  const running = runner?.state === "on" && !stopped
  const byRole = new Map((view?.roles ?? []).map((role) => [role.role, role]))
  const roles = agentRows(view?.roles ?? []).map((role) => {
    const kind = byRole.get(role.role)?.state?.kind ?? "off"
    const label = kind === "interactive" ? "Chat" : kind.charAt(0).toUpperCase() + kind.slice(1)
    return h("article", { class: "ui-card" },
      h("div", { class: "section-head" }, h("h3", null, role.role),
        h("span", { class: `ui-pill state-${stateColor[kind] ?? "quiet"}` }, label)),
      role.model ? h("code", null, role.model) : null,
      role.detail ? h("p", null, role.detail) : null,
      role.session ? h("code", { class: "agent-session" }, role.session) : null,
      h("p", { class: "quiet" }, h("span", { class: "num" }, role.sessionsLabel)))
  })
  const action = running ? "runner_stop" : "runner_resume"
  const control = button(running ? ACTION_TEXT.stop : ACTION_TEXT.resume, { "data-act": action, disabled: !write }, async () => {
    control.disabled = true
    try { await act(action) } finally { control.disabled = !write }
  })
  const block = h("section", { class: "ui-card" },
    h("header", { class: "section-head" }, h("h3", null, runnerTitle), control),
    h("p", null, running ? "Running" : runner?.state ?? "Unknown", runner?.why ? ` · ${runner.why}` : ""),
    h("p", { class: "quiet" }, `Board server: ${overlay?.writer ? (overlay.writer.alive ? writerAliveLabel : writerStoppedLabel) : "Unknown"}`),
    h("p", { class: overlay?.drift ? "state-warn" : "quiet" }, overlay?.drift
      ? `Plugin drift: installed ${overlay.drift.installed}, CLI ${overlay.drift.current}` : "Plugin up to date"))
  return [...(roles.length ? roles : [h("p", { class: "quiet" }, EMPTY.agents)]), block]
}
