import { useEffect, useRef, useState } from "react"
import { useRouter } from "expo-router"
import type { LiveAgent } from "@openboard/api"
import { CardDetailSheet } from "../../board/CardDetailSheet"
import { SetupCard } from "../../board/SetupCard"
import { useRouteCard } from "../use-route-card"
import { useInstances } from "../../instances/context"
import { aborted, errMsg, notifyRecovered, registerRecoveryJob, staleRecovery, subscribeBoardLive } from "../../instances/recovery"
import { useTheme } from "../../theme"
import { useShellMeta } from "./shell-meta"

type Facts = { sessions?: number; limit?: number; done?: number; failures?: number; spend?: number | string }
type Handoff = { id?: string; text?: string; role?: string }
type Health = { tag: string; checks: { id: string; label: string; state: string; sentence: string }[] }
type NextItem = { id: string; title: string; reason: string; role?: string }

export function HomeDashboard() {
  const { theme: t } = useTheme(), r = useRouter(), { client, token, booted, active, generation } = useInstances()
  const { write } = useShellMeta()
  const [facts, setFacts] = useState<Facts | null>(null)
  const [handoff, setHandoff] = useState<Handoff | null>(null)
  const [health, setHealth] = useState<Health | null>(null)
  const [nextUp, setNextUp] = useState<NextItem[]>([])
  const [running, setRunning] = useState<LiveAgent[]>([])
  const [error, setError] = useState<string | null>(null)
  const loadRef = useRef<((asRecovery?: boolean) => Promise<unknown>) | null>(null)
  const jobIdRef = useRef(0)
  useEffect(() => {
    setFacts(null); setHandoff(null); setHealth(null); setNextUp([]); setRunning([]); setError(null)
    if (!booted || !token) { loadRef.current = null; return }
    let live = true
    let reqId = 0
    let inFlight: AbortController | null = null
    const load = (asRecovery = false) => {
      const id = ++reqId
      inFlight?.abort()
      const request = new AbortController()
      inFlight = request
      const signal = request.signal
      return Promise.all([client.getSnapshot({ signal }), client.getAgents({ signal })]).then(([snap, agents]) => {
        if (!live || id !== reqId) { staleRecovery(asRecovery); return }
        const views = snap.views ?? {}
        setFacts((views.todayFacts as Facts | undefined) ?? null)
        setHandoff((views.needs as { latestHandoff?: Handoff } | undefined)?.latestHandoff ?? null)
        setHealth((views.health as Health | undefined) ?? null)
        setNextUp((views.nextUp as { items?: NextItem[] } | undefined)?.items ?? [])
        setRunning((agents.agents ?? []).filter((row) => row.state === "running"))
        setError(null)
        notifyRecovered(jobIdRef.current)
      }).catch((reason: unknown) => {
        if (!live || id !== reqId || aborted(reason)) { staleRecovery(asRecovery, reason); return }
        setError(errMsg(reason))
        if (asRecovery) throw reason
      })
    }
    loadRef.current = load
    void load()
    return () => { live = false; loadRef.current = null; inFlight?.abort() }
  }, [client, token, booted, active.id, generation])
  useEffect(() => {
    const off = subscribeBoardLive((ev) => { if (ev.type === "changed" || ev.type === "poll" || ev.type === "inbox") void loadRef.current?.() })
    const job = registerRecoveryJob(() => loadRef.current?.(true) ?? Promise.resolve())
    jobIdRef.current = job.id
    return () => { off(); job.stop() }
  }, [])
  const c = t.colors, g = t.space, ink = c.ink, muted = c.ink2, fs = t.typography.meta.fontSize
  const sessions = facts ? `${facts.sessions ?? 0} / ${facts.limit ?? 0}` : "—"
  const spend = typeof facts?.spend === "number" ? `$${facts.spend.toFixed(2)}` : (facts?.spend ?? "—")
  const btn = { display: "block" as const, width: "100%" as const, textAlign: "left" as const, background: "none", border: 0, color: ink, cursor: "pointer" as const }
  const h2 = { color: ink, fontWeight: 700 as const, margin: 0 }
  const { cardId, openCard } = useRouteCard("/home")
  const go = (href: string, e: { preventDefault(): void }) => { e.preventDefault(); r.push(href) }
  return (
    <div data-home="1" style={{ flex: 1, background: c.bg, overflow: "auto", padding: g[4] }}>
      <div style={{ display: "grid", gap: g[3], maxWidth: 960, margin: "0 auto" }}>
        <h1 style={{ ...h2, fontSize: 28 }}>Home</h1>
        <SetupCard write={write} />
        {error ? <p role="alert" style={{ color: c.danger }}>{error}</p> : null}
        <a href="/stats" className="card" style={{ padding: g[2], textDecoration: "none", color: "inherit" }} onClick={(e) => go("/stats", e)}>
          <h2 style={h2}>Today</h2>
          <p style={{ color: ink, margin: 0 }}>{`Sessions ${sessions} · done ${facts?.done ?? "—"} · failed ${facts?.failures ?? "—"} · ${spend}`}</p>
        </a>
        <section className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h2 style={h2}>Running now</h2>
            <a href="/agents" style={{ color: c.accent }} onClick={(e) => go("/agents", e)}>Agents</a>
          </div>
          {running.length ? running.map((a) => (
            <button key={a.role} type="button" style={{ ...btn, padding: `${g[1]}px 0` }} onClick={() => {
              if (a.session) r.push({ pathname: "/activity", params: a.card?.id ? { session: a.session, card: a.card.id } : { session: a.session } })
              else if (a.card?.id) openCard(a.card.id)
              else r.push({ pathname: "/activity", params: { q: a.role } })
            }}>
              <strong>{a.role}</strong>
              <div style={{ color: muted, fontSize: fs }}>{[a.card?.id, a.card?.title, a.model, a.provider].filter(Boolean).join(" · ") || "—"}</div>
            </button>
          )) : <p style={{ color: muted }}>No agents running.</p>}
        </section>
        <section className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h2 style={h2}>Board health</h2>
            {health ? <span data-health-tag className="pill">{health.tag}</span> : null}
          </div>
          <ul style={{ margin: 0, paddingLeft: g[4] }}>
            {(health?.checks ?? []).map((check) => <li key={check.id}><b>{check.label}</b> <span>{check.sentence}</span></li>)}
          </ul>
        </section>
        <section className="card">
          <h2 style={h2}>Next up</h2>
          <ol data-next style={{ margin: 0, paddingLeft: g[4] }}>
            {nextUp.slice(0, 5).map((item) => (
              <li key={item.id}>
                <button type="button" style={btn} onClick={() => openCard(item.id)}>
                  <span><span className="idchip">{item.id}</span> <b>{item.title}</b></span>
                  <span className="clamp">{item.reason}</span>
                  {item.role ? <span style={{ color: muted, fontSize: fs }}>{item.role}</span> : null}
                </button>
              </li>
            ))}
            {nextUp.length ? null : <li style={{ color: muted }}>Nothing queued.</li>}
          </ol>
        </section>
        <section className="card">
          <h2 style={h2}>Latest handoff</h2>
          {handoff ? (
            <button type="button" style={{ ...btn, padding: 0 }} onClick={() => handoff.id && r.push({ pathname: "/board", params: { card: handoff.id } })}>
              <div style={{ color: muted, fontSize: fs }}>{handoff.role ?? ""}</div>
              <div>{handoff.text ?? ""}</div>
            </button>
          ) : <p style={{ color: muted }}>No handoff yet.</p>}
        </section>
      </div>
      <CardDetailSheet cardId={cardId} onClose={() => openCard(null)} onOpen={openCard} />
    </div>
  )
}
