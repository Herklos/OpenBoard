import { useEffect, useRef, useState } from "react"
import { Pressable, ScrollView, Text, View } from "react-native"
import { useRouter } from "expo-router"
import type { LiveAgent } from "@openboard/api"
import { Card } from "../ui"
import { useInstances } from "../../instances/context"
import { aborted, errMsg, notifyRecovered, registerRecoveryJob, staleRecovery, subscribeBoardLive } from "../../instances/recovery"
import { useTheme } from "../../theme"

type Facts = { sessions?: number; limit?: number; done?: number; failures?: number; spend?: number | string }
type Handoff = { id?: string; text?: string; role?: string }

export function HomeDashboard() {
  const { theme: t } = useTheme(), r = useRouter(), { client, token, booted } = useInstances()
  const [facts, setFacts] = useState<Facts | null>(null)
  const [handoff, setHandoff] = useState<Handoff | null>(null)
  const [running, setRunning] = useState<LiveAgent[]>([])
  const [error, setError] = useState<string | null>(null)
  const loadRef = useRef<((asRecovery?: boolean) => Promise<unknown>) | null>(null)
  const jobIdRef = useRef(0)
  useEffect(() => {
    if (!booted || !token) return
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
  }, [client, token, booted])
  useEffect(() => {
    const off = subscribeBoardLive((ev) => { if (ev.type === "changed" || ev.type === "poll" || ev.type === "inbox") void loadRef.current?.() })
    const job = registerRecoveryJob(() => loadRef.current?.(true) ?? Promise.resolve())
    jobIdRef.current = job.id
    return () => { off(); job.stop() }
  }, [])
  const ink = { color: t.colors.ink }, muted = { color: t.colors.ink2, fontSize: t.typography.meta.fontSize }, title = { ...ink, fontWeight: "700" as const }
  const sessions = facts ? `${facts.sessions ?? 0} / ${facts.limit ?? 0}` : "—"
  const spend = typeof facts?.spend === "number" ? `$${facts.spend.toFixed(2)}` : (facts?.spend ?? "—")
  return (
    <View style={{ flex: 1, backgroundColor: t.colors.bg }} {...{ dataSet: { home: "1" } }}>
      <ScrollView contentContainerStyle={{ padding: t.space[4], gap: t.space[3], maxWidth: 960, width: "100%", alignSelf: "center" }}>
        <Text accessibilityRole="header" style={{ ...ink, fontSize: 28, fontWeight: "700" }}>Home</Text>
        {error ? <Text accessibilityRole="alert" style={{ color: t.colors.danger }}>{error}</Text> : null}
        <Pressable accessibilityRole="link" onPress={() => r.push("/stats")}>
          <Card padding="compact">
            <Text style={title}>Today</Text>
            <Text style={ink}>{`Sessions ${sessions} · done ${facts?.done ?? "—"} · failed ${facts?.failures ?? "—"} · ${spend}`}</Text>
          </Card>
        </Pressable>
        <Card>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Text style={title}>Running now</Text>
            <Pressable accessibilityRole="link" onPress={() => r.push("/agents")}><Text style={{ color: t.colors.accent }}>Agents</Text></Pressable>
          </View>
          {running.length ? running.map((a) => (
            <Pressable key={a.role} accessibilityRole="button" onPress={() => r.push({ pathname: "/activity", params: { q: a.role } })} style={{ paddingVertical: t.space[1] }}>
              <Text style={{ ...ink, fontWeight: "600" }}>{a.role}</Text>
              <Text style={muted}>{[a.card?.id, a.card?.title, a.model].filter(Boolean).join(" · ") || "—"}</Text>
            </Pressable>
          )) : <Text style={muted}>No agents running.</Text>}
        </Card>
        <Card>
          <Text style={title}>Latest handoff</Text>
          {handoff ? (
            <Pressable accessibilityRole="button" onPress={() => handoff.id && r.push({ pathname: "/board", params: { card: handoff.id } })}>
              <Text style={muted}>{handoff.role ?? ""}</Text>
              <Text style={ink}>{handoff.text ?? ""}</Text>
            </Pressable>
          ) : <Text style={muted}>No handoff yet.</Text>}
        </Card>
      </ScrollView>
    </View>
  )
}
