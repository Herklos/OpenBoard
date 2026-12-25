import { AgentAvatar } from "../team/AgentAvatar"
import { useEffect, useRef, useState } from "react"
import { View } from "react-native"
import { useLocalSearchParams, useRouter } from "expo-router"
import type { LiveAgent } from "@openboard/api"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { SessionLogSheet } from "../activity/SessionLogSheet"
import { useRouteCard } from "../components/use-route-card"
import { Button, Card, EmptyState, ErrorState, Page, Pill, SkeletonCard, SkeletonList } from "../components/ui"
import { isOfflineStatus, offlinePageCopy } from "../components/ui/feedback/offline"
import { agentStateLabel, formatAgentElapsed, formatFallbackLink, formatLeaseView, isWaiting, partitionAgents, resolveOverrideUntil, untilClock } from "./model"
import { useInstances } from "../instances/context"
import { useAgentsData } from "./use-agents-data"
import { EventRows } from "./EventRows"
import { agentEventRows, agentMetaParts, agentsViewState, agentTitle, runnerEventRows, showLease } from "./view-model"

const param = (v: string | string[] | undefined) => Array.isArray(v) ? v[0] ?? "" : v ?? ""

function FallbackLink(props: { role: string; count: number; onNative: () => void }) {
  const text = formatFallbackLink(props.count)
  const href = `#/settings?focus=fallbacks&role=${encodeURIComponent(props.role)}`
  return <a className="ag-link" data-fallback-link href={href} aria-label={`${props.role} fallbacks`} onClick={(e) => { e.preventDefault(); location.hash = href }}>{text}</a>
}

export function AgentsView() {
  const router = useRouter()
  const params = useLocalSearchParams()
  const { generation, status: instanceStatus } = useInstances()
  const data = useAgentsData()
  const offline = isOfflineStatus(instanceStatus)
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
  const focused = !!focusAgent
  const filteredAgents = focused ? data.agents.filter((a) => a.role === focusAgent) : data.agents
  const { active, idle } = partitionAgents(filteredAgents)
  const summary = data.summary
  const state = agentsViewState(data)
  const go = (role: string) => router.push({ pathname: "/activity", params: { q: role } })
  const metrics = [
    ["Running", summary.runningCount, summary.runningRoles.join(" · ") || "none", ""],
    ["Waiting for you", summary.waitingCount, summary.waitingRoles.join(" · ") || "none", summary.waitingCount > 0 ? "danger" : ""],
    ["Failed today", summary.failedToday ?? "n/a", summary.failureNote, (summary.failedToday ?? 0) > 0 ? "danger" : ""],
    ["Runner", summary.runnerOn ? "On" : "Off", summary.capText, summary.runnerOn ? "ok" : ""],
  ] as const
  return (
    <View {...{ dataSet: { agents: "1" } }}>
      <Page
        title={focusAgent ? `Agents · ${focusAgent}` : "Agents"}
        subtitle={focusAgent ? "One role, live" : "Who is working, waiting, or idle"}
        width="wide"
        actions={focusAgent ? <Button size="sm" variant="ghost" onPress={() => router.setParams({ agent: "" })}>Show all</Button> : null}
      >
        <div className="ag-stack">
          {state === "error" ? (
            offline
              ? ((q) => <EmptyState title={q.title} body={q.body} />)(offlinePageCopy({ hasLoaded: false }))
              : <ErrorState title="Agents unavailable" message={data.error ?? ""} onRetry={data.refresh} testID="agents-error" />
          ) : null}
          {state === "loading" ? (
            <div className="ag-stack" {...{ dataSet: { agentsLoading: "1" } }}>
              <div className="ag-metrics">{[0, 1, 2, 3].map((i) => <div key={i} className="ag-metric"><SkeletonCard lines={1} /></div>)}</div>
              <SkeletonList rows={3} />
            </div>
          ) : null}
          {state === "ready" ? (
            <>
              {data.error && !offline ? <p className="ag-danger" role="alert">{data.error}</p> : null}
              <div className="ag-metrics">
                {metrics.map(([label, value, note, tone]) => (
                  <div key={label} className="ag-metric"><Card padding="compact">
                    <p className="ag-muted">{label}</p>
                    <p className="ag-metric-v" data-tone={tone || undefined}>{String(value)}</p>
                    {note ? <p className="ag-muted">{note}</p> : null}
                  </Card></div>
                ))}
              </div>
              {focused && !filteredAgents.length ? <EmptyState title={`No ${focusAgent} agent`} body="This role is not configured on this board." action={<Button size="sm" variant="secondary" onPress={() => router.setParams({ agent: "" })}>Show all agents</Button>} /> : null}
              {active.map((agent) => <AgentCard key={agent.role} seed={data.avatarSeed} agent={agent} now={now} count={data.fallbacks ? data.fallbacks[agent.role] ?? 0 : null} until={resolveOverrideUntil(data.overrides, agent.role)} onActivity={() => go(agent.role)} onFallback={() => router.push({ pathname: "/settings", params: { focus: "fallbacks", role: agent.role } })} onCard={() => agent.card?.id && openCard(agent.card.id)} onLog={() => agent.session ? openSession(agent.session) : go(agent.role)} />)}
              {idle.length ? (
                <Card>
                  {focused ? null : <p className="ag-sec">Not running</p>}
                  {idle.map((agent) => {
                    const until = resolveOverrideUntil(data.overrides, agent.role)
                    const ago = agent.lastEventAt ? formatAgentElapsed(Math.max(0, now - Date.parse(agent.lastEventAt))) : ""
                    const sub = [ago ? `last run ${ago} ago` : "", until ? `until ${untilClock(until)}` : ""].filter(Boolean).join(" · ")
                    const openFallback = () => router.push({ pathname: "/settings", params: { focus: "fallbacks", role: agent.role } })
                    return (
                      <div key={agent.role} className="ag-idle-row">
                        <AgentAvatar seed={data.avatarSeed} agent={agent.role} size={32} />
                        <button type="button" className="ag-idle-main" aria-label={`Open ${agent.role} activity`} onClick={() => go(agent.role)}>
                          <span>{[agent.role, agent.why].filter(Boolean).join(" — ")}</span>
                          {sub ? <span className="ag-muted">{sub}</span> : null}
                        </button>
                        {data.fallbacks ? <FallbackLink role={agent.role} count={data.fallbacks[agent.role] ?? 0} onNative={openFallback} /> : null}
                      </div>
                    )
                  })}
                </Card>
              ) : null}
              <Card>
                <p className="ag-sec">Runner events</p>
                <EventRows rows={runnerEventRows(data.runnerEvents)} empty="No runner events." />
              </Card>
            </>
          ) : null}
        </div>
      </Page>
      <CardDetailSheet cardId={cardId} onClose={() => openCard(null)} onOpen={openCard} />
      <SessionLogSheet sessionId={sessionId} onClose={() => openSession(null)} />
    </View>
  )
}

function AgentCard(props: { seed: string; agent: LiveAgent; now: number; count: number | null; until: string | null; onActivity: () => void; onFallback: () => void; onCard: () => void; onLog: () => void }) {
  const { agent, now, count, until } = props
  const lease = formatLeaseView(agent.startedAt, agent.lease?.expiresAt, now)
  const elapsed = agent.state === "running" && agent.startedAt ? formatAgentElapsed(Math.max(0, now - Date.parse(agent.startedAt))) : ""
  const tone = agent.state === "running" ? "ok" : isWaiting(agent) ? "warn" : agent.state === "stopped" ? "danger" : "neutral"
  const meta = agentMetaParts(agent, until ? `until ${untilClock(until)}` : "", elapsed)
  return (
    <Card>
      <div className="ag-card">
        <div className="ag-head">
          <AgentAvatar seed={props.seed} agent={agent.role} size={36} />
          <div className="ag-head-main">
            <p className="ag-title">{agentTitle(agent)}</p>
            <div className="ag-meta">
              <Pill tone={tone}>{agentStateLabel(agent)}</Pill>
              {meta.length ? <span className="ag-muted">{meta.join(" · ")}</span> : null}
            </div>
          </div>
        </div>
        {showLease(lease) ? (
          <div className="ag-lease">
            <div className="ag-lease-bar"><div className="ag-lease-fill" data-warn={lease.warn ? "" : undefined} style={{ width: `${Math.round(lease.ratio * 100)}%` }} /></div>
            <span className={lease.warn ? "ag-warn ag-muted" : "ag-muted"}>{lease.left}</span>
          </div>
        ) : null}
        {agent.why ? <p>{agent.why}</p> : null}
        <EventRows rows={agentEventRows(agent)} />
        <div className="ag-acts">
          <Button size="sm" variant="secondary" onPress={props.onLog}>View log</Button>
          {agent.card?.id ? <Button size="sm" variant="secondary" onPress={props.onCard}>Open card</Button> : null}
          <button type="button" className="ag-link" aria-label={`Open ${agent.role} activity`} onClick={props.onActivity}>Open activity</button>
          {count !== null ? <span className="ag-fall"><FallbackLink role={agent.role} count={count} onNative={props.onFallback} /></span> : null}
        </div>
      </div>
    </Card>
  )
}
