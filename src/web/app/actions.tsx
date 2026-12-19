import { useRef, useState } from "preact/hooks"
import { openId, writeMode } from "./data.ts"
import { cardActions, choosePayload, decidePayload, drawerFooterActions, groupApplies, readOnlyCommands, rejectError, specTarget, type NeedRow, type Seen } from "./model.ts"
import { composerReadOnly, replyLead } from "../text.ts"
import { Button } from "./ui/button.tsx"
import { rowShortcut } from "./ui/action.ts"
import { ActionButton, ActionError } from "./ui/action-button.tsx"
import { Div } from "./log/dom.tsx"

function seenOf(item: NeedRow): Seen | null {
  const seen = item.seen
  if (!seen || typeof seen !== "object") return null
  const row = seen as { phase?: unknown; step?: unknown; pendingHash?: unknown }
  if (typeof row.phase !== "string" || typeof row.step !== "string" || typeof row.pendingHash !== "string") return null
  return { phase: row.phase, step: row.step, pendingHash: row.pendingHash }
}

export function ActionRow({ item, place, left = 0, onExit, retry, onDecide }: { item: NeedRow; place?: "drawer"; left?: number; onExit?: () => void; retry?: { id: string; label: string }; onDecide?: (id: "approve" | "reject") => void }) {
  const actions = place === "drawer" ? drawerFooterActions(item) : cardActions(item)
  const spec = place === "drawer" ? "" : specTarget(item)
  const [noteFor, setNoteFor] = useState("")
  const [note, setNote] = useState("")
  const [error, setError] = useState("")
  const [answered, setAnswered] = useState(false)
  const noteRef = useRef<HTMLTextAreaElement>(null)
  if (!writeMode.value) {
    if (place === "drawer") {
      return (
        <Div class="action-row" onClick={(event) => event.stopPropagation()}>
          <p class="meta" id="drawer-ro">{composerReadOnly}</p>
          {actions.length ? <Div class="actions">
            {actions.map((action) => (
              <Button label={retry?.id === action.id ? retry.label : action.label} detail={action.detail} variant={action.filled ? "accent" : "ghost"} disabled title={composerReadOnly} />
            ))}
          </Div> : null}
        </Div>
      )
    }
    const commands = readOnlyCommands(item)
    if (!commands.length && !actions.length && !spec) return null
    if (commands.length) {
      return (
        <Div class="action-row" onClick={(event) => event.stopPropagation()}>
          <p class="meta">{replyLead}</p>
          {commands.map((command) => <code>{command}</code>)}
        </Div>
      )
    }
    return (
      <Div class="action-row" onClick={(event) => event.stopPropagation()}>
        <p class="meta">{replyLead}</p>
        <Div class="actions">
          {actions.map((action) => (
            <Button label={action.label} detail={action.detail} variant={action.filled ? "accent" : "ghost"} disabled title={replyLead} />
          ))}
        </Div>
      </Div>
    )
  }
  if (!actions.length && !spec) return null
  const hasOptions = Array.isArray(item.options) && item.options.length > 0
  const send = (action: { id: string; needsNote: boolean }): Record<string, unknown> | null => {
    if (action.needsNote && noteFor !== action.id) { setNoteFor(action.id); setError(""); return null }
    if (action.needsNote && action.id === "reject") {
      const problem = rejectError(note)
      if (problem) { setError(problem); noteRef.current?.focus(); return null }
    }
    const applies = groupApplies(item)
    if (applies && !window.confirm(applies)) return null
    const id = String(item.id ?? "")
    const seen = seenOf(item)
    const hash = typeof item.sameAsHash === "string" ? item.sameAsHash : seen?.pendingHash ?? ""
    const builtin = action.id === "approve" || action.id === "reject" || action.id === "requeue"
    const payload = !hasOptions && builtin && seen
      ? decidePayload(action.id as "approve" | "reject" | "requeue", id, seen, note || undefined)
      : choosePayload(id, action.id, hash, note || undefined)
    setNoteFor("")
    setNote("")
    return payload
  }
  const version = typeof item.version === "number" ? item.version : undefined
  const id = String(item.id ?? "")
  if (answered) return <p data-answered>Answered</p>
  return (
    <Div class="action-row" onClick={(event) => event.stopPropagation()}>
      {noteFor ? (
        <label class="field">Note
          <textarea ref={noteRef} value={note} aria-label="Note" onInput={(event) => setNote(event.currentTarget.value)} />
        </label>
      ) : null}
      {error ? <p class="field-error" role="alert">{error}</p> : null}
      <Div class="actions">
        {actions.map((action) => (
          <ActionButton
            key={action.id}
            cardId={id}
            action={action.id}
            label={retry?.id === action.id ? retry.label : action.label}
            title={action.detail ?? action.label}
            variant={action.filled ? "accent" : "ghost"}
            baseVersion={version}
            left={left}
            shortcut={rowShortcut(action.id, hasOptions, Boolean(action.filled))}
            fresh={retry?.id === action.id}
            before={() => send(action)}
            onDone={() => { if (action.id === "approve" || action.id === "reject") onDecide?.(action.id); if (Array.isArray(item.options) && item.options.length) setAnswered(true) }}
            onExit={onExit}
          />
        ))}
        {spec ? <a href={`#record=${encodeURIComponent(spec)}`} onClick={(event) => { event.preventDefault(); openId.value = spec }}>Open spec</a> : null}
      </Div>
      <ActionError cardId={id} onReload={() => { openId.value = "" }} />
    </Div>
  )
}
