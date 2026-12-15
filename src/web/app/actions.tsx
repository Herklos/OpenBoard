import { useRef, useState } from "preact/hooks"
import { postAction, writeMode } from "./data.ts"
import { cardActions, choosePayload, decidePayload, drawerFooterActions, groupApplies, readOnlyCommands, rejectError, specTarget, type NeedRow, type Seen } from "./model.ts"
import { composerReadOnly, replyLead } from "../text.ts"
import { Button } from "./ui/button.tsx"

function seenOf(item: NeedRow): Seen | null {
  const seen = item.seen
  if (!seen || typeof seen !== "object") return null
  const row = seen as { phase?: unknown; step?: unknown; pendingHash?: unknown }
  if (typeof row.phase !== "string" || typeof row.step !== "string" || typeof row.pendingHash !== "string") return null
  return { phase: row.phase, step: row.step, pendingHash: row.pendingHash }
}

export function ActionRow({ item, place }: { item: NeedRow; place?: "drawer" }) {
  const actions = place === "drawer" ? drawerFooterActions(item) : cardActions(item)
  const spec = place === "drawer" ? "" : specTarget(item)
  const [noteFor, setNoteFor] = useState("")
  const [note, setNote] = useState("")
  const [error, setError] = useState("")
  const noteRef = useRef<HTMLTextAreaElement>(null)
  if (!writeMode.value) {
    if (place === "drawer") {
      return (
        <div class="action-row" onClick={(event) => event.stopPropagation()}>
          <p class="meta">{composerReadOnly}</p>
          {actions.length ? <div class="actions">
            {actions.map((action) => (
              <Button label={action.label} detail={action.detail} variant={action.filled ? "accent" : "ghost"} disabled title={composerReadOnly} />
            ))}
          </div> : null}
        </div>
      )
    }
    const commands = readOnlyCommands(item)
    if (!commands.length && !actions.length && !spec) return null
    if (commands.length) {
      return (
        <div class="action-row" onClick={(event) => event.stopPropagation()}>
          <p class="meta">{replyLead}</p>
          {commands.map((command) => <code>{command}</code>)}
        </div>
      )
    }
    return (
      <div class="action-row" onClick={(event) => event.stopPropagation()}>
        <p class="meta">{replyLead}</p>
        <div class="actions">
          {actions.map((action) => (
            <Button label={action.label} detail={action.detail} variant={action.filled ? "accent" : "ghost"} disabled title={replyLead} />
          ))}
        </div>
      </div>
    )
  }
  if (!actions.length && !spec) return null
  const send = (action: { id: string; needsNote: boolean }) => {
    if (action.needsNote && noteFor !== action.id) { setNoteFor(action.id); setError(""); return }
    if (action.needsNote && action.id === "reject") {
      const problem = rejectError(note)
      if (problem) { setError(problem); noteRef.current?.focus(); return }
    }
    const applies = groupApplies(item)
    if (applies && !window.confirm(applies)) return
    const id = String(item.id ?? "")
    const seen = seenOf(item)
    const hash = typeof item.sameAsHash === "string" ? item.sameAsHash : seen?.pendingHash ?? ""
    const builtin = action.id === "approve" || action.id === "reject" || action.id === "requeue"
    const hasOptions = Array.isArray(item.options) && item.options.length > 0
    const payload = !hasOptions && builtin && seen
      ? decidePayload(action.id as "approve" | "reject" | "requeue", id, seen, note || undefined)
      : choosePayload(id, action.id, hash, note || undefined)
    void postAction(payload)
    setNoteFor("")
    setNote("")
  }
  return (
    <div class="action-row" onClick={(event) => event.stopPropagation()}>
      {noteFor ? (
        <label class="field">Note
          <textarea ref={noteRef} value={note} aria-label="Note" onInput={(event) => setNote(event.currentTarget.value)} />
        </label>
      ) : null}
      {error ? <p class="field-error" role="alert">{error}</p> : null}
      <div class="actions">
        {actions.map((action) => (
          <Button label={action.label} detail={action.detail} variant={action.filled ? "accent" : "ghost"} onClick={() => send(action)} />
        ))}
        {spec ? <a href={`#record=${encodeURIComponent(spec)}`} onClick={(event) => { event.preventDefault(); location.hash = `record=${encodeURIComponent(spec)}` }}>Open spec</a> : null}
      </div>
    </div>
  )
}
