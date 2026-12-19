import { useEffect, useState } from "preact/hooks"
import { Check, Copy } from "lucide-preact"
import { activityEvents, domains, go, home, liveAgents, needs, openId, panel, postAction, setup, setupHold, writeMode } from "./data.ts"
import { logHref, openLog } from "./log/open.ts"
import { noteDrawerOpener } from "./ui/drawer.tsx"

import { activityLines } from "../event-label.ts"
import { formatTokenCount } from "../../text.ts"
import { formatElapsed, handoffFresh, leaseView, pageDate, rememberHandoff, runningEmpty, spendText } from "./present.ts"
import { Card } from "./ui/card.tsx"
import { IdChip } from "./ui/id-chip.tsx"
import { generalContextHash, homePill, needSentences, setupCard } from "./model.ts"
import { readOnlyReason, setupReadOnlyNote } from "../text.ts"
import { Button } from "./ui/button.tsx"
import { Pill } from "./ui/pill.tsx"
import { AskBar } from "./ask-bar.tsx"

function useNow(): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  return now
}

function count(n: number) {
  return <span title={String(n)}>{formatTokenCount(n)}</span>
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

function openSpec() {
  try { sessionStorage.setItem("openboard-kind", "spec_row") } catch { /* private mode */ }
  panel.value = "new"
}

function SetupChecklist() {
  const [note, setNote] = useState<{ role: "status" | "alert"; text: string } | null>(null)
  const card = setupCard(setupHold.value ? { dismissed: true } : setup.value)
  const write = writeMode.value
  const dismiss = () => {
    if (!write) return
    void postAction({ action: "setup_dismiss" }).then((res) => {
      if (res.status === 202) {
        setupHold.value = true
        setNote({ role: "status", text: "Checklist dismissed" })
      } else setNote({ role: "alert", text: res.outcome || "Could not dismiss the checklist" })
    })
  }
  const copy = (command: string) => {
    void navigator.clipboard?.writeText(command)
    setNote({ role: "status", text: "Copied" })
  }
  return (
    <>
      {note ? <p role={note.role}>{note.text}</p> : null}
      {card.mode === "hidden" ? null : (
        <section class="card setup" data-setup={card.mode}>
          <header class="setup-head">
            <h2>Set up this board</h2>
            <span class="setup-count">{card.count} of 5</span>
            <Button label="Dismiss" class="setup-dismiss" disabled={!write} title={write ? "Dismiss" : readOnlyReason} onClick={dismiss} />
          </header>
          <div class="setup-bar" role="progressbar" aria-valuemin={0} aria-valuemax={5} aria-valuenow={card.count} aria-label={`${card.count} of 5`}>
            {card.rows.map((row) => <i class={row.done ? "on" : ""} key={row.id} />)}
          </div>
          {card.mode === "done" ? (
            <p class="callout callout-ok">
              <span class="callout-title"><Check size={16} aria-hidden="true" /><strong>All set</strong></span>
              <span>The board is ready: a domain, a focus, opencode, a first spec and a running runner.</span>
              <Button label="Close checklist" disabled={!write} title={write ? "Close checklist" : readOnlyReason} onClick={dismiss} />
            </p>
          ) : (
            <>
              <p class="setup-lead">Each step ticks itself when OpenBoard sees it done.</p>
              {card.rows.map((row) => (
                <div class="setup-row" data-setup-step={row.id} data-done={row.done ? "true" : "false"} key={row.id}>
                  <span class="setup-mark">{row.done ? <Check size={14} aria-hidden="true" /> : null}</span>
                  <span class="setup-copy"><b>{row.label}</b><span>{row.done ? "Done" : "Not done yet"}</span></span>
                  {row.done ? null : (
                    <span class="setup-how">
                      {row.command ? (
                        <span class="setup-cmd"><code>{row.command}</code><Button label={`Copy ${row.command}`} icon={Copy} iconOnly onClick={() => copy(row.command!)} /></span>
                      ) : row.link === "context" ? (
                        <a href={generalContextHash(domains.value.find((item) => item.name === "general")?.screens)} onClick={(event) => { event.preventDefault(); go(generalContextHash(domains.value.find((item) => item.name === "general")?.screens)) }}>Open Context</a>
                      ) : (
                        <a href="#screen=home" onClick={(event) => { event.preventDefault(); openSpec() }}>New spec</a>
                      )}
                    </span>
                  )}
                </div>
              ))}
            </>
          )}
          {write ? null : <p class="setup-note" data-setup-note>{setupReadOnlyNote}</p>}
        </section>
      )}
    </>
  )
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
  const openAgent = (agent: { session?: string; card?: { id?: string } }) => { if (agent.session) openLog(agent.session, agent.card?.id); else if (agent.card?.id) openId.value = agent.card.id }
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
      <p class="sub">{pageDate(new Date(now))}</p>
      <SetupChecklist />
      <AskBar />
      <a class="today" href="#/stats" onClick={(event) => { event.preventDefault(); go("#/stats") }}>
        <span class="jump"><span class="vh">Today, open Stats</span>Stats ›</span>
        <span data-metric="sessions"><b>{facts ? `${formatTokenCount(facts.sessions)} / ${formatTokenCount(facts.limit)}` : "n/a"}</b><span>Sessions</span><span class="meter"><i style={`width:${pct}%`} /></span></span>
        <span data-metric="done"><b>{facts ? count(facts.done) : "n/a"}</b><span>Cards done</span></span>
        <span data-metric="failed"><b class={facts && facts.failures > 0 ? "hot" : ""}>{facts ? count(facts.failures) : "n/a"}</b><span>Failed</span>{facts?.failureNote ? <span class="subline">{facts.failureNote}</span> : null}</span>
        <span data-metric="spend"><b class={spend.value === "n/a" || spend.value === "partial" ? "na" : ""}>{spend.value}</b><span>Spend</span><span class="subline" title={typeof facts?.tokens === "number" ? String(facts.tokens) : undefined}>{spend.sub}</span></span>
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
                  <a class="run-row" key={agent.role} href={agent.session ? logHref(agent.session, agent.card?.id) : agent.card?.id ? `#card=${encodeURIComponent(agent.card.id)}` : "#/"} onClick={(event) => { event.preventDefault(); noteDrawerOpener(event.currentTarget); openAgent(agent) }}>
                    <b>{agent.role}</b>
                    <span class="stack">{agent.card?.id ? <IdChip id={agent.card.id} /> : <span class="na">n/a</span>} <span>{agent.card?.title}</span>{last ? <span class="quiet">{last.verb}{last.target ? ` ${last.target}` : ""}</span> : null}</span>
                    <span class="stack">{agent.model ?? "n/a"}<span class="quiet">{agent.provider ?? ""}</span></span>
                    <span>{elapsed}</span>
                    <span class={lease.warn ? "lease warn" : "lease"}><span class="meter"><i style={`width:${Math.round(lease.ratio * 100)}%`} /></span><span>{lease.left}</span></span>
                  </a>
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
              {(needs.value.settled?.unacked ?? 0) > 0 ? <p class="quiet quiet-settled"><a href="#/needs" onClick={(event) => { event.preventDefault(); go("#/needs") }}>{needs.value.settled?.unacked} settled without you</a></p> : null}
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
          <a class="card home-activity" href="#/activity" onClick={(event) => { event.preventDefault(); go("#/activity") }}>
            <span class="jump"><span class="vh">Activity, open Activity</span>Activity ›</span>
            <ul data-timeline>
              {timeline.length ? timeline.map(({ line, index }) => (
                <li key={`${index}-${line}`}>{line}</li>
              )) : <li class="quiet">No events yet.</li>}
            </ul>
          </a>
        </div>
      </div>
    </div>
  )
}
