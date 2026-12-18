import { useEffect, useState } from "preact/hooks"
import { go, needs, offline, openId, shellStatus, statusKind } from "../data.ts"
import { runStallAction } from "./act.ts"
import { rankBlockers, stallActive, stallStrip } from "./copy.ts"
import { limitRaise } from "./hold.ts"
import { asBlockers, type StallBlocker } from "./types.ts"

function onInspect(id: string) {
  openId.value = id
}

function Cause({ text, card }: { text: string; card?: string }) {
  const bits = text.split(/(\(in [^)]+\))/)
  return (
    <>
      {bits.map((bit, index) => {
        if (bit.startsWith("(in ")) return <span class="stall-in" key={index}>{bit}</span>
        if (!card || !bit.includes(card)) return bit
        const [before, after] = bit.split(card)
        return <span key={index}>{before}<a class="stall-card" href={`#card=${encodeURIComponent(card)}`} onClick={(e) => { e.preventDefault(); onInspect(card) }}>{card}</a>{after}</span>
      })}
    </>
  )
}

function errorLine(blocker: StallBlocker | undefined, reason: string): string {
  const role = blocker?.reason === "suspended" && blocker.roles !== "all" && blocker.roles.length === 1 ? blocker.roles[0] : ""
  if (!reason) return "Couldn't resume: the board server didn't answer."
  return role ? `Couldn't resume ${role}: ${reason}.` : `Couldn't resume: ${reason}.`
}

export function StallStrip() {
  const [tick, setTick] = useState(0)
  const [phase, setPhase] = useState<"idle" | "pending" | "resolved" | "queued" | "error">("idle")
  const [pending, setPending] = useState("")
  const [pendingId, setPendingId] = useState("")
  const [err, setErr] = useState("")
  const running = shellStatus.value.running
  const raised = limitRaise.value
  useEffect(() => {
    const id = window.setInterval(() => setTick((value) => value + 1), 60_000)
    return () => window.clearInterval(id)
  }, [])
  useEffect(() => {
    if (phase !== "resolved") return
    const id = window.setTimeout(() => setPhase("idle"), running > 0 ? 1500 : 4000)
    return () => window.clearTimeout(id)
  }, [phase, running])
  if (offline.value || statusKind.value === "stopped") return null
  const blockers = asBlockers(shellStatus.value.blockers ?? needs.value?.blockers)
  const model = stallStrip(blockers, new Date())
  void tick
  const holdResolved = phase === "resolved" || Boolean(raised)
  if (!holdResolved && running > 0) return null
  if (!holdResolved && (!stallActive(blockers, running) || !model)) return null
  const blocker = rankBlockers(blockers)[0]
  const trigger = blocker?.triggerCard
  const press = (id: string, label: string) => {
    const busy = id === "raise_limit" ? "Opening Settings…" : id.startsWith("resume") ? "Resuming…" : ""
    setPending(busy || label)
    setPendingId(id)
    setPhase(busy ? "pending" : "idle")
    setErr("")
    void runStallAction(id, blocker, trigger?.id ?? "").then((result) => {
      if (id === "inspect_card" || id === "raise_limit" || id === "open_agents") { setPhase("idle"); setPending(""); setPendingId(""); return }
      if (result.queued || result.reason === "queued") { setPhase("queued"); setPending(""); setPendingId(""); return }
      if (!result.ok) { setPhase("error"); setErr(errorLine(blocker, result.reason)); setPending(""); setPendingId(""); return }
      setPhase("resolved")
    })
  }
  const labelOf = (id: string, label: string) => phase === "pending" && id === pendingId && pending ? pending : label
  const n = blocker?.readyBlockedCount ?? 0
  const primary = !raised ? model?.primary : undefined
  const secondary = !raised ? model?.secondary : undefined
  const pausedInfo = !raised && phase !== "resolved" && blocker?.reason === "paused"
  return (
    <section class={pausedInfo ? "banner banner-info stall" : "banner banner-warn stall"} data-stall={raised ? "daily_limit" : model?.reason} data-phase={phase === "resolved" || raised ? "resolved" : undefined} id="stall" tabIndex={-1} aria-label="Board stalled">
      <span class="stall-icon" aria-hidden="true">{pausedInfo ? "‖" : "!"}</span>
      <div class="stall-copy">
        {raised ? <p><strong>Limit raised to {raised.limit}.</strong> Starting {raised.ready} Ready cards…</p> : phase === "queued" ? <p><strong>Saved offline.</strong> Will send when back online.</p> : phase === "resolved" ? <p><strong>Resumed.</strong> Starting {n} Ready cards…</p> : <p><strong>{model?.lead}</strong> <Cause text={model?.cause ?? ""} card={trigger?.id} /></p>}
        {raised || phase === "resolved" || phase === "queued" ? null : model?.note ? <p class="stall-also"><Cause text={model.note} card={trigger?.id} /></p> : null}
        {raised || phase === "resolved" || phase === "queued" ? null : model?.also ? <p class="stall-also">Also: <Cause text={model.also} /></p> : null}
        {raised || phase === "resolved" || phase === "queued" || !model?.more ? null : <p class="stall-also">+{model.more} more in Agents</p>}
        {phase === "error" && !raised ? <p class="stall-err">{err} <button type="button" onClick={() => press(model?.primary?.id ?? "resume_role", "Try again")}>Try again</button></p> : null}
      </div>
      <div class="stall-acts">
        {primary ? <button type="button" class="btn btn-accent" aria-label={phase === "pending" ? pending : primary.aria ?? primary.label} disabled={phase === "pending"} onClick={() => press(primary.id, primary.label)}>{labelOf(primary.id, primary.label)}</button> : null}
        {secondary ? <button type="button" class="btn btn-ghost" aria-label={secondary.aria ?? secondary.label} disabled={phase === "pending"} onClick={() => press(secondary.id, secondary.label)}>{labelOf(secondary.id, secondary.label)}</button> : null}
        <a class="stall-link" href="#/agents" onClick={(event) => { event.preventDefault(); go("#/agents") }}>Agents ›</a>
      </div>
    </section>
  )
}
