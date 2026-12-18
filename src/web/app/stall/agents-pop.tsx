import { go } from "../data.ts"
import type { SessionRow } from "../states.ts"

export function AgentsPop({ title, detail, rows, all, pause, rejected, onPause, onClose }: {
  title: string
  detail: string
  rows: SessionRow[]
  all: string
  pause: string
  rejected: number
  onPause: () => void
  onClose: () => void
}) {
  const files = `${rejected} rejected inbox ${rejected === 1 ? "file" : "files"}`
  return (
    <div class="menu agents-pop" role="dialog" aria-label="Live sessions" data-agents-pop>
      <ul>
        <li><strong>{title}</strong>{detail ? ` ${detail}` : ""}</li>
        {rows.map((row) => <li key={`${row.role}-${row.card}`}>{row.role}{row.card ? ` · ${row.card}` : ""} {row.title} {row.elapsed}</li>)}
        {rows.length ? null : <li>No live sessions</li>}
        <li><a href="#/agents" onClick={(event) => { event.preventDefault(); onClose(); go("#/agents") }}>{all} ›</a></li>
        <li><button type="button" onClick={onPause}>{pause}</button></li>
      </ul>
      {rejected > 0 ? <p class="pop-foot">{files} · <a href="#/needs" onClick={(event) => { event.preventDefault(); onClose(); go("#/needs") }}>Show in Needs me</a></p> : null}
    </div>
  )
}
