import { useCallback, useEffect, useRef, useState } from "preact/hooks"
import { Bot, Clock, FileText, TriangleAlert, X } from "lucide-preact"
import { getJson, postAction, writeMode } from "./data.ts"
import type { ContextStale } from "./context/draft.tsx"
import { contextEditPayload, contextFooter, contextProblemsOf, countLabel, LIMITS, noteDateLabel, noteDeleteCopy, overLimitMessage, READ_ONLY_REASON, STAGES } from "./context-model.ts"
import { RulesSection } from "./rules.tsx"
import { SuggestionGroup } from "./suggestions/group.tsx"
import type { ScanView, Sug } from "./suggestions/model.ts"
import { useScan } from "./suggestions/scan-bar.tsx"
import { ActionButton } from "./ui/action-button.tsx"
import { actionRev, runner } from "./ui/use-action.tsx"
import { Button } from "./ui/button.tsx"
import { Dialog } from "./ui/dialog.tsx"
import { Segmented } from "./ui/segmented.tsx"
import { AH, Div, Spn } from "./log/dom.tsx"

type Note = { id: string; title: string; author: string; date: string; text: string }
type Payload = { version?: number; pitch?: string | null; stage?: string | null; focus?: string | null; guidance?: string | null; notes?: Note[]; suggestions?: Sug[]; refused?: Sug[]; scan?: ScanView; otherScanBusy?: boolean; updatedAt?: string | null; stale?: ContextStale }
type Fields = { pitch: string; stage: string; focus: string; guidance: string }

const EMPTY: Fields = { pitch: "", stage: "", focus: "", guidance: "" }
let seenVersion = 0

function textOf(value: string | null | undefined): string {
  return typeof value === "string" ? value : ""
}

function matches(body: Payload, sent: Fields): boolean {
  return textOf(body.pitch) === sent.pitch && textOf(body.stage) === sent.stage && textOf(body.focus) === sent.focus && textOf(body.guidance) === sent.guidance
}

function TextRow(props: {
  id: "pitch" | "focus" | "guidance"
  label: string
  value: string
  limit: number
  placeholder: string
  multiline?: boolean
  disabled?: boolean
  badge?: number
  inputRef: { current: HTMLInputElement | HTMLTextAreaElement | null }
  onChange: (value: string) => void
}) {
  const over = props.value.length > props.limit
  const field = { id: props.id, placeholder: props.placeholder, "aria-invalid": over ? "true" as const : undefined, disabled: props.disabled, value: props.value, onInput: (event: { currentTarget: { value: string } }) => props.onChange(event.currentTarget.value) }
  return (
    <Div class="field">
      <Spn class="field-line">
        <label for={props.id}>{props.label}</label>
        {props.badge ? <Spn class="pill pill-info">{props.badge}<Spn class="vh"> {props.badge === 1 ? "suggestion" : "suggestions"}</Spn></Spn> : null}
        <Spn class={over ? "hot" : "count"}>{countLabel(props.value.length, props.limit)}</Spn>
      </Spn>
      {props.multiline
        ? <textarea {...field} rows={7} ref={props.inputRef as { current: HTMLTextAreaElement | null }} />
        : <input {...field} ref={props.inputRef as { current: HTMLInputElement | null }} />}
      {over ? <Spn class="hot" role="alert">{overLimitMessage(props.value.length, props.limit)}</Spn> : null}
    </Div>
  )
}

export function ContextScreen() {
  actionRev.value
  const write = writeMode.value
  const saveView = runner.view("context", "context_edit")
  const [fields, setFields] = useState<Fields>(EMPTY)
  const [notes, setNotes] = useState<Note[]>([])
  const [updatedAt, setUpdatedAt] = useState<string | null>(null)
  const [serverEmpty, setServerEmpty] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [errorNext, setErrorNext] = useState("")
  const [stale, setStale] = useState<ContextStale>(null)
  const [pending, setPending] = useState<Note | null>(null)
  const [suggestions, setSuggestions] = useState<Sug[]>([])
  const [refused, setRefused] = useState<Sug[]>([])
  const [scan, setScan] = useState<ScanView>({ state: "idle" })
  const [otherScan, setOtherScan] = useState(false)
  const [version, setVersion] = useState(0)
  const [receipt, setReceipt] = useState("")
  const [now, setNow] = useState(Date.now())
  const sent = useRef<Fields | null>(null)
  const pullTimer = useRef(0)
  const opener = useRef<HTMLElement | null>(null)
  const pitchRef = useRef<HTMLInputElement>(null)
  const focusRef = useRef<HTMLInputElement>(null)
  const guidanceRef = useRef<HTMLTextAreaElement>(null)
  const apply = (body: Payload) => {
    const next = { pitch: textOf(body.pitch), stage: textOf(body.stage), focus: textOf(body.focus), guidance: textOf(body.guidance) }
    if (!sent.current) setFields(next)
    setNotes(Array.isArray(body.notes) ? body.notes : [])
    setSuggestions(Array.isArray(body.suggestions) ? body.suggestions : [])
    setRefused(Array.isArray(body.refused) ? body.refused : [])
    setScan(body.scan ?? { state: "idle" })
    setOtherScan(body.otherScanBusy === true)
    setVersion(body.version ?? 0)
    setUpdatedAt(body.updatedAt ?? null)
    seenVersion = body.version ?? 0
    setServerEmpty(!next.pitch && !next.stage && !next.focus && !next.guidance)
    setStale(body.stale && typeof body.stale.reason === "string" ? body.stale : null)
    setLoaded(true)
    if (sent.current && matches(body, sent.current)) { sent.current = null; setSaving(false); setFields(next) }
  }
  const pullSoon = () => {
    window.clearTimeout(pullTimer.current)
    const gaps = [500, 1000, 1500, 3000, 4000]
    let step = 0
    const run = () => {
      void getJson("/api/context").then((body) => apply(body as Payload)).catch(() => { /* keep trying */ })
      step += 1
      if (step < gaps.length) pullTimer.current = window.setTimeout(run, gaps[step])
    }
    pullTimer.current = window.setTimeout(run, gaps[0])
  }
  useEffect(() => {
    let stop = false
    const load = () => { void getJson("/api/context").then((body) => { if (!stop) apply(body as Payload) }).catch(() => { if (!stop) setError("Could not load context.") }) }
    load()
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => { stop = true; window.clearInterval(timer); window.clearTimeout(pullTimer.current) }
  }, [])
  const reloadSuggestions = useCallback(async () => {
    const body = await getJson("/api/context") as Payload
    apply(body)
    return body.suggestions ?? []
  }, [])
  const scanUi = useScan({ target: "context", empty: serverEmpty, write, scan, otherBusy: otherScan, onReload: reloadSuggestions })
  useEffect(() => {
    if (pending || !opener.current) return
    opener.current.focus()
    opener.current = null
  }, [pending])
  useEffect(() => {
    if (!saving || !sent.current) return
    let live = true
    const timer = window.setInterval(() => {
      void getJson("/api/context").then((body) => { if (live) apply(body as Payload) }).catch(() => { /* keep trying */ })
    }, 400)
    return () => { live = false; window.clearInterval(timer) }
  }, [saving])
  const problems = contextProblemsOf(fields)
  const set = (key: keyof Fields) => (value: string) => setFields((prev) => ({ ...prev, [key]: value }))
  const saveBody = () => {
    if (!write || !loaded) return null
    const bad = contextProblemsOf(fields)
    if (bad.length) {
      const node = bad[0] === "pitch" ? pitchRef.current : bad[0] === "focus" ? focusRef.current : guidanceRef.current
      node?.focus()
      return null
    }
    setError("")
    setErrorNext("")
    setSaving(true)
    sent.current = fields
    return contextEditPayload(seenVersion, fields)
  }
  useEffect(() => {
    if (saveView?.phase !== "error" && saveView?.phase !== "conflict") return
    sent.current = null
    setSaving(false)
    setError(saveView.error)
  }, [saveView?.phase, saveView?.error])
  const remove = (note: Note) => {
    if (!write) return
    setPending(null)
    setError("")
    setErrorNext("")
    void postAction({ action: "note_delete", id: note.id }).then((result) => {
      if (result.status !== 202) { setError(result.outcome || "Could not delete the note."); return }
      pullSoon()
    })
  }
  const shown = (value: string) => value || "Not set"
  return (
    <Div data-context>
      <h2>Context</h2>
      <p class="sub">General · read by every agent session</p>
      <Div class="context-stack">
      {write ? null : <p class="callout context-banner" role="note"><Spn class="callout-title"><TriangleAlert size={16} {...AH} /><strong>Read-only link</strong></Spn><Spn>{READ_ONLY_REASON}</Spn></p>}
      {write && loaded && serverEmpty ? <Div class="callout callout-accent context-banner"><Spn class="callout-title"><TriangleAlert size={16} {...AH} /><strong>No context yet</strong></Spn><Spn>Write a pitch, a stage and a focus so every agent starts from the same picture. Nothing is saved until you press Save.</Spn></Div> : null}
      {write && loaded && !serverEmpty && stale ? <Div class="callout context-banner" role="status"><Spn class="callout-title"><strong>Context may be out of date</strong></Spn><Spn>{stale.reason}</Spn></Div> : null}
      <Div class="context-layout">
        <SuggestionGroup mode="context" rows={suggestions} refused={refused} version={version} write={write} changedAt={updatedAt} approveAll reload={reloadSuggestions} />
        <section class="card context-form" aria-labelledby="context-title">
            <header class="card-head">
              <h2 id="context-title">Product context</h2>
              {write ? <Div class="card-actions">{scanUi.action}</Div> : null}
              {scanUi.status}
            </header>
            {write ? <TextRow id="pitch" label="Pitch" value={fields.pitch} limit={LIMITS.pitch} placeholder="One line: what it is and for whom" disabled={!loaded} badge={suggestions.filter((row) => row.ref === "pitch").length} inputRef={pitchRef} onChange={set("pitch")} /> : <p><Spn class="field-line"><strong>Pitch</strong><Spn class="count">{countLabel(fields.pitch.length, LIMITS.pitch)}</Spn></Spn>{shown(fields.pitch)}</p>}
            <Div class="field">
              <Spn>Stage{suggestions.some((row) => row.ref === "stage") ? <Spn class="pill pill-info">1<Spn class="vh"> suggestion</Spn></Spn> : null}</Spn>
              {write
                ? <Segmented label="Stage" value={fields.stage} options={STAGES.map((id) => ({ id, label: id }))} disabled={!loaded} onChange={set("stage")} />
                : fields.stage ? <Spn class="pill pill-accent">{fields.stage}</Spn> : <Spn>Not set</Spn>}
            </Div>
            {write ? <TextRow id="focus" label="Current focus" value={fields.focus} limit={LIMITS.focus} placeholder="The one goal right now" disabled={!loaded} badge={suggestions.filter((row) => row.ref === "focus").length} inputRef={focusRef} onChange={set("focus")} /> : <p><Spn class="field-line"><strong>Current focus</strong><Spn class="count">{countLabel(fields.focus.length, LIMITS.focus)}</Spn></Spn>{shown(fields.focus)}</p>}
            {write ? <TextRow id="guidance" label="Agent guidance" value={fields.guidance} limit={LIMITS.guidance} placeholder="Standing instructions every agent reads before planning" multiline disabled={!loaded} badge={suggestions.filter((row) => row.ref === "guidance").length} inputRef={guidanceRef} onChange={set("guidance")} /> : <p><Spn class="field-line"><strong>Agent guidance</strong><Spn class="count">{countLabel(fields.guidance.length, LIMITS.guidance)}</Spn></Spn>{shown(fields.guidance)}</p>}
            {write ? <Div class="context-foot">
              <p role={error ? "alert" : "status"} data-save-receipt class={problems.length ? "hot" : undefined}>{saving ? <Clock size={16} {...AH} /> : null}{receipt || error || (loaded ? contextFooter({ problems: problems.length, saving, empty: serverEmpty, savedAt: updatedAt, now }) : "Loading…")}{errorNext ? <> <code>{errorNext}</code></> : null}</p>
              <ActionButton cardId="context" action="context_edit" label="Save" variant={problems.length || !loaded ? "ghost" : "accent"} disabled={!loaded} title="Save" shortcut="save" before={saveBody} onDone={() => { const clock = new Date(); setReceipt(`Saved · ${String(clock.getHours()).padStart(2, "0")}:${String(clock.getMinutes()).padStart(2, "0")}`); window.setTimeout(() => setReceipt(""), 3000) }} />
            </Div> : null}
        </section>
        <Div class="context-side">
        <Div class="context-info">
          <p class="callout callout-accent"><Spn class="callout-title"><Bot size={16} {...AH} /><strong>Every agent reads this first</strong></Spn><Spn>Pitch, stage, focus, guidance and the notes are sent at the start of every agent session. Agents treat them as preferences; only you can edit them.</Spn></p>
        </Div>
        <section class="card context-notes">
            <Div class="note-head"><h2>Agent notes</h2><Spn class="count">{notes.length} of 5</Spn></Div>
            {notes.length >= 5 ? <p class="callout callout-warn">5 of 5 notes. Agents are told to ask you to delete one before they write a new note.</p> : null}
            {notes.length === 0 ? <p class="empty">No agent notes yet. Agents add notes about how the project works; you can delete them here.</p> : <ul class="note-list">
              {notes.map((note) => (
                <li class="note-row" key={note.id}>
                  <FileText size={16} {...AH} />
                  <Div>
                    <strong>{note.title}</strong>
                    <Div class="meta">{note.author} · {noteDateLabel(note.date)}</Div>
                    <p class="clamp">{note.text}</p>
                    {suggestions.some((row) => row.target === "note" && (row.ref === note.id || (row.ref === "note" && note.id === notes[0]?.id))) ? <Spn class="pill pill-info">Replaced if you approve</Spn> : null}
                  </Div>
                  {write ? <Button label={`Delete note ${note.title}`} icon={X} iconOnly onClick={(event) => { opener.current = event.currentTarget; setPending(note) }} /> : null}
                </li>
              ))}
            </ul>}
        </section>
        </Div>
      </Div>
      </Div>
      <RulesSection />
      {pending ? <Dialog title="Delete note?" bare width={440} onClose={() => setPending(null)}>
        <p>{noteDeleteCopy(pending)}</p>
        <Div class="dialog-actions">
          <Button label="Cancel" onClick={() => setPending(null)} />
          <Button label="Delete note" variant="danger" onClick={() => remove(pending)} />
        </Div>
      </Dialog> : null}
    </Div>
  )
}
