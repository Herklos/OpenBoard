import { useEffect, useState } from "preact/hooks"
import { activityEvents, go, home, liveAgents, needs, openId } from "./data.ts"
import { UsageStop } from "./states.tsx"
import { activityLines } from "../event-label.ts"
import { formatElapsed, handoffFresh, leaseView, pageDate, rememberHandoff, runningEmpty, spendText } from "./present.ts"
import { Card } from "./ui/card.tsx"
import { IdChip } from "./ui/id-chip.tsx"
import { homePill, needSentences } from "./model.ts"
import { Pill } from "./ui/pill.tsx"

function useNow(): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  return now
}

function age(seconds?: number): string {
  if (seconds == null || !Number.isFinite(seconds)) return ""
  if (seconds < 3600) return `${Math.max(1, Math.floor(seconds / 60))}m`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`
  return `${Math.floor(seconds / 86400)}d`
}

function healthTone(tag: string): string {
  if (tag === "Unhealthy") return "danger"
  if (tag === "At risk") return "warn"
  return "ok"
}

export function HomeScreen() {
  const now = useNow()
  const view = home.value
  const facts = view.todayFacts
  const spend = facts ? spendText(facts) : { value: "n/a", sub: "not reported" }
  const limit = facts?.limit ?? 0
  const pct = facts && limit > 0 ? Math.max(0, Math.min(100, Math.round(facts.sessions / limit * 100))) : 0
  const running = liveAgents.value.filter((agent) => agent.state === "running")
  const handoff = view.latestHandoff
  const [seen, setSeen] = useState("")
  const fresh = Boolean(handoff && seen !== `${handoff.id}@${handoff.at}` && handoffFresh(handoff.id, handoff.at))
  const openHandoff = () => {
    if (!handoff) return
    rememberHandoff(handoff.id, handoff.at)
    setSeen(`${handoff.id}@${handoff.at}`)
    openId.value = handoff.id
  }
  const items = (needs.value.items ?? []).slice(0, 3)
  const timeline = activityLines(activityEvents.value.filter((row) => row.verb !== "runner_tool").slice(-5)).map((line, index) => ({ line, index }))
  return (
    <div data-home>
      <h1 data-screen-name>Home</h1>
      {needs.value.usageStop?.stopped ? <UsageStop stop={needs.value.usageStop} /> : null}
      <p class="sub">{pageDate(new Date(now))}</p>
      <a class="today" href="#screen=stats" onClick={(event) => { event.preventDefault(); go("#screen=stats") }}>
        <span data-metric="sessions"><b>{facts ? `${facts.sessions} / ${facts.limit}` : "n/a"}</b><span>Sessions</span><span class="meter" aria-hidden="true"><i style={`width:${pct}%`} /></span></span>
        <span data-metric="done"><b>{facts ? facts.done : "n/a"}</b><span>Cards done</span></span>
        <span data-metric="failed"><b class={facts && facts.failures > 0 ? "hot" : ""}>{facts ? facts.failures : "n/a"}</b><span>Failed</span>{facts?.failureNote ? <span class="subline">{facts.failureNote}</span> : null}</span>
        <span data-metric="spend"><b class={spend.value === "n/a" || spend.value === "partial" ? "na" : ""}>{spend.value}</b><span>Spend</span><span class="subline">{spend.sub}</span></span>
      </a>
      <div class="home-grid">
        <div>
          <Card>
            <header class="row-head"><h2>Running now</h2><a href="#screen=agents" onClick={(event) => { event.preventDefault(); go("#screen=agents") }}>Open Agents</a></header>
            <div class="run-table" data-running>
              <div class="run-head"><span>Agent</span><span>Card · last event</span><span>Model</span><span>Elapsed</span><span>Lease</span></div>
              {running.map((agent) => {
                const last = agent.recentEvents?.at(-1)
                const lease = leaseView(agent.startedAt, agent.lease?.expiresAt, now)
                const elapsed = agent.startedAt ? formatElapsed(now - Date.parse(agent.startedAt)) : "n/a"
                return (
                  <div class="run-row" key={agent.role}>
                    <b>{agent.role}</b>
                    <span class="stack">{agent.card?.id ? <IdChip id={agent.card.id} /> : <span class="na">n/a</span>} <span>{agent.card?.title}</span>{last ? <span class="quiet">{last.verb}{last.target ? ` ${last.target}` : ""}</span> : null}</span>
                    <span class="stack">{agent.model ?? "n/a"}<span class="quiet">{agent.provider ?? ""}</span></span>
                    <span>{elapsed}</span>
                    <span class={lease.warn ? "lease warn" : "lease"}><span class="meter"><i style={`width:${Math.round(lease.ratio * 100)}%`} /></span><span>{lease.left}</span></span>
                  </div>
                )
              })}
              {running.length ? null : <p class="quiet">{runningEmpty(liveAgents.value)}</p>}
            </div>
          </Card>
          <Card>
            <header class="row-head"><h2>Needs you</h2><a href="#screen=needs" onClick={(event) => { event.preventDefault(); go("#screen=needs") }}>Needs me</a></header>
            <div data-needs-you>
              {items.length ? (
                <ul class="need-list">
                  {items.map((item) => (
                    <li key={item.id}>
                      <a href={`#card=${encodeURIComponent(item.id ?? "")}`} data-home-need onClick={(event) => { event.preventDefault(); if (item.id) openId.value = item.id }}>
                        <span class="item-top">
                          {item.id ? <IdChip id={item.id} /> : null}
                          <Pill kind={homePill(item)} />
                          <span class="grow" />
                          <span class="quiet">{age(item.ageSeconds)}</span>
                        </span>
                        {needSentences(item).map((line, index) => index === 0 ? <b key={line}>{line}</b> : <span class="clamp" key={line}>{line}</span>)}
                        <span class="quiet">{[item.domain, item.submitter?.role || item.owner_role].filter(Boolean).join(" · ")}</span>
                      </a>
                    </li>
                  ))}
                </ul>
              ) : <p class="quiet">Nothing is waiting.</p>}
            </div>
          </Card>
          <Card>
            <h2>Next up</h2>
            <ol data-next>
              {(view.nextUp?.items ?? []).slice(0, 5).map((item) => (
                <li key={item.id}>
                  <button type="button" class="handoff" onClick={() => { openId.value = item.id }}>
                    <span class="item-top"><IdChip id={item.id} /><b>{item.title}</b></span>
                    <span class="clamp">{item.reason}</span>
                    {item.role ? <span class="quiet">{item.role}</span> : null}
                  </button>
                </li>
              ))}
              {view.nextUp?.items?.length ? null : <li class="quiet">Nothing queued.</li>}
            </ol>
          </Card>
        </div>
        <div>
          <Card>
            <header class="row-head"><h2>Board health</h2>{view.health ? <span data-health-tag class={`pill pill-${healthTone(view.health.tag)}`}>{view.health.tag}</span> : <span class="na">n/a</span>}</header>
            <div class="health-bar" data-health aria-hidden="true">{(view.health?.checks ?? []).map((check) => <i class={`seg seg-${check.state}`} key={check.id} />)}</div>
            <ul class="health-rows">
              {(view.health?.checks ?? []).map((check) => <li key={check.id}><i class={`dot dot-${check.state}`} /> <b>{check.label}</b> <span>{check.sentence}</span></li>)}
            </ul>
          </Card>
          <Card>
            <header class="row-head"><h2>Latest handoff</h2>{fresh ? <span data-handoff-new class="tag-new">New</span> : null}</header>
            {handoff ? (
              <button type="button" class="handoff" data-handoff onClick={openHandoff}>
                <span class="quiet">{handoff.role}</span>
                <span class="clamp">{handoff.text}</span>
              </button>
            ) : <p class="quiet">No handoff yet.</p>}
          </Card>
          <Card>
            <header class="row-head"><h2>Today</h2><a href="#screen=activity" onClick={(event) => { event.preventDefault(); go("#screen=activity") }}>Activity</a></header>
            <ul data-timeline>
              {timeline.length ? timeline.map(({ line, index }) => (
                <li key={`${index}-${line}`}>{line}</li>
              )) : <li class="quiet">No events yet.</li>}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  )
}
