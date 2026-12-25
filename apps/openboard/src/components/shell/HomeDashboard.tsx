import { useEffect, useRef, useState, type ReactNode } from "react"
import { useRouter } from "expo-router"
import type { LiveAgent } from "@openboard/api"
import { CardDetailSheet } from "../../board/CardDetailSheet"
import { SetupCard } from "../../board/SetupCard"
import { Button, Card, EmptyState, ErrorState, Page, Pill, SkeletonCard } from "../ui"
import { isOfflineStatus, offlinePageCopy } from "../ui/feedback/offline"
import { useRouteCard } from "../use-route-card"
import { useInstances } from "../../instances/context"
import { aborted, errMsg, notifyRecovered, registerRecoveryJob, staleRecovery, subscribeBoardLive } from "../../instances/recovery"
import { useShellMeta } from "./shell-meta"

type Facts = { sessions?: number; limit?: number; done?: number; failures?: number; spend?: number | string }
type Handoff = { id?: string; text?: string; role?: string }
type Health = { tag: string; checks: { id: string; label: string; state: string; sentence: string }[] }
type NextItem = { id: string; title: string; reason: string; role?: string }

function healthTone(tag: string): "ok" | "warn" | "danger" | "neutral" {
  if (tag === "Unhealthy") return "danger"
  if (tag === "At risk") return "warn"
  if (tag === "Healthy") return "ok"
  return "neutral"
}

function Section({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section><Card>
      <div className="home-section">
        <div className="home-sh">
          <h2 className="home-st">{title}</h2>
          {right}
        </div>
        {children}
      </div>
    </Card></section>
  )
}

export function HomeDashboard() {
  const r = useRouter()
  const { client, token, booted, active, generation, status } = useInstances()
  const { write } = useShellMeta()
  const [dataGen, setDataGen] = useState(-1)
  const [facts, setFacts] = useState<Facts | null>(null)
  const [handoff, setHandoff] = useState<Handoff | null>(null)
  const [health, setHealth] = useState<Health | null>(null)
  const [nextUp, setNextUp] = useState<NextItem[]>([])
  const [running, setRunning] = useState<LiveAgent[]>([])
  const [error, setError] = useState<string | null>(null)
  const loadRef = useRef<((asRecovery?: boolean) => Promise<unknown>) | null>(null)
  const jobIdRef = useRef(0)

  useEffect(() => {
    setFacts(null); setHandoff(null); setHealth(null); setNextUp([]); setRunning([]); setError(null); setDataGen(-1)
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
        setDataGen(generation)
        notifyRecovered(jobIdRef.current)
      }).catch((reason: unknown) => {
        if (!live || id !== reqId || aborted(reason)) { staleRecovery(asRecovery, reason); return }
        setError(errMsg(reason))
        setDataGen(generation)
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

  const stale = dataGen !== generation || !booted || !token
  const shownFacts = stale ? null : facts
  const shownHandoff = stale ? null : handoff
  const shownHealth = stale ? null : health
  const shownNext = stale ? [] : nextUp
  const shownRunning = stale ? [] : running
  const shownError = stale ? null : error
  const hasLoaded = Boolean(shownFacts || shownHealth || shownNext.length || shownRunning.length || shownHandoff)
  const sessions = shownFacts ? `${shownFacts.sessions ?? 0} / ${shownFacts.limit ?? 0}` : "—"
  const spend = typeof shownFacts?.spend === "number" ? `$${shownFacts.spend.toFixed(2)}` : (shownFacts?.spend ?? "—")
  const todayStats = [
    ["Sessions", sessions],
    ["Done", shownFacts?.done !== undefined ? String(shownFacts.done) : "—"],
    ["Failed", shownFacts?.failures !== undefined ? String(shownFacts.failures) : "—"],
    ["Spend", String(spend)],
  ] as const
  const { cardId, openCard } = useRouteCard("/home")
  const retry = () => { void loadRef.current?.() }

  return (
    <div data-home="1">
      <Page title="Home" width="wide">
        <div className="home-gap">
          <SetupCard write={write} />
          {shownError && !hasLoaded ? (
            isOfflineStatus(status) ? ((q) => <EmptyState title={q.title} body={q.body} />)(offlinePageCopy({ hasLoaded: false })) : <ErrorState message={shownError} onRetry={retry} />
          ) : stale ? (
            <div className="home-gap">
              <SkeletonCard lines={2} />
              <div className="home-grid"><SkeletonCard lines={3} /><SkeletonCard lines={3} /></div>
            </div>
          ) : (
            <>
              {shownError && !isOfflineStatus(status) ? <ErrorState message={shownError} onRetry={retry} /> : null}
              <section><Card onPress={() => r.push("/stats")}>
                <div className="home-section">
                  <div className="home-sh">
                    <h2 className="home-st">Today</h2>
                    <span className="home-sl">View stats</span>
                  </div>
                  <div className="home-tiles">
                    {todayStats.map(([label, value]) => (
                      <div key={label} className="home-tile">
                        <span className="home-tl">{label}</span>
                        <span className="home-tv">{value}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </Card></section>

              <div className="home-grid">
                <div className="home-col">
                  <Section title="Running now" right={<Button variant="ghost" size="sm" onPress={() => r.push("/agents")}>Agents</Button>}>
                    {shownRunning.length ? (
                      <div className="home-stack">
                        {shownRunning.map((a) => (
                          <button
                            key={a.role}
                            type="button"
                            className="home-link home-agent"
                            onClick={() => {
                              if (a.session) r.push({ pathname: "/activity", params: { session: a.session, ...(a.card?.id ? { card: a.card.id } : {}) } })
                              else if (a.card?.id) openCard(a.card.id)
                              else r.push({ pathname: "/activity", params: { q: a.role } })
                            }}
                          >
                            <div className="home-ar">{a.role}</div>
                            <div className="home-am">{[a.card?.id, a.card?.title, a.model, a.provider].filter(Boolean).join(" · ") || "—"}</div>
                          </button>
                        ))}
                      </div>
                    ) : <div className="home-empty">No agents running.</div>}
                  </Section>

                  <Section title="Next up">
                    <ol data-next className="home-next">
                      {shownNext.slice(0, 5).map((item) => (
                        <li key={item.id}>
                          <button type="button" className="home-link" onClick={() => openCard(item.id)}>
                            <span className="home-nt">
                              <span className="idchip">{item.id}</span>
                              <b>{item.title}</b>
                              {item.role ? <span className="home-nr">{item.role}</span> : null}
                            </span>
                            {item.reason ? <span className="clamp">{item.reason}</span> : null}
                          </button>
                        </li>
                      ))}
                      {shownNext.length ? null : <li className="home-empty">Nothing queued.</li>}
                    </ol>
                  </Section>
                </div>

                <div className="home-col">
                  <Section
                    title="Board health"
                    right={shownHealth ? <span data-health-tag=""><Pill tone={healthTone(shownHealth.tag)}>{shownHealth.tag}</Pill></span> : null}
                  >
                    {(shownHealth?.checks ?? []).length ? (
                      <div className="home-stack">
                        {(shownHealth?.checks ?? []).map((check) => (
                          <div key={check.id} className="home-check">
                            <span className="home-cd" data-state={check.state} />
                            <span className="home-cb">
                              <span className="home-cl">{check.label}</span>
                              <span className="home-cs">{check.sentence}</span>
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : <div className="home-empty">No health checks reported.</div>}
                  </Section>

                  <Section title="Latest handoff">
                    {shownHandoff ? (
                      <button type="button" className="home-link home-handoff" onClick={() => shownHandoff.id && r.push({ pathname: "/board", params: { card: shownHandoff.id } })}>
                        {shownHandoff.role ? <div className="home-hr">{shownHandoff.role}</div> : null}
                        <div className="home-ht">{shownHandoff.text ?? ""}</div>
                      </button>
                    ) : <div className="home-empty">No handoff yet.</div>}
                  </Section>
                </div>
              </div>
            </>
          )}
        </div>
      </Page>
      <CardDetailSheet cardId={cardId} onClose={() => openCard(null)} onOpen={openCard} />
    </div>
  )
}
