import { useEffect, useState } from "react"
import { useLocalSearchParams, useRouter } from "expo-router"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { useRouteCard } from "../components/use-route-card"
import { Card, EmptyState, ErrorState, Page, SegmentedControl, SkeletonCard } from "../components/ui"
import { isOfflineStatus, offlinePageCopy } from "../components/ui/feedback/offline"
import { useInstances } from "../instances/context"
import { formatDuration, normalizeStatsSince, type StatsSince } from "./model"
import { useStatsData } from "./use-product-data"

const WINDOWS = [{ value: "7d" as const, label: "7 days" }, { value: "30d" as const, label: "30 days" }]
const TIME = [["working", "Working"], ["you", "Waiting on you"], ["merge", "Merge"], ["held", "Held"]] as const

export function StatsView() {
  const router = useRouter()
  const params = useLocalSearchParams<{ since?: string }>()
  const paramSince = normalizeStatsSince(typeof params.since === "string" ? params.since : undefined)
  const [since, setSince] = useState<StatsSince>("7d")
  const { cardId, openCard } = useRouteCard("/stats", since === "7d" ? {} : { since })
  useEffect(() => { setSince(paramSince) }, [paramSince])
  const { status } = useInstances()
  const offline = isOfflineStatus(status)
  const data = useStatsData(since)
  const s = data.summary
  const peak = Math.max(1, s?.dayPeak ?? 1)
  const occMax = Math.max(1, ...(s?.occupancy ?? [0]))
  const models = s?.models ?? []
  const changeSince = (next: StatsSince) => {
    if (since === next) return
    setSince(next)
    router.push({ pathname: "/stats", params: { since: next } })
  }
  const tiles = [
    ["Cards finished", s ? String(s.cardsFinished) : "—", s?.kinds ?? ""],
    ["Cycle time", s?.cycleText ?? "—", ""],
    ["Tokens", s?.tokensText ?? "—", ""],
    ["Spend", s?.spendText ?? "—", ""],
  ] as const

  return (
    <div data-stats-page="">
      <Page title="Stats" width="wide" actions={<SegmentedControl accessibilityLabel="Stats range" value={since} onChange={changeSince} options={WINDOWS} />}>
        {!s && data.error ? (
          offline
            ? ((q) => <EmptyState title={q.title} body={q.body} />)(offlinePageCopy({ hasLoaded: false }))
            : <ErrorState message={data.error} onRetry={data.refresh} />
        ) : !s && data.loading ? (
          <div data-stats=""><div className="stats-stack"><SkeletonCard lines={2} /><SkeletonCard lines={3} /><SkeletonCard lines={3} /></div></div>
        ) : (
          <div data-stats="">
            {data.error && !offline ? <ErrorState message={data.error} onRetry={data.refresh} /> : null}
            <div className="stats-tiles">
              {tiles.map(([label, value, note]) => (
                <div key={label} className="stats-tile"><Card padding="compact">
                  <div className="stats-muted">{label}</div>
                  <div className="stats-tv">{value}</div>
                  {note ? <div className="stats-muted">{note}</div> : null}
                </Card></div>
              ))}
            </div>
            <Card>
              <div className="stats-stack">
                <div className="stats-head"><span className="stats-heading">Throughput</span><span className="stats-muted">{`${s?.requeuedText ?? "n/a"} requeued · ${s?.heldText ?? "n/a"} held`}</span></div>
                {(s?.days.length ?? 0) === 0 ? <div className="stats-muted">No completed cards in this window.</div> : (
                  <div className="stats-bars" aria-label="Cards per day">
                    {s?.days.map((n, i) => <span key={i} data-empty={n > 0 ? undefined : ""} style={{ height: Math.max(6, Math.round((n / peak) * 68)) }} />)}
                  </div>
                )}
              </div>
            </Card>
            <Card>
              <div className="stats-ssm">
                <div className="stats-heading">Time</div>
                {s?.noTime ? <div className="stats-muted">No time recorded in this window.</div> : null}
                {TIME.map(([key, label]) => (
                  <div key={key} className="stats-tr">
                    <span className="stats-muted">{label}</span>
                    <span className="stats-ink stats-mono stats-strong">{s?.noTime ? "n/a" : formatDuration(s?.time[key] ?? 0)}</span>
                  </div>
                ))}
              </div>
            </Card>
            <Card>
              <div className="stats-ssm">
                <div className="stats-heading">Usage by model</div>
                {!models.length ? <div className="stats-muted">No model usage recorded.</div> : (
                  <>
                    <div className="stats-mp">
                      {models.map((row) => (
                        <div key={row.name} className="stats-mph">
                          <div className="stats-tr" data-flat="">
                            <span className="stats-ink stats-strong">{row.model}</span>
                            <span className="stats-ink stats-mono stats-strong">{row.costText}</span>
                          </div>
                          <div className="stats-tr" data-flat="">
                            <span className="stats-muted">{row.provider}</span>
                            <span className="stats-muted stats-mono">{`${row.tokensText} · ${row.sharePct}%`}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="stats-md">
                      <div className="stats-cols">
                        {["Model", "Provider", "Tokens", "Cost", "Share"].map((label) => <span key={label} className="stats-muted stats-strong">{label}</span>)}
                      </div>
                      {models.map((row) => (
                        <div key={row.name} className="stats-dr">
                          <span className="stats-ink stats-medium">{row.model}</span>
                          <span className="stats-muted">{row.provider}</span>
                          <span className="stats-ink stats-mono">{row.tokensText}</span>
                          <span className="stats-ink stats-mono">{row.costText}</span>
                          <span className="stats-muted stats-mono">{`${row.sharePct}%`}</span>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </Card>
            <Card>
              <div className="stats-stack">
                <div className="stats-head"><span className="stats-heading">Occupancy</span><span className="stats-muted">{`Max parallel ${s?.maxParallelText ?? "n/a"}`}</span></div>
                {(s?.occupancy.length ?? 0) === 0 ? <div className="stats-muted">n/a</div> : (
                  <div className="stats-occ" aria-label="Occupancy">
                    {s?.occupancy.map((n, i) => <span key={i} data-empty={n > 0 ? undefined : ""} style={{ height: 6 + (n / occMax) * 24 }} />)}
                  </div>
                )}
              </div>
            </Card>
          </div>
        )}
      </Page>
      <CardDetailSheet cardId={cardId} onClose={() => openCard(null)} onOpen={openCard} />
    </div>
  )
}
