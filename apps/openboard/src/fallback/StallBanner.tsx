import { useEffect, useState, type ReactNode } from "react"
import { useInstances } from "../instances/context"
import { subscribeBoardLive } from "../instances/recovery"
import { postStall } from "./api"
import { asBlockers, bannerButtonPlan, rankBlockers, resumeButtonFaces, stallFallbackNote, stallStrip, switchCauses, type StallBlocker } from "./model"
import { SwitchDialog, type SwitchRequest } from "./SwitchDialog"

const goHash = (hash: string) => { location.hash = hash }
const cardHref = (id: string) => `#/?card=${encodeURIComponent(id)}`
function Cause({ text, card }: { text: string; card?: string }) {
  const link = (id: string) => <a className="stall-card" href={cardHref(id)} onClick={(e) => { e.preventDefault(); goHash(cardHref(id)) }}>{id}</a>
  return <>{text.split(/(\(in [^)]+\))/).map((bit, i) => bit.startsWith("(in ") ? <span className="stall-in" key={i}>{bit}</span> : card && bit.includes(card) ? <span key={i}>{bit.split(card)[0]}{link(card)}{bit.split(card)[1]}</span> : <span key={i}>{bit}</span>)}</>
}

function PlannedActs(props: {
  plan: { primary: string; secondary: string | null; ghost: string }; pending: boolean
  onPress: (id: string, label: string) => void; open: boolean; setOpen: (v: boolean) => void
  request: SwitchRequest | null; onClose: () => void; onDone: (t: string, q?: boolean) => void
}) {
  const { plan, pending, onPress, open, setOpen, request, onClose, onDone } = props
  const { client } = useInstances()
  const labels = [plan.primary, plan.secondary, plan.ghost].filter((l): l is string => Boolean(l))
  const face = (label: string): ReactNode => {
    const faces = resumeButtonFaces(label)
    return faces ? <><span className="stall-long">{faces.long}</span><span className="stall-short">{faces.short}</span></> : label
  }
  return <>{labels.map((label) => label.startsWith("Switch model") ? (
    <span className="sw-anchor" key={label}>
      <button id="switch-model" data-switch-trigger="" type="button" className={label === plan.primary ? "btn btn-accent ob-btn ob-btn-accent" : "btn btn-secondary ob-btn ob-btn-secondary"} aria-haspopup="dialog" aria-expanded={open ? "true" : "false"} aria-controls="switch-model-pop" disabled={pending} onClick={() => setOpen(!open)}>Switch model ▾</button>
      {open && request ? <SwitchDialog client={client} request={request} onClose={onClose} onDone={onDone} /> : null}
    </span>
  ) : (
    <button type="button" key={label} className={label === plan.primary ? "btn btn-accent ob-btn ob-btn-accent" : "btn btn-ghost ob-btn ob-btn-ghost"} disabled={pending} onClick={() => onPress(label.startsWith("Inspect") ? "inspect_card" : "resume_role", label)}>{face(label)}</button>
  ))}</>
}

let keptSwitch = false

export function StallBanner() {
  const { client, token } = useInstances()
  const [dismissed, setDismissed] = useState("")
  const [blockers, setBlockers] = useState<StallBlocker[]>([])
  const [running, setRunning] = useState(0)
  const [tick, setTick] = useState(0)
  const [phase, setPhase] = useState<"idle" | "pending" | "resolved" | "queued" | "error">("idle")
  const [pending, setPending] = useState(""), [pendingId, setPendingId] = useState(""), [err, setErr] = useState("")
  const [switchOpen, setSwitchOpen] = useState(keptSwitch), [switched, setSwitched] = useState("")
  useEffect(() => { keptSwitch = switchOpen }, [switchOpen])
  useEffect(() => {
    if (!token) return
    let live = true
    const load = () => {
      void Promise.all([
        client.getSnapshot().catch(() => null),
        client.getHealth().catch(() => null),
        client.getAgents().catch(() => null),
      ]).then(([snap, health, agents]) => {
        if (!live || !snap) return
        const shell = (snap as { shellStatus?: { blockers?: unknown } }).shellStatus
        const needs = (snap as { views?: { needs?: { blockers?: unknown } } }).views?.needs
        const hb = health && typeof health === "object" && "blockers" in health ? (health as { blockers?: unknown }).blockers : undefined
        const raw = Array.isArray(hb) && hb.length ? hb : Array.isArray(shell?.blockers) && shell.blockers.length ? shell.blockers : needs?.blockers
        setBlockers(asBlockers(raw))
        const list = agents && typeof agents === "object" && Array.isArray((agents as { agents?: unknown }).agents) ? (agents as { agents: { state?: string }[] }).agents : []
        setRunning(list.filter((r) => r.state === "running").length)
      }).catch(() => {})
    }
    load()
    const off = subscribeBoardLive((event) => {
      if (event.type === "changed" || event.type === "inbox" || event.type === "poll" || event.type === "reset") load()
    })
    const id = window.setInterval(() => setTick((v) => v + 1), 60_000)
    return () => { live = false; off(); window.clearInterval(id) }
  }, [client, token])
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return
    const close = () => setSwitchOpen(false)
    window.addEventListener("hashchange", close)
    return () => window.removeEventListener("hashchange", close)
  }, [])
  useEffect(() => {
    if (phase !== "resolved") return
    const id = window.setTimeout(() => setPhase("idle"), running > 0 ? 1500 : 4000)
    return () => window.clearTimeout(id)
  }, [phase, running])
  void tick
  if (!token) return null
  const model = stallStrip(blockers, new Date())
  if (phase !== "resolved" && (running > 0 || !rankBlockers(blockers)[0] || !model)) return null
  const blocker = rankBlockers(blockers)[0]
  const trigger = blocker?.triggerCard
  const clear = () => { setPending(""); setPendingId("") }
  const fail = (msg: string) => { setPhase("error"); setErr(msg); clear() }
  const ok = () => { setSwitched(""); setPhase("resolved") }
  const press = (id: string, label: string) => {
    const busy = id === "raise_limit" ? "Opening Settings…" : id.startsWith("resume") ? "Resuming…" : ""
    setPending(busy || label); setPendingId(id); setPhase(busy ? "pending" : "idle"); setErr("")
    if (id === "inspect_card") {
      if (trigger?.id) goHash(cardHref(trigger.id))
      setPhase("idle"); clear(); return
    }
    if (id === "raise_limit") {
      goHash(`#/settings?focus=${encodeURIComponent(blocker?.reason === "usage_stopped" ? "usage.stop.cost" : "max_sessions_per_day")}`)
      setPhase("idle"); clear(); return
    }
    void (async () => {
      const bad = (who: string, outcome?: string) => fail(`Couldn't resume${who}: ${outcome || "resume failed"}.`)
      const queued = () => { setSwitched(""); setPhase("queued"); clear() }
      try {
        if (id === "resume_runner") {
          const result = await postStall(client, { action: "resume_runner" })
          if (result.queued) return queued()
          return result.status !== 200 ? bad("", result.outcome) : ok()
        }
        if (id === "resume_role") {
          const roles = blocker?.roles === "all" ? [] : (blocker?.roles ?? []).filter((r) => r.length > 0)
          if (!roles.length) return fail("Couldn't resume: no role to resume.")
          for (const role of roles) {
            const result = await postStall(client, { action: "runner_resume", role })
            if (result.queued) return queued()
            if (result.status !== 202 && result.status !== 200) return bad(` ${role}`, result.outcome)
          }
          return ok()
        }
        const result = await postStall(client, { action: "runner_resume", role: "usage" })
        if (result.queued) return queued()
        if (result.status !== 202 && result.status !== 200) return bad("", result.outcome)
        ok()
      } catch {
        fail("Couldn't resume: the board server didn't answer.")
      }
    })()
  }
  const sole = blocker?.reason === "suspended" && blocker.roles !== "all" && blocker.roles.length === 1 ? blocker.roles[0] ?? "" : ""
  const role = blocker?.reason === "suspended" ? blocker.role || sole : ""
  const planned = role && switchCauses(blocker?.causeKind) ? bannerButtonPlan({ cause: blocker?.causeKind ?? "", role, cardId: trigger?.id ?? "", parked: Boolean(trigger?.parked), roles: blocker?.roles === "all" ? [] : blocker?.roles }) : null
  const closeSwitch = () => { setSwitchOpen(false); document.getElementById("switch-model")?.focus() }
  const request: SwitchRequest | null = role ? { role, until: blocker?.resetsAt, cause: blocker?.causeKind, model: blocker?.lastModel, tried: blocker?.triedFallbacks } : null
  const labelOf = (id: string, label: string) => phase === "pending" && id === pendingId && pending ? pending : label
  const n = blocker?.readyBlockedCount ?? 0
  const fallbackNote = blocker ? stallFallbackNote(blocker) : null
  const pausedInfo = phase !== "resolved" && blocker?.reason === "paused"
  const done = phase === "resolved" || phase === "queued"
  const key = `${model?.reason ?? ""}:${model?.lead ?? ""}`
  if (phase === "idle" && dismissed === key) return null
  const fbHref = role ? `#/settings?focus=fallbacks&role=${encodeURIComponent(role)}` : ""
  return (
    <section
      className={pausedInfo ? "banner banner-info stall" : "banner banner-warn stall"}
      data-stall={model?.reason}
      data-phase={phase === "resolved" ? "resolved" : undefined}
      id="stall"
      tabIndex={-1}
      aria-label="Board stalled"
    >
      <div className="stall-copy">
        <span className="stall-icon"
          aria-hidden="true">
          {pausedInfo ? "‖" : "!"}
        </span>
        <div className="ob-stack ob-gap-2 ob-min0">
          {phase === "queued" ? <p><strong>Saved offline.</strong> Will send when back online.</p> : phase === "resolved" ? <p><strong>{switched || "Resumed."}</strong> Starting {n} Ready cards…</p> : <p><strong>{model?.lead}</strong> <span className="ob-soft"><Cause text={model?.cause ?? ""} card={trigger?.id} /></span></p>}
          {done ? null : fallbackNote ? <p className="stall-also stall-fallback"><Cause text={fallbackNote.text} card={trigger?.id} />{fallbackNote.addLink && role ? <> <a className="fb-link" href={fbHref} onClick={(e) => { e.preventDefault(); goHash(fbHref) }}>Add fallbacks</a></> : null}</p> : model?.note ? <p className="stall-also"><Cause text={model.note} card={trigger?.id} /></p> : null}
          {done ? null : model?.also ? <p className="stall-also">Also: <Cause text={model.also} /></p> : null}
          {done || !model?.more ? null : <p className="stall-also ob-muted">+{model.more} more in Agents</p>}
          {phase === "error" ? <p className="stall-err">{err} <button type="button" onClick={() => press(model?.primary?.id ?? "resume_role", "Try again")}>Try again</button></p> : null}
        </div>
      </div>
      <div className="stall-acts">
        {planned && phase !== "resolved" ? <PlannedActs plan={planned} pending={phase === "pending"} onPress={press} open={switchOpen} setOpen={setSwitchOpen} request={request} onClose={closeSwitch} onDone={(text, queued) => { setSwitchOpen(false); if (queued) { setSwitched(""); setPhase("queued"); return } setSwitched(text); setPhase("resolved") }} /> : (
          <>
            {model?.primary ? <button type="button" aria-label={phase === "pending" ? pending : model.primary.aria ?? model.primary.label} disabled={phase === "pending"} onClick={() => press(model.primary!.id, model.primary!.label)} className="btn btn-accent ob-btn ob-btn-accent">{labelOf(model.primary.id, model.primary.label)}</button> : null}
            {model?.secondary ? <button type="button" aria-label={model.secondary.aria ?? model.secondary.label} disabled={phase === "pending"} onClick={() => press(model.secondary!.id, model.secondary!.label)} className="btn btn-ghost ob-btn ob-btn-ghost">{labelOf(model.secondary.id, model.secondary.label)}</button> : null}
          </>
        )}
        {phase === "idle" ? (
          <button
            type="button"
            aria-label="Dismiss banner"
            onClick={() => setDismissed(key)}
            className="stall-x"
          >
            ×
          </button>
        ) : null}
      </div>
    </section>
  )
}
