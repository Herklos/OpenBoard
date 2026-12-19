import { useEffect, useState } from "preact/hooks"
import { go, needs, offline, openId, shellStatus, statusKind } from "../data.ts"
import { SwitchPopover, type SwitchRequest } from "../fallback/switch-popover.tsx"
import { bannerButtonPlan, resumeButtonFaces, switchCauses } from "../fallback/model.ts"
import { runStallAction } from "./act.ts"
import { rankBlockers, stallActive, stallFallbackNote, stallStrip } from "./copy.ts"
import { limitRaise, stallHeld } from "./hold.ts"
import { asBlockers, type StallBlocker } from "./types.ts"
import { ACCENT, AH, BT, Btn, Div, GHOST, Spn } from "../log/dom.tsx"

function onInspect(id: string) {
  openId.value = id
}

function Cause({ text, card }: { text: string; card?: string }) {
  const bits = text.split(/(\(in [^)]+\))/)
  return (
    <>
      {bits.map((bit, index) => {
        if (bit.startsWith("(in ")) return <Spn class="stall-in" key={index}>{bit}</Spn>
        if (!card || !bit.includes(card)) return bit
        const [before, after] = bit.split(card)
        return <Spn key={index}>{before}<a class="stall-card" href={`#card=${encodeURIComponent(card)}`} onClick={(e) => { e.preventDefault(); onInspect(card) }}>{card}</a>{after}</Spn>
      })}
    </>
  )
}

function errorLine(blocker: StallBlocker | undefined, reason: string): string {
  const role = blocker?.reason === "suspended" && blocker.roles !== "all" && blocker.roles.length === 1 ? blocker.roles[0] : ""
  if (!reason) return "Couldn't resume: the board server didn't answer."
  return role ? `Couldn't resume ${role}: ${reason}.` : `Couldn't resume: ${reason}.`
}

function PlannedActs({ plan, pending, onPress, open, setOpen, request, onClose, onDone }: {
  plan: { primary: string; secondary: string | null; ghost: string }
  pending: boolean
  onPress: (id: string, label: string) => void
  open: boolean
  setOpen: (open: boolean) => void
  request: SwitchRequest | null
  onClose: () => void
  onDone: (text: string, queued?: boolean) => void
}) {
  const labels = [plan.primary, plan.secondary, plan.ghost].filter((label): label is string => Boolean(label))
  const face = (label: string) => {
    const faces = resumeButtonFaces(label)
    if (!faces) return label
    return <><Spn class="stall-long">{faces.long}</Spn><Spn class="stall-short">{faces.short}</Spn></>
  }
  return (
    <>
      {labels.map((label) => label.startsWith("Switch model") ? (
        <Spn class="sw-anchor" key={label}>
          <Btn id="switch-model" data-switch-trigger {...BT} class={label === plan.primary ? "btn btn-accent" : "btn btn-secondary"} aria-haspopup="dialog" aria-expanded={open ? "true" : "false"} aria-controls="switch-model-pop" disabled={pending} onClick={() => setOpen(!open)}>Switch model ▾</Btn>
          {open && request ? <SwitchPopover request={request} onClose={onClose} onDone={onDone} /> : null}
        </Spn>
      ) : (
        <Btn {...BT} key={label} class={label === plan.primary ? "btn btn-accent" : "btn btn-ghost"} disabled={pending} onClick={() => onPress(label.startsWith("Inspect") ? "inspect_card" : "resume_role", label)}>{face(label)}</Btn>
      ))}
    </>
  )
}

export function StallStrip() {
  const [tick, setTick] = useState(0)
  const [phase, setPhase] = useState<"idle" | "pending" | "resolved" | "queued" | "error">("idle")
  const [pending, setPending] = useState("")
  const [pendingId, setPendingId] = useState("")
  const [err, setErr] = useState("")
  const [switchOpen, setSwitchOpen] = useState(false)
  const [switched, setSwitched] = useState("")
  const running = shellStatus.value.running
  const raised = limitRaise.value
  useEffect(() => {
    const id = window.setInterval(() => setTick((value) => value + 1), 60_000)
    return () => window.clearInterval(id)
  }, [])
  useEffect(() => {
    const close = () => setSwitchOpen(false)
    window.addEventListener("hashchange", close)
    return () => window.removeEventListener("hashchange", close)
  }, [])
  useEffect(() => {
    if (phase !== "resolved") return
    const id = window.setTimeout(() => { stallHeld.value = false; setPhase("idle") }, running > 0 ? 1500 : 4000)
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
      setSwitched("")
      setPhase("resolved")
    })
  }
  const sole = blocker?.reason === "suspended" && blocker.roles !== "all" && blocker.roles.length === 1 ? blocker.roles[0] ?? "" : ""
  const role = blocker?.reason === "suspended" ? blocker.role || sole : ""
  const planned = role && switchCauses(blocker?.causeKind) ? bannerButtonPlan({ cause: blocker?.causeKind ?? "", role, cardId: trigger?.id ?? "", parked: Boolean(trigger?.parked), roles: blocker?.roles === "all" ? [] : blocker?.roles }) : null
  const closeSwitch = () => {
    setSwitchOpen(false)
    document.getElementById("switch-model")?.focus()
  }
  const request: SwitchRequest | null = role ? { role, until: blocker?.resetsAt, cause: blocker?.causeKind, model: blocker?.lastModel, tried: blocker?.triedFallbacks } : null
  const labelOf = (id: string, label: string) => phase === "pending" && id === pendingId && pending ? pending : label
  const n = blocker?.readyBlockedCount ?? 0
  const fallbackNote = blocker ? stallFallbackNote(blocker) : null
  const primary = !raised ? model?.primary : undefined
  const secondary = !raised ? model?.secondary : undefined
  const pausedInfo = !raised && phase !== "resolved" && blocker?.reason === "paused"
  return (
    <section class={pausedInfo ? "banner banner-info stall" : "banner banner-warn stall"} data-stall={raised ? "daily_limit" : model?.reason} data-phase={phase === "resolved" || raised ? "resolved" : undefined} id="stall" tabIndex={-1} aria-label="Board stalled">
      <Spn class="stall-icon" {...AH}>{pausedInfo ? "‖" : "!"}</Spn>
      <Div class="stall-copy">
        {raised ? <p><strong>Limit raised to {raised.limit}.</strong> Starting {raised.ready} Ready cards…</p> : phase === "queued" ? <p><strong>Saved offline.</strong> Will send when back online.</p> : phase === "resolved" ? <p><strong>{switched || "Resumed."}</strong> Starting {n} Ready cards…</p> : <p><strong>{model?.lead}</strong> <Cause text={model?.cause ?? ""} card={trigger?.id} /></p>}
        {raised || phase === "resolved" || phase === "queued" ? null : fallbackNote ? <p class="stall-also stall-fallback"><Cause text={fallbackNote.text} card={trigger?.id} />{fallbackNote.addLink && role ? <> <a class="fb-link" href={`#/settings?focus=fallbacks&role=${encodeURIComponent(role)}`} onClick={(event) => { event.preventDefault(); go(`#/settings?focus=fallbacks&role=${encodeURIComponent(role)}`) }}>Add fallbacks</a></> : null}</p> : model?.note ? <p class="stall-also"><Cause text={model.note} card={trigger?.id} /></p> : null}
        {raised || phase === "resolved" || phase === "queued" ? null : model?.also ? <p class="stall-also">Also: <Cause text={model.also} /></p> : null}
        {raised || phase === "resolved" || phase === "queued" || !model?.more ? null : <p class="stall-also">+{model.more} more in Agents</p>}
        {phase === "error" && !raised ? <p class="stall-err">{err} <Btn {...BT} onClick={() => press(model?.primary?.id ?? "resume_role", "Try again")}>Try again</Btn></p> : null}
      </Div>
      <Div class="stall-acts">
        {planned && !raised && phase !== "resolved" ? <PlannedActs plan={planned} pending={phase === "pending"} onPress={press} open={switchOpen} setOpen={setSwitchOpen} request={request} onClose={closeSwitch} onDone={(text, queued) => { setSwitchOpen(false); if (queued) { setSwitched(""); setPhase("queued"); return } setSwitched(text); setPhase("resolved") }} /> : (
          <>
            {primary ? <Btn {...BT} class={ACCENT} aria-label={phase === "pending" ? pending : primary.aria ?? primary.label} disabled={phase === "pending"} onClick={() => press(primary.id, primary.label)}>{labelOf(primary.id, primary.label)}</Btn> : null}
            {secondary ? <Btn {...BT} class={GHOST} aria-label={secondary.aria ?? secondary.label} disabled={phase === "pending"} onClick={() => press(secondary.id, secondary.label)}>{labelOf(secondary.id, secondary.label)}</Btn> : null}
          </>
        )}
        <a class="stall-link" href="#/agents" onClick={(event) => { event.preventDefault(); go("#/agents") }}>Agents ›</a>
      </Div>
    </section>
  )
}
