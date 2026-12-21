import { useEffect, useRef, useState } from "react"
import type { ContextNote, ContextPayload, ContextSuggestion, RuleItem } from "@openboard/api"
import { useLocalSearchParams } from "expo-router"
import { waitForAction } from "../../board/card-model"
import { Dialog, Icon } from "../../components/ui"
import { useInstances } from "../../instances/context"
import { ContextDraftPanels } from "../ContextDraft"
import { PitchEditor } from "./PitchEditor"
import { RulesPanel } from "../RulesPanel"
import { SuggestionRows } from "../SuggestionRows"
import { contextScanStatus, effectiveScanOf, textOf, type ContextExtra, type ContextScan } from "../context-model"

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
  const { client } = useInstances()
  const params = useLocalSearchParams<{ note?: string | string[] }>()
  const selected = noteParam(params.note)
  const [openId, setOpenId] = useState(selected)
  const [draftError, setDraftError] = useState("")
  const [asked, setAsked] = useState(false)
  const [scanErr, setScanErr] = useState("")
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
  const scanState = scan.state || "idle"
  useEffect(() => {
    if (scanState === "queued" || scanState === "running") {
      setAsked(false)
      setScanErr("")
    }
  }, [scanState])
  const effective = effectiveScanOf(scan, asked)
  const scanning = effective.state === "queued" || effective.state === "running"
  const scanPending = asked || scanning || draft?.status === "generating"
  const notes = context?.notes ?? []
  const busy = Boolean(busyId)
  const saved = () => onSaved?.()
  const closeDelete = () => { const node = deleteOpener.current; setPending(null); queueMicrotask(() => node?.focus()) }
  const remove = () => { if (!pending) return; const id = pending.id; setPending(null); onDeleteNote?.(id) }
  const failScan = (msg: string) => {
    setAsked(false)
    setScanErr(msg)
    setDraftError(msg)
  }
  const startScan = () => {
    if (!writeMode || scanning || otherBusy) return
    setScanErr("")
    setDraftError("")
    setAsked(true)
    void client.postAction({ action: "scan.start", target: "context" }).then(async (result) => {
      if (result.status !== 202) return failScan(result.outcome || "Couldn't generate.")
      saved()
      if (!result.requestId) { setAsked(false); return }
      const outcome = await waitForAction(() => client.getInbox(), result.requestId)
      if (outcome.ok) { setAsked(false); saved(); return }
      failScan(outcome.reason || "Couldn't generate.")
    }).catch((reason) => {
      failScan(reason instanceof Error ? reason.message : "Couldn't generate.")
    })
  }
  const scanLabel = scanning ? (effective.state === "queued" ? "Queued…" : "Generating…") : scanErr ? "Try again" : empty ? "Generate from the repo" : "Update from the repo"
  const scanIcon = scanning ? "loader" as const : scanErr ? "rotate" as const : empty ? "sparkles" as const : "refresh" as const
  const scanStatus = scanErr ? { text: scanErr, tone: "danger" } : contextScanStatus(effective, otherBusy)
  const scanAction = {
    label: scanLabel,
    icon: scanIcon,
    disabled: scanning || otherBusy,
    status: scanStatus.text ? scanStatus : undefined,
    onStart: startScan,
  }

  return (
    <div data-context>
      {writeMode ? null : (
        <p className="callout context-banner" role="note">
          <span className="callout-title"><strong>Read-only link</strong></span>
          <span>Read-only link: this page was opened with --read-only.</span>
        </p>
      )}
      <ContextDraftPanels write={writeMode} empty={empty} loaded={loaded} stale={stale} draft={draft} scan={effective} pending={scanPending && draft?.status !== "ready"} onError={setDraftError} onSettled={saved} />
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
                      aria-label={open ? `Collapse note ${note.title}` : `Expand note ${note.title}`}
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
      <RulesPanel rules={rules} write={writeMode} rev={rulesRev} scan={rulesScan} otherBusy={rulesOtherBusy || scanning} onSaved={saved} />
    </div>
  )
}
