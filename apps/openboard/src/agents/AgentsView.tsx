import { AgentAvatar } from "../team/AgentAvatar"
import { useEffect, useRef, useState } from "react"
import { Platform, Pressable, ScrollView, Text, View } from "react-native"
import { useLocalSearchParams, useRouter } from "expo-router"
import type { LiveAgent } from "@openboard/api"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { SessionLogSheet } from "../activity/SessionLogSheet"
import { useRouteCard } from "../components/use-route-card"
import { Button, Card, Pill } from "../components/ui"
import { useTheme } from "../theme"
import { agentStateLabel, formatAgentElapsed, formatEventOffset, formatFallbackLink, formatLeaseView, isWaiting, partitionAgents, resolveOverrideUntil, untilClock } from "./model"
import { useInstances } from "../instances/context"
import { useAgentsData } from "./use-agents-data"

const param = (v: string | string[] | undefined) => Array.isArray(v) ? v[0] ?? "" : v ?? ""

function FallbackLink(props: { role: string; count: number; color: string; onNative: () => void }) {
  const text = formatFallbackLink(props.count)
  if (Platform.OS === "web") {
    const href = `#/settings?focus=fallbacks&role=${encodeURIComponent(props.role)}`
    return <a data-fallback-link href={href} aria-label={`${props.role} fallbacks`} style={{ color: props.color }} onClick={(e) => { e.preventDefault(); location.hash = href }}>{text}</a>
  }
  return <Pressable accessibilityRole="link" accessibilityLabel={`${props.role} fallbacks`} onPress={props.onNative}><Text style={{ color: props.color }}>{text}</Text></Pressable>
}

export function AgentsView() {
  const { theme } = useTheme()
  const router = useRouter()
  const params = useLocalSearchParams()
  const { generation } = useInstances()
  const data = useAgentsData()
  const [now, setNow] = useState(Date.now())
  const paramSession = param(params.session)
  const focusAgent = param(params.agent)
  const [sessionId, setSessionId] = useState<string | null>(paramSession || null)
  useEffect(() => { setSessionId(paramSession || null) }, [paramSession])
  const prevGenRef = useRef(generation)
  useEffect(() => {
    if (prevGenRef.current === generation) return
    prevGenRef.current = generation
    setSessionId(null)
    if (paramSession || focusAgent) router.setParams({ session: undefined, agent: undefined })
  }, [generation, paramSession, focusAgent, router])
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  const { cardId, openCard } = useRouteCard("/agents", sessionId ? { session: sessionId } : {})
  const openSession = (id: string | null) => { setSessionId(id); router.setParams({ session: id || "" }) }
  const ink = { color: theme.colors.ink }
  const muted = { color: theme.colors.ink2, fontSize: theme.typography.meta.fontSize }
  const filteredAgents = focusAgent && data.agents.some((a) => a.role === focusAgent) ? data.agents.filter((a) => a.role === focusAgent) : data.agents
  const { active, idle } = partitionAgents(filteredAgents)
  const summary = data.summary
  const go = (role: string) => router.push({ pathname: "/activity", params: { q: role } })
  const metrics = [
    ["Running", summary.runningCount, summary.runningRoles.join(" · ") || "none"],
    ["Waiting for you", summary.waitingCount, summary.waitingRoles.join(" · ") || "none"],
    ["Failed today", summary.failedToday == null ? "n/a" : summary.failedToday, summary.failureNote],
    ["Runner", summary.runnerOn ? "On" : "Off", summary.capText],
  ] as const
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }} {...{ dataSet: { agents: "1" } }}>
      <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3], maxWidth: 960, width: "100%", alignSelf: "center" }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: theme.space[2] }}>
          <Text accessibilityRole="header" style={{ ...ink, fontSize: 28, fontWeight: "700" }}>{focusAgent ? `Agents · ${focusAgent}` : "Agents"}</Text>
          {focusAgent ? <Button size="sm" variant="ghost" onPress={() => router.setParams({ agent: "" })}>Show all</Button> : null}
        </View>
        {data.error ? <Text accessibilityRole="alert" style={{ color: theme.colors.danger }}>{data.error}</Text> : null}

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
          {metrics.map(([label, value, note]) => (
            <Card key={label} padding="compact" style={{ minWidth: 140, flexGrow: 1 }}>
              <Text style={muted}>{label}</Text>
              <Text style={{ ...ink, fontSize: 22, fontWeight: "700", color: (label === "Failed today" && (summary.failedToday ?? 0) > 0) || (label === "Waiting for you" && summary.waitingCount > 0) ? theme.colors.danger : label === "Runner" && summary.runnerOn ? theme.colors.ok : theme.colors.ink }}>{String(value)}</Text>
              {note ? <Text style={muted}>{note}</Text> : null}
            </Card>
          ))}
        </View>
        {active.map((agent) => <AgentCard key={agent.role} seed={data.avatarSeed} agent={agent} now={now} count={data.fallbacks ? data.fallbacks[agent.role] ?? 0 : null} until={resolveOverrideUntil(data.overrides, agent.role)} onActivity={() => go(agent.role)} onFallback={() => router.push({ pathname: "/settings", params: { focus: "fallbacks", role: agent.role } })} onCard={() => agent.card?.id && openCard(agent.card.id)} onLog={() => agent.session ? openSession(agent.session) : go(agent.role)} />)}
        <Card>
          <Text style={{ ...ink, fontWeight: "700" }}>Not running</Text>
          {idle.length ? idle.map((agent) => {
            const until = resolveOverrideUntil(data.overrides, agent.role)
            const ago = agent.lastEventAt ? formatAgentElapsed(Math.max(0, now - Date.parse(agent.lastEventAt))) : ""
            const openFallback = () => router.push({ pathname: "/settings", params: { focus: "fallbacks", role: agent.role } })
            return (
              <View key={agent.role} style={{ flexDirection: "row", alignItems: "center", gap: theme.space[2] }}>
                <AgentAvatar seed={data.avatarSeed} agent={agent.role} size={32} />
                <Pressable accessibilityRole="button" accessibilityLabel={`Open ${agent.role} activity`} onPress={() => go(agent.role)} style={{ flex: 1 }}>
                  <Text style={ink}>{`${agent.role} — ${agent.why ?? ""}`}</Text>
                  <Text style={muted}>{`${ago ? `last run ${ago} ago` : ""}${until ? ` until ${untilClock(until)}` : ""}`}</Text>
                </Pressable>
                {data.fallbacks ? <FallbackLink role={agent.role} count={data.fallbacks[agent.role] ?? 0} color={theme.colors.accent} onNative={openFallback} /> : null}
              </View>
            )
          }) : <Text style={muted}>Every role is active.</Text>}
        </Card>
        <Card>
          <Text style={{ ...ink, fontWeight: "700" }}>Runner events</Text>
          <Text style={ink}>{data.runnerEvents.length ? data.runnerEvents.map((line) => line.text).join("\n") : "No runner events."}</Text>
        </Card>
      </ScrollView>
      <CardDetailSheet cardId={cardId} onClose={() => openCard(null)} onOpen={openCard} />
      <SessionLogSheet sessionId={sessionId} onClose={() => openSession(null)} />
    </View>
  )
}

function AgentCard(props: { seed: string; agent: LiveAgent; now: number; count: number | null; until: string | null; onActivity: () => void; onFallback: () => void; onCard: () => void; onLog: () => void }) {
  const { theme } = useTheme()
  const { agent, now, count, until } = props
  const c = theme.colors
  const ink = { color: c.ink }, muted = { color: c.ink2 }
  const lease = formatLeaseView(agent.startedAt, agent.lease?.expiresAt, now)
  const elapsed = agent.state === "running" && agent.startedAt ? formatAgentElapsed(Math.max(0, now - Date.parse(agent.startedAt))) : ""
  const tone = agent.state === "running" ? "ok" : isWaiting(agent) ? "warn" : agent.state === "stopped" ? "danger" : "neutral"
  const events = (agent.recentEvents ?? []).slice(-4).map((event) => `${event.t ? formatEventOffset(event.t, agent.startedAt) : ""} ${event.verb ?? ""}${event.target ? ` ${event.target}` : ""}`).join("\n")
  return (
    <Card>
      <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space[2] }}>
        <AgentAvatar seed={props.seed} agent={agent.role} size={36} />
        <Pressable accessibilityRole="button" accessibilityLabel={`Open ${agent.role} activity`} onPress={props.onActivity} style={{ flex: 1 }}>
        <Text style={{ ...ink, fontWeight: "700" }}>{`${agent.role} · ${agent.card?.id ?? ""} ${agent.card?.title ?? ""}`}</Text>
        <Pill tone={tone}>{agentStateLabel(agent)}</Pill>
        <Text style={muted}>{`${agent.model ?? "n/a"} · ${agent.provider ?? "n/a"}${until ? ` until ${untilClock(until)}` : ""}${elapsed ? ` ${elapsed}` : ""}`}</Text>
        </Pressable>
      </View>
      <Text style={{ color: lease.warn ? c.warn : c.ink2 }}>{lease.left}</Text>
      {lease.left !== "no lease" ? <View style={{ width: 72, height: 6, backgroundColor: c.surface2 }}><View style={{ width: `${Math.round(lease.ratio * 100)}%`, height: 6, backgroundColor: lease.warn ? c.warn : c.ok }} /></View> : null}
      {agent.why ? <Text style={ink}>{agent.why}</Text> : null}
      {events ? <Text style={muted}>{events}</Text> : null}
      <View style={{ flexDirection: "row", gap: theme.space[2] }}>
        <Button size="sm" variant="secondary" onPress={props.onLog}>View log</Button>
        {agent.card?.id ? <Button size="sm" variant="secondary" onPress={props.onCard}>Open card</Button> : null}
        <Button size="sm" variant="ghost" onPress={props.onActivity}>Open activity</Button>
      </View>
      {count !== null ? <FallbackLink role={agent.role} count={count} color={c.accent} onNative={props.onFallback} /> : null}
    </Card>
  )
}
