import { AgentAvatar } from "../team/AgentAvatar"
import { useEffect, useRef, useState } from "react"
import { Platform, Pressable, Text, View } from "react-native"
import { useLocalSearchParams, useRouter } from "expo-router"
import type { LiveAgent } from "@openboard/api"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { SessionLogSheet } from "../activity/SessionLogSheet"
import { useRouteCard } from "../components/use-route-card"
import { Button, Card, EmptyState, ErrorState, Page, Pill, SkeletonCard, SkeletonList } from "../components/ui"
import { isOfflineStatus, offlinePageCopy } from "../components/ui/feedback/offline"
import { useTheme } from "../theme"
import { agentStateLabel, formatAgentElapsed, formatFallbackLink, formatLeaseView, isWaiting, partitionAgents, resolveOverrideUntil, untilClock } from "./model"
import { useInstances } from "../instances/context"
import { useAgentsData } from "./use-agents-data"
import { EventRows } from "./EventRows"
import { agentEventRows, agentMetaParts, agentsViewState, agentTitle, runnerEventRows, showLease } from "./view-model"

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
  const { generation, status: instanceStatus } = useInstances()
  const offline = isOfflineStatus(instanceStatus)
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
  const focused = !!focusAgent
  const filteredAgents = focused ? data.agents.filter((a) => a.role === focusAgent) : data.agents
  const { active, idle } = partitionAgents(filteredAgents)
  const summary = data.summary
  const state = agentsViewState(data)
  const go = (role: string) => router.push({ pathname: "/activity", params: { q: role } })
  const metrics = [
    ["Running", summary.runningCount, summary.runningRoles.join(" · ") || "none"],
    ["Waiting for you", summary.waitingCount, summary.waitingRoles.join(" · ") || "none"],
    ["Failed today", summary.failedToday ?? "n/a", summary.failureNote],
    ["Runner", summary.runnerOn ? "On" : "Off", summary.capText],
  ] as const
  const sectionTitle = { ...ink, fontWeight: "700" as const, marginBottom: theme.space[2] }
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }} {...{ dataSet: { agents: "1" } }}>
      <Page
        title={focusAgent ? `Agents · ${focusAgent}` : "Agents"}
        subtitle={focusAgent ? "One role, live" : "Who is working, waiting, or idle"}
        width="wide"
        actions={focusAgent ? <Button size="sm" variant="ghost" onPress={() => router.setParams({ agent: "" })}>Show all</Button> : null}
      >
        <View style={{ gap: theme.space[3] }}>
          {state === "error" ? (
            offline
              ? ((q) => <EmptyState title={q.title} body={q.body} />)(offlinePageCopy({ hasLoaded: false }))
              : <ErrorState title="Agents unavailable" message={data.error ?? ""} onRetry={data.refresh} testID="agents-error" />
          ) : null}
          {state === "loading" ? (
            <View style={{ gap: theme.space[3] }} {...{ dataSet: { agentsLoading: "1" } }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
                {[0, 1, 2, 3].map((i) => <View key={i} style={{ flex: 1, minWidth: 140 }}><SkeletonCard lines={1} /></View>)}
              </View>
              <SkeletonList rows={3} />
            </View>
          ) : null}
          {state === "ready" ? (
            <>
              {data.error && !offline ? <Text accessibilityRole="alert" style={{ color: theme.colors.danger }}>{data.error}</Text> : null}
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
                {metrics.map(([label, value, note]) => (
                  <Card key={label} padding="compact" style={{ flex: 1, minWidth: 140 }}>
                    <Text style={muted}>{label}</Text>
                    <Text style={{ ...ink, fontSize: 22, fontWeight: "700", color: (label === "Failed today" && (summary.failedToday ?? 0) > 0) || (label === "Waiting for you" && summary.waitingCount > 0) ? theme.colors.danger : label === "Runner" && summary.runnerOn ? theme.colors.ok : theme.colors.ink }}>{String(value)}</Text>
                    {note ? <Text style={muted} numberOfLines={1}>{note}</Text> : null}
                  </Card>
                ))}
              </View>
              {focused && !filteredAgents.length ? <EmptyState title={`No ${focusAgent} agent`} body="This role is not configured on this board." action={<Button size="sm" variant="secondary" onPress={() => router.setParams({ agent: "" })}>Show all agents</Button>} /> : null}
              {active.map((agent) => <AgentCard key={agent.role} seed={data.avatarSeed} agent={agent} now={now} count={data.fallbacks ? data.fallbacks[agent.role] ?? 0 : null} until={resolveOverrideUntil(data.overrides, agent.role)} onActivity={() => go(agent.role)} onFallback={() => router.push({ pathname: "/settings", params: { focus: "fallbacks", role: agent.role } })} onCard={() => agent.card?.id && openCard(agent.card.id)} onLog={() => agent.session ? openSession(agent.session) : go(agent.role)} />)}
              {idle.length ? (
                <Card>
                  {focused ? null : <Text style={sectionTitle}>Not running</Text>}
                  {idle.map((agent, i) => {
                    const until = resolveOverrideUntil(data.overrides, agent.role)
                    const ago = agent.lastEventAt ? formatAgentElapsed(Math.max(0, now - Date.parse(agent.lastEventAt))) : ""
                    const sub = [ago ? `last run ${ago} ago` : "", until ? `until ${untilClock(until)}` : ""].filter(Boolean).join(" · ")
                    const openFallback = () => router.push({ pathname: "/settings", params: { focus: "fallbacks", role: agent.role } })
                    return (
                      <View key={agent.role} style={{ flexDirection: "row", alignItems: "center", gap: theme.space[3], paddingVertical: theme.space[2], borderTopWidth: i ? 1 : 0, borderTopColor: theme.colors.border }}>
                        <AgentAvatar seed={data.avatarSeed} agent={agent.role} size={32} />
                        <Pressable accessibilityRole="button" accessibilityLabel={`Open ${agent.role} activity`} onPress={() => go(agent.role)} style={{ flex: 1, minWidth: 0, gap: 2 }}>
                          <Text style={ink}>{[agent.role, agent.why].filter(Boolean).join(" — ")}</Text>
                          {sub ? <Text style={muted}>{sub}</Text> : null}
                        </Pressable>
                        {data.fallbacks ? <FallbackLink role={agent.role} count={data.fallbacks[agent.role] ?? 0} color={theme.colors.accent} onNative={openFallback} /> : null}
                      </View>
                    )
                  })}
                </Card>
              ) : null}
              <Card>
                <Text style={sectionTitle}>Runner events</Text>
                <EventRows rows={runnerEventRows(data.runnerEvents)} empty="No runner events." />
              </Card>
            </>
          ) : null}
        </View>
      </Page>
      <CardDetailSheet cardId={cardId} onClose={() => openCard(null)} onOpen={openCard} />
      <SessionLogSheet sessionId={sessionId} onClose={() => openSession(null)} />
    </View>
  )
}

function AgentCard(props: { seed: string; agent: LiveAgent; now: number; count: number | null; until: string | null; onActivity: () => void; onFallback: () => void; onCard: () => void; onLog: () => void }) {
  const { theme } = useTheme()
  const { agent, now, count, until } = props
  const c = theme.colors
  const muted = { color: c.ink2, fontSize: theme.typography.meta.fontSize }
  const lease = formatLeaseView(agent.startedAt, agent.lease?.expiresAt, now)
  const elapsed = agent.state === "running" && agent.startedAt ? formatAgentElapsed(Math.max(0, now - Date.parse(agent.startedAt))) : ""
  const tone = agent.state === "running" ? "ok" : isWaiting(agent) ? "warn" : agent.state === "stopped" ? "danger" : "neutral"
  const meta = agentMetaParts(agent, until ? `until ${untilClock(until)}` : "", elapsed)
  return (
    <Card>
      <View style={{ gap: theme.space[3] }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: theme.space[3] }}>
          <AgentAvatar seed={props.seed} agent={agent.role} size={36} />
          <View style={{ flex: 1, minWidth: 0, gap: theme.space[1] }}>
            <Text style={{ color: c.ink, fontWeight: "700" }} numberOfLines={2}>{agentTitle(agent)}</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: theme.space[2], rowGap: theme.space[1] }}>
              <Pill tone={tone}>{agentStateLabel(agent)}</Pill>
              {meta.length ? <Text style={muted}>{meta.join(" · ")}</Text> : null}
            </View>
          </View>
        </View>
        {showLease(lease) ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space[2] }}>
            <View style={{ width: 72, height: 6, borderRadius: 3, overflow: "hidden", backgroundColor: c.surface2 }}><View style={{ width: `${Math.round(lease.ratio * 100)}%`, height: 6, backgroundColor: lease.warn ? c.warn : c.ok }} /></View>
            <Text style={{ ...muted, color: lease.warn ? c.warn : c.ink2 }}>{lease.left}</Text>
          </View>
        ) : null}
        {agent.why ? <Text style={{ color: c.ink }}>{agent.why}</Text> : null}
        <EventRows rows={agentEventRows(agent)} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: theme.space[2] }}>
          <Button size="sm" variant="secondary" onPress={props.onLog}>View log</Button>
          {agent.card?.id ? <Button size="sm" variant="secondary" onPress={props.onCard}>Open card</Button> : null}
          <Pressable accessibilityRole="link" accessibilityLabel={`Open ${agent.role} activity`} onPress={props.onActivity} style={{ paddingHorizontal: theme.space[1], paddingVertical: theme.space[2], minHeight: 32, justifyContent: "center" }}>
            <Text style={{ color: c.accent, fontSize: theme.typography.meta.fontSize }}>Open activity</Text>
          </Pressable>
          {count !== null ? <View style={{ marginLeft: "auto" }}><FallbackLink role={agent.role} count={count} color={c.accent} onNative={props.onFallback} /></View> : null}
        </View>
      </View>
    </Card>
  )
}
