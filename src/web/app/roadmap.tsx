import { useEffect, useState } from "preact/hooks"
import { connected, getJson, go, revision } from "./data.ts"
import { readRoadQuery, withRoadQuery } from "./route.ts"

const STAGES = ["done", "review", "running", "ready", "needs_you", "draft"] as const
const LABEL: Record<string, string> = { done: "done", review: "review", running: "running", ready: "ready", needs_you: "needs you", draft: "draft" }
type Row = { id: string; title: string; released: boolean; stages: Record<string, number>; toGo: number }

export function RoadmapScreen() {
  const [rows, setRows] = useState<Row[]>([])
  const [query, setQuery] = useState(() => readRoadQuery(location.hash))
  const live = connected.value
  const tick = revision.value
  useEffect(() => {
    const sync = () => setQuery(readRoadQuery(location.hash))
    window.addEventListener("hashchange", sync)
    return () => window.removeEventListener("hashchange", sync)
  }, [])
  useEffect(() => {
    if (!live) return
    let stop = false
    void getJson("/api/view/roadmap").then((body) => {
      if (!stop) setRows((body as { releases?: Row[] }).releases ?? [])
    }).catch(() => { if (!stop) setRows([]) })
    return () => { stop = true }
  }, [live, tick])
  const visible = rows.filter((row) => query.released || !row.released)
  const picked = visible.some((row) => row.id === query.release) ? query.release : ""
  const shown = picked ? visible.filter((row) => row.id === picked) : visible
  const set = (release: string, released: boolean) => go(withRoadQuery(location.hash, release, released))
  return (
    <div class="road">
      <div class="road-tools">
        <button type="button" class="btn btn-ghost road-switch" data-show-released role="switch" aria-checked={query.released ? "true" : "false"} onClick={() => set(query.release, !query.released)}>
          Show released <span data-released-count>{rows.filter((row) => row.released).length}</span>
        </button>
      </div>
      <div class="road-pick" role="group" aria-label="Releases">
        <button type="button" class="btn btn-ghost" data-release-pick="all" aria-pressed={picked ? "false" : "true"} onClick={() => set("", query.released)}>All</button>
        {visible.map((row) => (
          <button type="button" class="btn btn-ghost" key={row.id} data-release-pick={row.id} aria-pressed={picked === row.id ? "true" : "false"} onClick={() => set(row.id, query.released)}>
            {row.title} {row.toGo} to go
          </button>
        ))}
      </div>
      {shown.length === 0 ? <p class="empty">No releases</p> : shown.map((row) => {
        const text = STAGES.filter((id) => row.stages[id] > 0).map((id) => `${row.stages[id]} ${LABEL[id]}`).join(", ")
        return (
          <article class="card" key={row.id} data-release={row.id} data-release-title={row.title}>
            <header class="road-head"><h2>{row.title}</h2><p class="summary"><strong data-togo>{row.toGo} to go</strong></p></header>
            <div class="stagebar" role="img" aria-label={text || "No cards"}>
              {STAGES.map((id) => row.stages[id] > 0 ? <i key={id} class={`seg-${id}`} style={{ flexGrow: row.stages[id] }} /> : null)}
            </div>
            <p class="stage-legend" data-stage-legend>{text}</p>
          </article>
        )
      })}
    </div>
  )
}
