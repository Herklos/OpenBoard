import { useEffect, useState } from "preact/hooks"
import { activityEvents, agents, getJson, go, home, liveAgents, openId, runner, shellStatus, token } from "./data.ts"
import { fallbackCountsForRows, fallbackCountsFromSources, fallbackLinkText, overrideUntil, untilClock } from "./fallback/model.ts"
import { logHref, openLog } from "./log/open.ts"
import { noteDrawerOpener } from "./ui/drawer.tsx"
import { activityLines } from "../event-label.ts"
import { eventOffset, formatElapsed, isActive, leaseView, type LiveAgent } from "./present.ts"
import { Card } from "./ui/card.tsx"
import { IdChip } from "./ui/id-chip.tsx"
import { Pill } from "./ui/pill.tsx"

function useNow(): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  return now
}

function openActivity(role: string): void {
  go(`#/activity?q=${encodeURIComponent(role)}`)
}

function activateAgent(role: string, event: { key: string; preventDefault: () => void }): void {
  if (event.key !== "Enter" && event.key !== " ") return
  event.preventDefault()
  openActivity(role)
}

function useFallbackCounts(): Record<string, number> | null {
  const [counts, setCounts] = useState<Record<string, number> | null>(null)
  useEffect(() => {
    const headers = new Headers()
    if (token) headers.set("Authorization", `Bearer ${token}`)
    void Promise.all([
      getJson("/api/settings", { headers }) as Promise<{ values?: Record<string, unknown>; models?: Record<string, unknown> }>,
      getJson("/api/models", { headers }).then((body) => body as { roles?: Record<string, { providers?: string[] | null }> }).catch(() => null),
    ]).then(([settings, models]) => {
      setCounts(fallbackCountsFromSources(settings, models))
    }).catch(() => undefined)
  }, [])
  return fallbackCountsForRows(counts)
}

function FallbackLink({ role, count }: { role: string; count: number }) {
  const href = `#/settings?focus=fallbacks&role=${encodeURIComponent(role)}`
  const text = fallbackLinkText(count)
  return <a data-fallback-link href={href} aria-label={count > 0 ? `${count} fallback models for ${role}, edit in Settings` : `Add fallbacks for ${role}`} onClick={(event) => { event.preventDefault(); event.stopPropagation(); go(href) }} onKeyDown={(event) => event.stopPropagation()}>{text}</a>
}

function pillKind(agent: LiveAgent): string {
  if (agent.state === "running") return "running"
  if ((agent.why ?? "").startsWith("Waiting for you")) return "waiting"
  if (agent.state === "stopped") return "failed"
  return agent.state || "queued"
}

export function AgentsScreen() {
  const now = useNow()
  const fallbacks = useFallbackCounts()
  const overrides = shellStatus.value.overrides ?? []
  const rows = liveAgents.value
  const active = rows.filter((agent) => isActive(agent))
  const idle = rows.filter((agent) => !isActive(agent))
  const facts = home.value.todayFacts
  const waiting = rows.filter((agent) => (agent.why ?? "").startsWith("Waiting for you"))
  const running = rows.filter((agent) => agent.state === "running")
  const cap = agents.value.roles?.[0]
  const capText = cap?.dailyLimit != null ? `${cap.dailyLimit}-session cap · ${cap.startsToday ?? 0} used` : "n/a"
  const on = runner.value.state === "on"
  const runnerRows = activityLines(activityEvents.value.filter((row) => (row.verb ?? "").startsWith("runner_")).slice(-8))
  return (
    <div data-agents>
      <h1 data-screen-name>Agents</h1>
      <p class="sub">Live. Updates as events arrive.</p>
      <div class="metrics">
        <Card><span>Running</span><b>{running.length}</b><span class="quiet">{running.map((agent) => agent.role).join(" · ") || "none"}</span></Card>
        <Card><span>Waiting for you</span><b class={waiting.length ? "hot" : ""}>{waiting.length}</b><span class="quiet">{waiting.map((agent) => agent.role).join(" · ") || "none"}</span></Card>
        <Card><span>Failed today</span><b class={facts && facts.failures > 0 ? "hot" : ""}>{facts ? facts.failures : "n/a"}</b><span class="quiet">{facts?.failureNote || (facts ? "" : "not reported")}</span></Card>
        <Card><span>Runner</span><b class={on ? "ok" : ""}>{on ? "On" : "Off"}</b><span class={capText === "n/a" ? "na" : "quiet"}>{capText}</span></Card>
      </div>
      {active.map((agent) => {
        const lease = leaseView(agent.startedAt, agent.lease?.expiresAt, now)
        const elapsed = agent.state === "running" && agent.startedAt ? formatElapsed(now - Date.parse(agent.startedAt)) : ""
        const last = agent.recentEvents?.at(-1)
        const until = overrideUntil(overrides, agent.role)
        return (
          <Card key={agent.role}>
            <article data-agent={agent.role}>
              <a href={`#/activity?q=${encodeURIComponent(agent.role)}`} aria-label={`Open ${agent.role} activity`} onClick={(event) => { event.preventDefault(); openActivity(agent.role) }}>
              <header class="agent-head">
                <b>{agent.role}</b>
                <Pill kind={pillKind(agent)} />
                {agent.card?.id ? <IdChip id={agent.card.id} /> : null}
                <span>{agent.card?.title}</span>
                <span class="grow" />
                <span class="quiet">{agent.model ?? "n/a"} · {agent.provider ?? "n/a"}</span>
                {until ? <span class="pill pill-neutral">until {untilClock(until)}</span> : null}
                {elapsed ? <span>{elapsed}</span> : null}
                <span class={lease.warn ? "lease warn" : "lease"}>{lease.left === "no lease" ? <span>no lease</span> : <><span class="meter"><i style={`width:${Math.round(lease.ratio * 100)}%`} /></span><span>{lease.left}</span></>}</span>
              </header>
              <p data-why>{agent.why}</p>
              </a>
              {agent.session ? <a class="linkish" href={logHref(agent.session, agent.card?.id)} onClick={(event) => { event.preventDefault(); noteDrawerOpener(event.currentTarget); openLog(agent.session!, agent.card?.id, event.currentTarget) }}>View log</a> : last ? <p class="quiet">Last event {last.verb}{last.target ? ` ${last.target}` : ""}</p> : null}
              <ul class="events">
                {(agent.recentEvents ?? []).slice(-4).map((event) => (
                  <li key={event.seq ?? event.t}>
                    <span class="quiet">{eventOffset(event, agent.startedAt)}</span>
                    <span>{event.verb}</span>
                    {event.target ? <code>{event.target}</code> : null}
                  </li>
                ))}
              </ul>
              {agent.card?.id ? (
                <a href={`#record=${encodeURIComponent(agent.card.id)}`} onClick={(event) => { event.preventDefault(); event.stopPropagation(); openId.value = agent.card!.id! }} onKeyDown={(event) => event.stopPropagation()}>Open card timeline</a>
              ) : null}
            </article>
            {fallbacks ? <FallbackLink role={agent.role} count={fallbacks[agent.role] ?? 0} /> : null}
          </Card>
        )
      })}
      <Card>
        <h2>Not running</h2>
        <ul data-idle>
          {idle.map((agent) => {
            const until = overrideUntil(overrides, agent.role)
            return (
              <li key={agent.role} data-agent={agent.role}>
                <button tabIndex={0} aria-label={`Open ${agent.role} activity`} onClick={() => openActivity(agent.role)} onKeyDown={(event) => activateAgent(agent.role, event)}>
                  <b>{agent.role}</b>
                  <span data-why>{agent.why}</span>
                  <span class="quiet">{agent.lastEventAt ? `last run ${formatElapsed(now - Date.parse(agent.lastEventAt))} ago` : ""}</span>
                  {until ? <span class="pill pill-neutral">until {untilClock(until)}</span> : null}
                </button>
                {fallbacks ? <FallbackLink role={agent.role} count={fallbacks[agent.role] ?? 0} /> : null}
              </li>
            )
          })}
          {idle.length ? null : <li class="quiet">Every role is active.</li>}
        </ul>
      </Card>
      <Card>
        <h2>Runner events</h2>
        <ul data-runner-events>
          {runnerRows.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}
          {runnerRows.length ? null : <li class="quiet">No runner events.</li>}
        </ul>
      </Card>
    </div>
  )
}
