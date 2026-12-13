import { ACTION_TEXT, EMPTY, runnerTitle, writerAliveLabel, writerStoppedLabel } from "../text.ts"
import type { InboxOverlay } from "../render.ts"
import { button, h } from "./dom.ts"

type Role = {
  role: string
  model?: string
  state?: { kind: string; detail?: string }
  held?: { id: string; lease?: { session?: string } } | null
  startsToday?: number
  dailyLimit?: number
}

export type AgentsView = { roles?: Role[] }
const stateColor: Record<string, string> = { running: "ok", waiting: "warn", suspended: "danger", blocked: "danger" }

export function agentsBody(
  view: AgentsView | undefined, runner: { state: string; why: string } | undefined,
  overlay: InboxOverlay | null, write: boolean, stopped: boolean,
  act: (action: string) => Promise<unknown>,
) {
  const running = runner?.state === "on" && !stopped
  const roles = (view?.roles ?? []).map((role) => {
    const kind = role.state?.kind ?? "off"
    const state = kind === "interactive" ? "Chat" : kind.charAt(0).toUpperCase() + kind.slice(1)
    return h("article", { class: "ui-card" },
      h("div", { class: "section-head" }, h("h3", null, role.role),
        h("span", { class: `ui-pill state-${stateColor[kind] ?? "quiet"}` }, state)),
      h("code", null, role.model),
      h("p", null, role.held?.id ? `Current record: ${role.held.id}` : role.state?.detail),
      h("p", { class: "quiet" }, role.held?.lease?.session ? `Session: ${role.held.lease.session}` : null,
        role.startsToday != null ? h("span", { class: "num" }, `Sessions today: ${role.startsToday}/${role.dailyLimit}`) : null))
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
