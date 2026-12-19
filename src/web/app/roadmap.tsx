import { useEffect, useState } from "preact/hooks"
import { connected, getJson, go, revision } from "./data.ts"
import { readRoadQuery, withRoadQuery } from "./route.ts"
import { BT, Btn, Div, GHOST, Spn } from "./log/dom.tsx"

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
    <Div class="road">
      <Div class="road-tools">
        <Btn {...BT} class="btn btn-ghost road-switch" data-show-released role="switch" aria-checked={query.released ? "true" : "false"} onClick={() => set(query.release, !query.released)}>
          Show released <Spn data-released-count>{rows.filter((row) => row.released).length}</Spn>
        </Btn>
      </Div>
      <Div class="road-pick" role="group" aria-label="Releases">
        <Btn {...BT} class={GHOST} data-release-pick="all" aria-pressed={picked ? "false" : "true"} onClick={() => set("", query.released)}>All</Btn>
        {visible.map((row) => (
          <Btn {...BT} class={GHOST} key={row.id} data-release-pick={row.id} aria-pressed={picked === row.id ? "true" : "false"} onClick={() => set(row.id, query.released)}>
            {row.title} {row.toGo} to go
          </Btn>
        ))}
      </Div>
      {shown.length === 0 ? <p class="empty">No releases</p> : shown.map((row) => {
        const text = STAGES.filter((id) => row.stages[id] > 0).map((id) => `${row.stages[id]} ${LABEL[id]}`).join(", ")
        return (
          <article class="card" key={row.id} data-release={row.id} data-release-title={row.title}>
            <header class="road-head"><h2>{row.title}</h2><p class="summary"><strong data-togo>{row.toGo} to go</strong></p></header>
            <Div class="stagebar" role="img" aria-label={text || "No cards"}>
              {STAGES.map((id) => row.stages[id] > 0 ? <i key={id} class={`seg-${id}`} style={{ flexGrow: row.stages[id] }} /> : null)}
            </Div>
            <p class="stage-legend" data-stage-legend>{text}</p>
          </article>
        )
      })}
    </Div>
  )
}
