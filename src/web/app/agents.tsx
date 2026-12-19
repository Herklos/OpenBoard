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
import { Btn, Div, Spn } from "./log/dom.tsx"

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
    <Div data-agents>
      <h1 data-screen-name>Agents</h1>
      <p class="sub">Live. Updates as events arrive.</p>
      <Div class="metrics">
        <Card><Spn>Running</Spn><b>{running.length}</b><Spn class="quiet">{running.map((agent) => agent.role).join(" · ") || "none"}</Spn></Card>
        <Card><Spn>Waiting for you</Spn><b class={waiting.length ? "hot" : ""}>{waiting.length}</b><Spn class="quiet">{waiting.map((agent) => agent.role).join(" · ") || "none"}</Spn></Card>
        <Card><Spn>Failed today</Spn><b class={facts && facts.failures > 0 ? "hot" : ""}>{facts ? facts.failures : "n/a"}</b><Spn class="quiet">{facts?.failureNote || (facts ? "" : "not reported")}</Spn></Card>
        <Card><Spn>Runner</Spn><b class={on ? "ok" : ""}>{on ? "On" : "Off"}</b><Spn class={capText === "n/a" ? "na" : "quiet"}>{capText}</Spn></Card>
      </Div>
      {active.map((agent) => {
        const lease = leaseView(agent.startedAt, agent.lease?.expiresAt, now)
        const elapsed = agent.state === "running" && agent.startedAt ? formatElapsed(now - Date.parse(agent.startedAt)) : ""
        const last = agent.recentEvents?.at(-1)
        const until = overrideUntil(overrides, agent.role)
        return (
          <Card key={agent.role}>
            <article data-agent={agent.role} role="link" tabIndex={0} aria-label={`Open ${agent.role} activity`} onClick={() => openActivity(agent.role)} onKeyDown={(event) => activateAgent(agent.role, event)}>
              <header class="agent-head">
                <b>{agent.role}</b>
                <Pill kind={pillKind(agent)} />
                {agent.card?.id ? <IdChip id={agent.card.id} /> : null}
                <Spn>{agent.card?.title}</Spn>
                <Spn class="grow" />
                <Spn class="quiet">{agent.model ?? "n/a"} · {agent.provider ?? "n/a"}</Spn>
                {until ? <Spn class="pill pill-neutral">until {untilClock(until)}</Spn> : null}
                {elapsed ? <Spn>{elapsed}</Spn> : null}
                <Spn class={lease.warn ? "lease warn" : "lease"}>{lease.left === "no lease" ? <Spn>no lease</Spn> : <><Spn class="meter"><i style={`width:${Math.round(lease.ratio * 100)}%`} /></Spn><Spn>{lease.left}</Spn></>}</Spn>
              </header>
              <p data-why>{agent.why}</p>
              {agent.session ? <a class="linkish" href={logHref(agent.session, agent.card?.id)} onClick={(event) => { event.preventDefault(); event.stopPropagation(); noteDrawerOpener(event.currentTarget); openLog(agent.session!, agent.card?.id, event.currentTarget) }}>View log</a> : last ? <p class="quiet">Last event {last.verb}{last.target ? ` ${last.target}` : ""}</p> : null}
              <ul class="events">
                {(agent.recentEvents ?? []).slice(-4).map((event) => (
                  <li key={event.seq ?? event.t}>
                    <Spn class="quiet">{eventOffset(event, agent.startedAt)}</Spn>
                    <Spn>{event.verb}</Spn>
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
                <Btn tabIndex={0} aria-label={`Open ${agent.role} activity`} onClick={() => openActivity(agent.role)} onKeyDown={(event) => activateAgent(agent.role, event)}>
                  <b>{agent.role}</b>
                  <Spn data-why>{agent.why}</Spn>
                  <Spn class="quiet">{agent.lastEventAt ? `last run ${formatElapsed(now - Date.parse(agent.lastEventAt))} ago` : ""}</Spn>
                  {until ? <Spn class="pill pill-neutral">until {untilClock(until)}</Spn> : null}
                </Btn>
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
    </Div>
  )
}
