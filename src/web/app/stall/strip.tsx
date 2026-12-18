import { go, needs, offline, openId, postAction, shellStatus, statusKind } from "../data.ts"
import { stallActive, stallStrip } from "./copy.ts"
import { asBlockers } from "./types.ts"

function act(id: string, card: string, role: string) {
  if (id === "inspect_card") { openId.value = card; return }
  if (id === "raise_limit") { go("#/settings"); return }
  if (id === "resume_role") { void postAction({ action: "runner_resume", role }); return }
  if (id === "resume_runner") { void postAction({ action: "runner_resume", role: "runner" }); return }
  if (id === "resume_usage") { void postAction({ action: "runner_resume", role: "usage" }); return }
  go("#/agents")
}

export function StallStrip() {
  if (offline.value || statusKind.value === "stopped") return null
  const blockers = asBlockers(needs.value.blockers)
  if (!stallActive(blockers, shellStatus.value.running)) return null
  const model = stallStrip(blockers)
  if (!model) return null
  const trigger = blockers.find((row) => row.reason === model.reason)?.triggerCard
  const role = blockers.find((row) => row.reason === "suspended" && row.roles !== "all" && row.roles.length === 1)?.roles
  const roleName = Array.isArray(role) ? role[0] ?? "" : ""
  const press = (id: string) => act(id, trigger?.id ?? "", roleName)
  return (
    <section class="banner banner-warn stall" data-stall={model.reason} id="stall" tabIndex={-1} aria-label="Board stalled">
      <span class="stall-icon" aria-hidden="true">!</span>
      <div class="stall-copy">
        <p><strong>{model.lead}</strong> {model.cause}</p>
        {model.note ? <p class="stall-also">{model.note}</p> : null}
        {model.also ? <p class="stall-also">Also: {model.also}</p> : null}
      </div>
      <div class="stall-acts">
        {model.primary ? <button type="button" class="btn btn-accent" aria-label={model.primary.aria ?? model.primary.label} onClick={() => press(model.primary!.id)}>{model.primary.label}</button> : null}
        {model.secondary ? <button type="button" class="btn btn-ghost" aria-label={model.secondary.aria ?? model.secondary.label} onClick={() => press(model.secondary!.id)}>{model.secondary.label}</button> : null}
        <a class="stall-link" href="#/agents" onClick={(event) => { event.preventDefault(); go("#/agents") }}>Agents ›</a>
      </div>
    </section>
  )
}
