import { go } from "../data.ts"
import type { SessionRow } from "../states.ts"
import { runStallAction } from "./act.ts"
import { popBlock, rankBlockers } from "./copy.ts"
import type { StallBlocker } from "./types.ts"

export function AgentsPop({ title, detail, rows, all, pause, rejected, blockers = [], onPause, onClose }: {
  title: string
  detail: string
  rows: SessionRow[]
  all: string
  pause: string
  rejected: number
  blockers?: StallBlocker[]
  onPause: () => void
  onClose: () => void
}) {
  const files = `${rejected} rejected inbox ${rejected === 1 ? "file" : "files"}`
  const blocks = rankBlockers(blockers).map((row) => ({ row, ...popBlock(row) }))
  return (
    <div class="menu agents-pop" role="dialog" aria-label="Live sessions" data-agents-pop>
      <ul>
        <li><strong>{title}</strong>{detail ? ` ${detail}` : ""}</li>
      </ul>
      {blocks.map((block) => (
        <div class="pop-block" key={block.row.reason} data-blocker={block.row.reason}>
          <p>{block.text}</p>
          {block.primary ? <div class="pop-acts"><button type="button" class="btn" onClick={() => { void runStallAction(block.primary!.id, block.row, block.row.triggerCard?.id ?? ""); onClose() }}>{block.primary.label}</button></div> : null}
        </div>
      ))}
      <ul>
        {rows.map((row) => <li key={`${row.role}-${row.card}`}>{row.role}{row.card ? ` · ${row.card}` : ""} {row.title} {row.elapsed}</li>)}
        {rows.length ? null : <li>No live sessions</li>}
        <li><a href="#/agents" onClick={(event) => { event.preventDefault(); onClose(); go("#/agents") }}>{all} ›</a></li>
        <li><button type="button" onClick={onPause}>{pause}</button></li>
      </ul>
      {rejected > 0 ? <p class="pop-foot">{files} · <a href="#/needs" onClick={(event) => { event.preventDefault(); onClose(); go("#/needs") }}>Show in Needs me</a></p> : null}
    </div>
  )
}
