import { useEffect, useRef, useState } from "react"
import type { ContextNote, ContextPayload, ContextSuggestion, RuleItem } from "@openboard/api"
import { useLocalSearchParams } from "expo-router"
import { Dialog, Icon } from "../../components/ui"
import { ContextDraftPanels } from "../ContextDraft"
import { PitchEditor } from "./PitchEditor"
import { RulesPanel } from "../RulesPanel"
import { SuggestionRows } from "../SuggestionRows"
import { textOf, type ContextExtra, type ContextScan } from "../context-model"
import { useScanRequest } from "../use-scan-request"

function noteParam(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : Array.isArray(value) ? value[0] ?? "" : ""
}

export function ContextSection({ context, rules, ruleSuggestions, ruleRefused, rulesScan, rulesOtherBusy, writeMode, busyId, actionError, rowErrors, contextVersion, rulesVersion, rulesRev, onDecide, onDeleteNote, onSaved }: {
  context: (ContextPayload & ContextExtra) | null
  rules: RuleItem[]
  ruleSuggestions?: ContextSuggestion[]
  ruleRefused?: ContextSuggestion[]
  rulesScan?: ContextScan
  rulesOtherBusy?: boolean
  writeMode: boolean
  busyId?: string | null
  actionError?: string | null
  rowErrors?: Record<string, string>
  contextVersion: number
  rulesVersion: number
  rulesRev: string
  onDecide: (id: string, action: string, body?: Record<string, unknown>) => void | Promise<boolean>
  onDeleteNote?: (id: string) => void
  onSaved?: () => void
}) {
  const params = useLocalSearchParams<{ note?: string | string[] }>()
  const selected = noteParam(params.note)
  const [openId, setOpenId] = useState(selected)
  const [draftError, setDraftError] = useState("")
  const [pending, setPending] = useState<ContextNote | null>(null)
  const deleteOpener = useRef<HTMLButtonElement | null>(null)
  useEffect(() => { if (selected) setOpenId(selected) }, [selected])
  const pendingRows = (context?.suggestions ?? []).filter((row) => row.status === "pending" || row.status === "revising")
  const loaded = context !== null
  const empty = !textOf(context?.pitch) && !textOf(context?.stage) && !textOf(context?.focus) && !textOf(context?.guidance)
  const draft = context?.draft ?? null
  const stale = context?.stale && typeof context.stale.reason === "string" ? context.stale : null
  const scan = context?.scan ?? { state: "idle" }
  const otherBusy = context?.otherScanBusy === true || rulesOtherBusy === true
  const saved = () => onSaved?.()
  const req = useScanRequest({ target: "context", scan, otherBusy, write: writeMode, empty, onSaved: saved, onFail: setDraftError })
  const notes = context?.notes ?? []
  const busy = Boolean(busyId)
  const closeDelete = () => { const node = deleteOpener.current; setPending(null); queueMicrotask(() => node?.focus()) }
  const remove = () => { if (!pending) return; const id = pending.id; setPending(null); onDeleteNote?.(id) }
  const scanAction = {
    label: req.label, icon: req.icon, disabled: req.busy || otherBusy,
    status: req.status.text ? req.status : undefined,
    showCancel: req.showCancel, onStart: () => { setDraftError(""); req.start() }, onCancel: req.cancel,
  }

  return (
    <div data-context>
      {writeMode ? null : (
        <p className="callout context-banner" role="note">
          <span className="callout-title"><strong>Read-only link</strong></span>
          <span>Read-only link: this page was opened with --read-only.</span>
        </p>
      )}
      <ContextDraftPanels write={writeMode} empty={empty} loaded={loaded} stale={stale} draft={draft} scan={req.effective} pending={(req.busy || draft?.status === "generating") && draft?.status !== "ready"} onError={setDraftError} onSettled={saved} />
      {draftError ? <p role="alert">{draftError}</p> : null}
      <PitchEditor context={context} writeMode={writeMode} empty={empty} onSaved={saved} scanAction={scanAction} />
      <section className="card context-notes">
        <div className="note-head"><h2>Agent notes</h2><span className="count">{notes.length} of 5</span></div>
        {notes.length >= 5 ? <p className="callout callout-warn">5 of 5 notes. Agents are told to ask you to delete one before they write a new note.</p> : null}
        {notes.length === 0 ? <p className="empty">No agent notes yet.</p> : (
          <ul className="note-list">
            {notes.map((note) => {
              const open = openId === note.id
              return (
                <li className="note-row" key={note.id} data-note={note.id} data-open={open ? "1" : undefined}>
                  <Icon name="file-text" size={16} />
                  <div>
                    <strong>{note.title}</strong>
                    <div className="meta">{note.author} · {note.date}</div>
                    <p
                      className={open ? undefined : "clamp"}
                      role="button"
                      tabIndex={0}
                      aria-expanded={open ? "true" : "false"}
                      aria-label={`${open ? "Collapse" : "Expand"} note ${note.title}: ${note.text}`}
                      onClick={() => setOpenId(open ? "" : note.id)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault()
                          setOpenId(open ? "" : note.id)
                        }
                      }}
                    >{note.text}</p>
                  </div>
                  {writeMode ? (
                    <span data-note-delete={note.id}>
                      <button type="button" aria-label={`Delete note ${note.title}`} disabled={busy} onClick={(event) => { if (!busyId) { deleteOpener.current = event.currentTarget; event.currentTarget.focus(); setPending(note) } }}>Delete</button>
                    </span>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </section>
      <Dialog open={Boolean(pending)} onClose={closeDelete} title="Delete note?" className="dialog" focusSelector='[aria-label="Cancel"]'>
        <p>{pending ? `“${pending.title}” by ${pending.author}, ${pending.date}. Agents will no longer read it. This cannot be undone.` : ""}</p>
        <div className="dialog-actions">
          <button type="button" aria-label="Cancel" onClick={closeDelete}>Cancel</button>
          <button type="button" className="btn btn-danger" aria-label="Delete note" onClick={remove}>Delete note</button>
        </div>
      </Dialog>
      {actionError ? <p role="alert" className="hot">{actionError}</p> : null}
      <SuggestionRows mode="context" rows={pendingRows} refused={context?.refused ?? []} write={writeMode} busyId={busyId} version={contextVersion} errors={rowErrors} onAct={onDecide} />
      <SuggestionRows mode="rules" rows={ruleSuggestions ?? []} refused={ruleRefused ?? []} write={writeMode} busyId={busyId} version={rulesVersion} errors={rowErrors} onAct={onDecide} />
      <RulesPanel rules={rules} write={writeMode} rev={rulesRev} scan={rulesScan} otherBusy={rulesOtherBusy || req.busy} onSaved={saved} />
    </div>
  )
}
