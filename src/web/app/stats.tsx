import { useEffect, useState } from "preact/hooks"
import { formatCost, formatTokenCount } from "../../text.ts"
import { duration, kpiCards, kpiCycle, kpiSpend, kpiTokens, occupancyTitle, throughputTitle, timeHeld, timeMerge, timeTitle, timeWorking, timeYou, usageByModel } from "../text.ts"
import { connected, getJson, go, revision } from "./data.ts"
import { formatHash, hashParams } from "./route.ts"
import { shownStat, statsTiles, timeEmpty, tokenHeadline, usageName, usagePartial } from "./present.ts"
import { Segmented } from "./ui/segmented.tsx"
import { AH, Div, Spn } from "./log/dom.tsx"

type UsageRow = Record<string, unknown>
type View = {
  window?: { since?: string; until?: string } | string
  finished?: { count?: number; medianMs?: unknown; byKind?: Record<string, number> }
  chart?: { days?: number[]; timeMs?: { working?: number; you?: number; merge?: number; held?: number }; occupancy?: number[]; maxParallel?: number }
  held?: unknown
  requeued?: unknown
  usage?: { byModel?: Record<string, UsageRow>; total?: UsageRow } | string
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
  return hashParams(location.hash).get("since") === "30d" ? "30d" : "7d"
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
    const params = hashParams(location.hash)
    params.delete("screen")
    params.set("since", id)
    const next = formatHash("/stats", params)
    if (location.hash !== next) location.hash = next
  }
  const days = Array.isArray(view.chart?.days) ? view.chart.days : []
  const tiles = statsTiles(view)
  const usage = view.usage && typeof view.usage === "object" ? view.usage : undefined
  const headline = tokenHeadline(view.usage)
  const tokenTitle = typeof usage?.total?.total === "number" ? String(usage.total.total) : headline.exact === undefined ? undefined : String(headline.exact)
  const tokenText = usage?.total ? tiles.tokens : headline.text
  const tokenNote = tiles.tokenNote ?? headline.reason
  const models = Object.entries(usage?.byModel ?? {})
  const costValues = models.map(([, row]) => row.cost).filter((value): value is number => typeof value === "number")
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
        <Div>
          <a class="back-home" href="#/" onClick={(event) => { event.preventDefault(); go("#/") }}>‹ Home</a>
          <h1 data-screen-name>Stats</h1>
          <p class="sub">Opened from Home</p>
        </Div>
        <Segmented label="Stats range" value={since} options={[{ id: "7d", label: "7 days" }, { id: "30d", label: "30 days" }]} onChange={setRange} />
      </header>
      <Div class="kpis">
        <p><Spn>{kpiCards}</Spn><strong title={tiles.cards}>{formatTokenCount(Number(tiles.cards) || 0)}</strong>{tiles.kinds ? <small>{tiles.kinds}</small> : null}</p>
        <p><Spn>{kpiCycle}</Spn><strong>{tiles.cycle}</strong>{tiles.cycleNote ? <small>{tiles.cycleNote}</small> : null}</p>
        <p><Spn>{kpiTokens}</Spn><strong title={tokenTitle}>{tokenText}</strong>{tokenNote ? <small>{tokenNote}</small> : null}</p>
        <p><Spn>{kpiSpend}</Spn><strong>{tiles.spend}</strong>{tiles.spendNote ? <small>{tiles.spendNote}</small> : null}{partial && !tiles.spendNote ? <small>partial</small> : null}</p>
      </Div>
      <Div class="stats-grid">
        <section class="panel">
          <h2>{throughputTitle}</h2>
          {days.length === 0 ? <p class="empty">n/a</p> : <Div class="daybars" aria-label="Cards per day">{days.map((count, index) => <Spn key={index} style={{ height: `${Math.max(4, Math.round((Number(count) || 0) / peak * 100))}%` }} title={String(count)} />)}</Div>}
          <p><Spn title={typeof view.requeued === "number" ? String(view.requeued) : undefined}>{requeued.text}</Spn> requeued · <Spn title={typeof view.held === "number" ? String(view.held) : undefined}>{held.text}</Spn> held</p>
        </section>
        <section class="panel">
          <h2>{timeTitle}</h2>
          {noTime ? <Div class="stack" {...AH} /> : <Div class="stack" {...AH}>{parts.filter(([, value]) => value > 0).map(([label, value]) => <Spn key={label} style={{ flex: value }} title={label} />)}</Div>}
          {noTime ? <p>no time recorded</p> : null}
          <ul class="time-rows">{parts.map(([label, value]) => <li key={label}><Spn>{label}</Spn><Spn>{noTime ? "n/a" : duration(value)}</Spn></li>)}</ul>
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
                    <td>{named.provider === "not reported" ? named.provider : <Spn class="chip">{named.provider}</Spn>}</td>
                    <td title={typeof row.total === "number" ? String(row.total) : undefined}>{amount(row.total)}</td>
                    <td>{cost.text}{cost.reason ? <small>{cost.reason}</small> : null}</td>
                    <td><Spn class="share"><Spn style={{ width: `${share}%` }} /></Spn></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>
        <section class="panel">
          <h2>{occupancyTitle}</h2>
          {occ.length === 0 ? <p class="empty">n/a</p> : <Div class="occ" aria-label="Occupancy">{occ.map((count, index) => <Spn key={index} style={{ opacity: 0.25 + (Number(count) || 0) / occMax * 0.75 }} title={String(count)} />)}</Div>}
          <p>Max parallel {shownStat(view.chart?.maxParallel).text}</p>
        </section>
      </Div>
    </section>
  )
}
