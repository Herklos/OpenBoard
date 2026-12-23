import { useState } from "react"
import { Dialog, SkeletonList } from "../components/ui"
import { useViewport } from "../theme"
import { formatCostUsd, formatDurationMs, LEGACY_SESSION_NOTICE, parseSessionLogEntries, sessionGateNotice, type SessionLogEntry } from "./model"
import { useSessionLog } from "./use-activity-data"

const copyText = (text: string) => { void navigator.clipboard?.writeText(text) }
const blk = (label: string, text?: string) => text ? (
  <div className="blk" key={label}>
    <div className="bh">{label}<button type="button" className="copy" onClick={() => copyText(text)}>Copy</button></div>
    <pre>{text}</pre>
  </div>
) : null
const stepBits = (entry: Extract<SessionLogEntry, { kind: "step" }>) =>
  [`Step ${entry.n}`, entry.tokens?.input ? `${entry.tokens.input} in` : "", entry.tokens?.output ? `${entry.tokens.output} out` : "", typeof entry.cost === "number" ? formatCostUsd(entry.cost) : ""].filter(Boolean).join(" · ")

export function SessionLogSheet({ sessionId, onClose }: { sessionId: string | null; onClose: () => void }) {
  const { detailMode } = useViewport()
  const log = useSessionLog(sessionId)
  const [openFor, setOpenFor] = useState(sessionId)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  if (openFor !== sessionId) { setOpenFor(sessionId); setOpen({}) }
  const head = log.page?.head
  const entries = parseSessionLogEntries(log.lines)
  const meta = head ? [head.role, head.model, head.state, head.steps ? `${head.steps} steps` : "", typeof head.cost === "number" ? formatCostUsd(head.cost) : ""].filter(Boolean).join(" · ") : ""
  const notice = log.page ? sessionGateNotice(log.page.gates) : ""
  const toggle = (key: string) => setOpen((prev) => ({ ...prev, [key]: !prev[key] }))
  const render = (entry: SessionLogEntry) => {
    const key = `${entry.kind}:${entry.id}`, opened = open[key] === true
    if (entry.kind === "text") return <p key={key}>{entry.text}</p>
    if (entry.kind === "step") return <p key={key} className="ms">{stepBits(entry)}</p>
    if (entry.kind === "cap") return null
    if (entry.kind === "reasoning") {
      return (
        <div key={key}>
          <button type="button" className="tr" aria-expanded={opened ? "true" : "false"} onClick={() => toggle(key)}>{opened ? "Hide thinking" : "Thinking"}{typeof entry.ms === "number" ? ` · ${formatDurationMs(entry.ms)}` : ""}</button>
          {opened ? <div className="tb">{entry.text}</div> : null}
        </div>
      )
    }
    const command = entry.cmd || (entry.tool === "bash" ? entry.target : "") || ""
    return (
      <div key={key} className="tc" data-st={entry.status === "error" ? "error" : "done"}>
        <button type="button" className="tc-row" aria-expanded={opened ? "true" : "false"} onClick={() => toggle(key)}>{[entry.tool, command || entry.target, entry.input].filter(Boolean).join(" ")}{typeof entry.ms === "number" ? ` ${formatDurationMs(entry.ms)}` : ""}</button>
        {opened ? (
          <div className="pn">
            {blk("Command", command || undefined)}
            {blk("Input", entry.input)}
            {blk("Output", entry.output)}
            {blk("Diff", entry.diff)}
            {typeof entry.exit === "number" ? <p className="sln">exit {entry.exit}</p> : null}
            {entry.err ? <p className="er">{entry.err}</p> : null}
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <Dialog open={sessionId !== null} asSheet={detailMode === "sheet"} onClose={onClose} title={sessionId ? "Session log" : "Log"} testID="session-log">
      <div className="slg" style={{ maxHeight: 480, overflow: "auto" }}>
        {meta ? <p className="meta">{meta}</p> : null}
        {log.page?.readOnly ? <p className="meta">Thinking and tool output are hidden on read-only links.</p> : null}
        {log.page?.legacy ? <p className="meta">{LEGACY_SESSION_NOTICE}</p> : null}
        {notice ? <p className="meta">{notice}</p> : null}
        {log.status === "loading" ? <SkeletonList rows={5} /> : null}
        {log.status === "missing" ? <p>This log is no longer on the board.</p> : null}
        {log.error ? <p role="alert" className="hot">{log.error}</p> : null}
        {entries.map(render)}
        {log.page?.capped || entries.some((entry) => entry.kind === "cap") ? (
          <p className="meta">Log capped at 2 MB. Later tool calls are listed without output.</p>
        ) : null}
        <div className="row">
          <button type="button" className="btn btn-secondary btn-sm" disabled={log.loading || log.loadingMore} onClick={log.refresh}>Refresh</button>
          {log.more ? <button type="button" className="btn btn-ghost btn-sm" disabled={log.loading || log.loadingMore} onClick={log.loadMore}>Load more</button> : null}
        </div>
      </div>
    </Dialog>
  )
}
