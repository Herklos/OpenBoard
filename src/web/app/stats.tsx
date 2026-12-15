import { useEffect, useState } from "preact/hooks"
import { formatCost, formatTokenCount } from "../../text.ts"
import { duration, kpiCards, kpiCycle, kpiSpend, kpiTokens, occupancyTitle, throughputTitle, timeHeld, timeMerge, timeTitle, timeWorking, timeYou, usageByModel } from "../text.ts"
import { connected, getJson, revision } from "./data.ts"
import { cycleReason, medianMs, shownStat, timeEmpty, tokenHeadline, usageName, usagePartial } from "./present.ts"
import { Segmented } from "./ui/segmented.tsx"

type UsageRow = Record<string, unknown>
type View = {
  window?: { since?: string; until?: string } | string
  tasks?: { totalMs?: unknown }[]
  chart?: { days?: number[]; timeMs?: { working?: number; you?: number; merge?: number; held?: number }; occupancy?: number[]; maxParallel?: number }
  held?: unknown
  requeued?: unknown
  usage?: { byModel?: Record<string, UsageRow> } | string
}

function amount(value: unknown): string {
  if (typeof value === "number") return formatTokenCount(value)
  return shownStat(value).text
}

function money(value: unknown): { text: string; reason?: string } {
  if (typeof value === "number") return { text: formatCost(value) }
  return shownStat(value)
}

function readSince(): "7d" | "30d" {
  return new URLSearchParams(location.hash.replace(/^#/, "")).get("since") === "30d" ? "30d" : "7d"
}

export function StatsScreen() {
  const [since, setSince] = useState<"7d" | "30d">(readSince())
  const [view, setView] = useState<View>({})
  const live = connected.value
  const tick = revision.value
  useEffect(() => {
    const onHash = () => setSince(readSince())
    window.addEventListener("hashchange", onHash)
    return () => window.removeEventListener("hashchange", onHash)
  }, [])
  useEffect(() => {
    if (!live) return
    let stop = false
    void getJson(`/api/view/stats?since=${since}`).then((body) => { if (!stop) setView(body as View) }).catch(() => { if (!stop) setView({}) })
    return () => { stop = true }
  }, [since, live, tick])
  const setRange = (id: string) => {
    const params = new URLSearchParams(location.hash.replace(/^#/, ""))
    params.set("screen", "stats")
    params.set("since", id)
    location.hash = `#${params.toString()}`
  }
  const days = Array.isArray(view.chart?.days) ? view.chart.days : []
  const cards = days.length ? days.reduce((sum, count) => sum + (Number(count) || 0), 0) : (view.tasks?.length ?? 0)
  const totals = (view.tasks ?? []).map((task) => task.totalMs)
  const cycle = medianMs(totals)
  const cycleNote = cycle === undefined ? (cycleReason(totals) ?? "no finished tasks") : undefined
  const usage = view.usage && typeof view.usage === "object" ? view.usage : undefined
  const models = Object.entries(usage?.byModel ?? {})
  const tokenStat = tokenHeadline(view.usage)
  const costValues = models.map(([, row]) => row.cost).filter((value): value is number => typeof value === "number")
  const spend = !usage ? shownStat(view.usage) : costValues.length === models.length && models.length ? { text: formatCost(costValues.reduce((sum, value) => sum + value, 0)) } : { text: "n/a", reason: "no pricing" }
  const partial = models.some(([, row]) => usagePartial(row))
  const peak = Math.max(1, ...days)
  const time = view.chart?.timeMs ?? {}
  const parts = [
    [timeWorking, Number(time.working) || 0],
    [timeYou, Number(time.you) || 0],
    [timeMerge, Number(time.merge) || 0],
    [timeHeld, Number(time.held) || 0],
  ] as const
  const noTime = timeEmpty(parts.map((part) => part[1]))
  const occ = Array.isArray(view.chart?.occupancy) ? view.chart.occupancy : []
  const occMax = Math.max(1, ...occ.map((value) => Number(value) || 0))
  const maxCost = Math.max(0, ...costValues)
  const requeued = shownStat(view.requeued)
  const held = shownStat(view.held)
  return (
    <section>
      <header class="page-head">
        <h1 data-screen-name>Stats</h1>
        <Segmented label="Stats range" value={since} options={[{ id: "7d", label: "7 days" }, { id: "30d", label: "30 days" }]} onChange={setRange} />
      </header>
      <div class="kpis">
        <p><span>{kpiCards}</span><strong>{cards}</strong></p>
        <p><span>{kpiCycle}</span><strong>{cycle === undefined ? "n/a" : duration(cycle)}</strong>{cycleNote ? <small>{cycleNote}</small> : null}</p>
        <p><span>{kpiTokens}</span><strong>{tokenStat.text}</strong>{tokenStat.reason ? <small>{tokenStat.reason}</small> : null}</p>
        <p><span>{kpiSpend}</span><strong>{spend.text}</strong>{spend.reason ? <small>{spend.reason}</small> : null}{partial ? <small>partial</small> : null}</p>
      </div>
      <div class="stats-grid">
        <section class="panel">
          <h2>{throughputTitle}</h2>
          {days.length === 0 ? <p class="empty">n/a</p> : <div class="daybars" aria-label="Cards per day">{days.map((count, index) => <span key={index} style={{ height: `${Math.max(4, Math.round((Number(count) || 0) / peak * 100))}%` }} title={String(count)} />)}</div>}
          <p>{requeued.text} requeued · {held.text} held</p>
        </section>
        <section class="panel">
          <h2>{timeTitle}</h2>
          {noTime ? <div class="stack" aria-hidden="true" /> : <div class="stack" aria-hidden="true">{parts.filter(([, value]) => value > 0).map(([label, value]) => <span key={label} style={{ flex: value }} title={label} />)}</div>}
          {noTime ? <p>no time recorded</p> : null}
          <ul class="time-rows">{parts.map(([label, value]) => <li key={label}><span>{label}</span><span>{noTime ? "n/a" : duration(value)}</span></li>)}</ul>
        </section>
        <section class="panel">
          <h2>{usageByModel}{partial ? " · partial" : ""}</h2>
          <table>
            <thead><tr><th>Model</th><th>Provider</th><th>Tokens</th><th>Cost</th><th>Share</th></tr></thead>
            <tbody>
              {models.map(([name, row]) => {
                const named = usageName(name)
                const cost = money(row.cost)
                const share = maxCost > 0 && typeof row.cost === "number" ? Math.round(row.cost / maxCost * 100) : 0
                return (
                  <tr key={name}>
                    <td>{named.model}</td>
                    <td>{named.provider === "not reported" ? named.provider : <span class="chip">{named.provider}</span>}</td>
                    <td>{amount(row.total)}</td>
                    <td>{cost.text}{cost.reason ? <small>{cost.reason}</small> : null}</td>
                    <td><span class="share"><span style={{ width: `${share}%` }} /></span></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>
        <section class="panel">
          <h2>{occupancyTitle}</h2>
          {occ.length === 0 ? <p class="empty">n/a</p> : <div class="occ" aria-label="Occupancy">{occ.map((count, index) => <span key={index} style={{ opacity: 0.25 + (Number(count) || 0) / occMax * 0.75 }} title={String(count)} />)}</div>}
          <p>Max parallel {shownStat(view.chart?.maxParallel).text}</p>
        </section>
      </div>
    </section>
  )
}
