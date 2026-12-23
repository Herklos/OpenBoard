import { useEffect, useRef, useState } from "react"
import { Text, View } from "react-native"
import { useRouter } from "expo-router"
import type { LiveAgent } from "@openboard/api"
import { CardDetailSheet } from "../../board/CardDetailSheet"
import { SetupCard } from "../../board/SetupCard"
import { Button, Card, ErrorState, Page, Pill, SkeletonCard } from "../ui"
import { useRouteCard } from "../use-route-card"
import { useInstances } from "../../instances/context"
import { aborted, errMsg, notifyRecovered, registerRecoveryJob, staleRecovery, subscribeBoardLive } from "../../instances/recovery"
import { useTheme, useViewport } from "../../theme"
import { useShellMeta } from "./shell-meta"

type Facts = { sessions?: number; limit?: number; done?: number; failures?: number; spend?: number | string }
type Handoff = { id?: string; text?: string; role?: string }
type Health = { tag: string; checks: { id: string; label: string; state: string; sentence: string }[] }
type NextItem = { id: string; title: string; reason: string; role?: string }

function healthTone(tag: string): "ok" | "warn" | "danger" | "neutral" {
  const low = tag.toLowerCase()
  if (low.includes("ok") || low.includes("healthy") || low.includes("good")) return "ok"
  if (low.includes("fail") || low.includes("error") || low.includes("bad")) return "danger"
  if (low.includes("warn") || low.includes("attention") || low.includes("stale")) return "warn"
  return "neutral"
}

export function HomeDashboard() {
  const { theme: t } = useTheme()
  const { width, isPhone } = useViewport()
  const r = useRouter()
  const { client, token, booted, active, generation } = useInstances()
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
  const c = t.colors, g = t.space
  const fs = t.typography.meta.fontSize
  const isWide = width >= 1040
  const sessions = shownFacts ? `${shownFacts.sessions ?? 0} / ${shownFacts.limit ?? 0}` : "—"
  const spend = typeof shownFacts?.spend === "number" ? `$${shownFacts.spend.toFixed(2)}` : (shownFacts?.spend ?? "—")
  const todayStats = [
    ["Sessions", sessions],
    ["Done", shownFacts?.done !== undefined ? String(shownFacts.done) : "—"],
    ["Failed", shownFacts?.failures !== undefined ? String(shownFacts.failures) : "—"],
    ["Spend", String(spend)],
  ] as const
  const btn = { display: "block" as const, width: "100%" as const, textAlign: "left" as const, background: "transparent", border: 0, color: c.ink, cursor: "pointer" as const, padding: 0 }
  const secTitle = { color: c.ink, fontSize: t.typography.card.fontSize, fontWeight: "600" as const }
  const { cardId, openCard } = useRouteCard("/home")

  return (
    <div data-home="1" style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
      <Page title="Home" width="wide">
        <View style={{ gap: g[4] }}>
          <SetupCard write={write} />
          {shownError && !hasLoaded ? (
            <ErrorState message={shownError} onRetry={() => { void loadRef.current?.() }} />
          ) : stale ? (
            <View style={{ gap: g[4] }}>
              <SkeletonCard lines={2} />
              <div style={{ display: "grid", gridTemplateColumns: isWide ? "1fr 1fr" : "1fr", gap: g[4] }}>
                <SkeletonCard lines={3} />
                <SkeletonCard lines={3} />
              </div>
            </View>
          ) : (
            <>
              {shownError ? <ErrorState message={shownError} onRetry={() => { void loadRef.current?.() }} /> : null}
              <section><Card onPress={() => r.push("/stats")} accessibilityLabel="Today stats">
                <View style={{ gap: g[3] }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                    <Text accessibilityRole="header" aria-level={2} style={secTitle}>Today</Text>
                    <Text style={{ color: c.accent, fontSize: fs, fontWeight: "500" }}>View stats</Text>
                  </View>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: g[2] }}>
                    {todayStats.map(([label, value]) => (
                      <View
                        key={label}
                        style={{
                          flexBasis: isPhone ? "46%" : "22%",
                          flexGrow: 1,
                          minWidth: 110,
                          padding: g[3],
                          borderRadius: t.radius.control,
                          backgroundColor: c.surface2,
                          gap: 2,
                        }}
                      >
                        <Text style={{ color: c.ink2, fontSize: fs }}>{label}</Text>
                        <Text style={{ color: c.ink, fontSize: 20, fontWeight: "700" }}>{value}</Text>
                      </View>
                    ))}
                  </View>
                </View>
              </Card></section>

              <div style={{ display: "grid", gridTemplateColumns: isWide ? "1fr 1fr" : "1fr", gap: g[4], alignItems: "start" }}>
                <View style={{ gap: g[4] }}>
                  <section><Card>
                    <View style={{ gap: g[3] }}>
                      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                        <Text accessibilityRole="header" aria-level={2} style={secTitle}>Running now</Text>
                        <Button variant="ghost" size="sm" onPress={() => r.push("/agents")}>Agents</Button>
                      </View>
                      {shownRunning.length ? (
                        <View style={{ gap: g[2] }}>
                          {shownRunning.map((a) => (
                            <button
                              key={a.role}
                              type="button"
                              style={{ ...btn, padding: `${g[2]}px ${g[3]}px`, borderRadius: t.radius.control, background: c.surface2 }}
                              onClick={() => {
                                if (a.session) r.push({ pathname: "/activity", params: a.card?.id ? { session: a.session, card: a.card.id } : { session: a.session } })
                                else if (a.card?.id) openCard(a.card.id)
                                else r.push({ pathname: "/activity", params: { q: a.role } })
                              }}
                            >
                              <div style={{ fontWeight: 600, fontSize: t.typography.body.fontSize }}>{a.role}</div>
                              <div style={{ color: c.ink2, fontSize: fs, marginTop: 2 }}>
                                {[a.card?.id, a.card?.title, a.model, a.provider].filter(Boolean).join(" · ") || "—"}
                              </div>
                            </button>
                          ))}
                        </View>
                      ) : (
                        <Text style={{ color: c.ink2, fontSize: t.typography.row.fontSize }}>No agents running.</Text>
                      )}
                    </View>
                  </Card></section>

                  <section><Card>
                    <View style={{ gap: g[3] }}>
                      <Text accessibilityRole="header" aria-level={2} style={secTitle}>Next up</Text>
                      <ol data-next style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: g[2] }}>
                        {shownNext.slice(0, 5).map((item, index) => (
                          <li key={item.id} style={{ borderTop: index === 0 ? "none" : `1px solid ${c.border}`, paddingTop: index === 0 ? 0 : g[2] }}>
                            <button type="button" style={{ ...btn, display: "grid", gap: 4 }} onClick={() => openCard(item.id)}>
                              <span style={{ display: "flex", alignItems: "center", gap: g[2], flexWrap: "wrap" }}>
                                <span className="idchip" style={{ fontFamily: t.fonts.mono, fontSize: fs, padding: "2px 6px", borderRadius: 6, background: c.surface2, color: c.ink2 }}>{item.id}</span>
                                <b style={{ fontWeight: 600, color: c.ink }}>{item.title}</b>
                                {item.role ? <span style={{ color: c.ink2, fontSize: fs, marginLeft: "auto" }}>{item.role}</span> : null}
                              </span>
                              {item.reason ? <span className="clamp" style={{ color: c.ink2, fontSize: fs }}>{item.reason}</span> : null}
                            </button>
                          </li>
                        ))}
                        {shownNext.length ? null : <li style={{ color: c.ink2, fontSize: t.typography.row.fontSize }}>Nothing queued.</li>}
                      </ol>
                    </View>
                  </Card></section>
                </View>

                <View style={{ gap: g[4] }}>
                  <section><Card>
                    <View style={{ gap: g[3] }}>
                      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: g[2] }}>
                        <Text accessibilityRole="header" aria-level={2} style={secTitle}>Board health</Text>
                        {shownHealth ? (
                          <span data-health-tag="">
                            <Pill tone={healthTone(shownHealth.tag)}>{shownHealth.tag}</Pill>
                          </span>
                        ) : null}
                      </View>
                      {(shownHealth?.checks ?? []).length ? (
                        <View style={{ gap: g[2] }}>
                          {(shownHealth?.checks ?? []).map((check, index) => {
                            const dot = check.state === "ok" ? c.ok : check.state === "fail" || check.state === "error" ? c.danger : c.warn
                            return (
                              <View key={check.id} style={{ flexDirection: "row", alignItems: "flex-start", gap: g[2], paddingTop: index === 0 ? 0 : g[2], borderTopWidth: index === 0 ? 0 : 1, borderTopColor: c.border }}>
                                <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dot, marginTop: 6 }} />
                                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                  <Text style={{ color: c.ink, fontSize: t.typography.row.fontSize, fontWeight: "600" }}>{check.label}</Text>
                                  <Text style={{ color: c.ink2, fontSize: fs }}>{check.sentence}</Text>
                                </View>
                              </View>
                            )
                          })}
                        </View>
                      ) : (
                        <Text style={{ color: c.ink2, fontSize: t.typography.row.fontSize }}>No health checks reported.</Text>
                      )}
                    </View>
                  </Card></section>

                  <section><Card>
                    <View style={{ gap: g[3] }}>
                      <Text accessibilityRole="header" aria-level={2} style={secTitle}>Latest handoff</Text>
                      {shownHandoff ? (
                        <button
                          type="button"
                          style={{ ...btn, display: "grid", gap: 4 }}
                          onClick={() => shownHandoff.id && r.push({ pathname: "/board", params: { card: shownHandoff.id } })}
                        >
                          {shownHandoff.role ? <div style={{ color: c.ink2, fontSize: fs, fontWeight: 600 }}>{shownHandoff.role}</div> : null}
                          <div style={{ color: c.ink, fontSize: t.typography.row.fontSize }}>{shownHandoff.text ?? ""}</div>
                        </button>
                      ) : (
                        <Text style={{ color: c.ink2, fontSize: t.typography.row.fontSize }}>No handoff yet.</Text>
                      )}
                    </View>
                  </Card></section>
                </View>
              </div>
            </>
          )}
        </View>
      </Page>
      <CardDetailSheet cardId={cardId} onClose={() => openCard(null)} onOpen={openCard} />
    </div>
  )
}
