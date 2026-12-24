import { useEffect, useRef, useState } from "react"
import type { ContextPayload } from "@openboard/api"
import { waitForAction } from "../../board/card-model"
import { Button, Icon, Pill, SegmentedControl, SkeletonCard } from "../../components/ui"
import { domClass } from "../../web-attrs"
import { useInstances } from "../../instances/context"
import { STAGES, LIMITS, DRAFT_LABELS, contextEditPayload, contextFooter, contextProblemsOf, countLabel, fieldsMatch, overLimitMessage, textOf,
  type ContextExtra, type ContextFields,
} from "../context-model"
import { ScanStatus } from "../use-scan-request"

function reconcilePitchLive(state: { version: number; saved: string; draft: string; dirty: boolean; error: string | null }, remote: { version?: number; pitch?: string | null }) {
  const next = remote.version ?? 0
  const pitch = remote.pitch ?? ""
  if (next < state.version) return state
  if (state.dirty) {
    if (next > state.version) return { ...state, error: "Context changed since you loaded it." }
    return state
  }
  return { version: next, saved: pitch, draft: pitch, dirty: false, error: null }
}

const EMPTY: ContextFields = { pitch: "", stage: "", focus: "", guidance: "" }
const IDS = ["pitch", "focus", "guidance"] as const
const FAIL = "Could not save"
type DraftId = (typeof IDS)[number]
type Ctx = ContextPayload & ContextExtra
const isField = (n: Element | null): n is HTMLInputElement | HTMLTextAreaElement =>
  n instanceof HTMLInputElement || n instanceof HTMLTextAreaElement

function readField(id: string, fallback: string): string {
  const node = document.getElementById(id)
  return isField(node) ? node.value : fallback
}

const fromContext = (ctx: Ctx): ContextFields =>
  ({ pitch: textOf(ctx.pitch), stage: textOf(ctx.stage), focus: textOf(ctx.focus), guidance: textOf(ctx.guidance) })

export type PitchScanAction = {
  label: string
  icon: "sparkles" | "refresh" | "loader" | "rotate"
  disabled: boolean
  status?: { text: string; tone?: string }
  showCancel?: boolean
  onStart: () => void
  onCancel?: () => void
}

export function PitchEditor({ context, writeMode, onSaved, scanAction }: { context: Ctx | null
  writeMode: boolean
  empty?: boolean
  onSaved?: (next: Ctx) => void
  scanAction?: PitchScanAction
}) {
  const { client } = useInstances()
  const [fields, setFields] = useState<ContextFields>(EMPTY)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [receipt, setReceipt] = useState("")
  const [now, setNow] = useState(Date.now)
  const sent = useRef<ContextFields | null>(null)
  const pendingId = useRef<string | null>(null)
  const version = useRef(0)
  const synced = useRef<ContextFields>(EMPTY)
  const dirty = useRef(false)
  const saveId = useRef(0)
  const fieldsRef = useRef(fields)
  fieldsRef.current = fields

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(t)
  }, [])

  const land = (fresh: Ctx, next: ContextFields) => {
    const keep = !fieldsMatch(fieldsRef.current, next)
    version.current = fresh.version ?? version.current
    const landed = fromContext(fresh)
    synced.current = landed; sent.current = null; pendingId.current = null; setSaving(false)
    if (!keep) { dirty.current = false; setFields(landed) }
    onSaved?.(fresh)
    setError("")
    setReceipt(`Saved · ${new Date().toTimeString().slice(0, 5)}`)
  }

  useEffect(() => { if (!context) return
    if (!pendingId.current && sent.current && fieldsMatch(context, sent.current) && (context.version ?? 0) > version.current) {
      land(context, sent.current)
      setLoaded(true)
      return
    }
    if (pendingId.current) { setLoaded(true); return }
    const next = fromContext(context)
    const live = reconcilePitchLive({ version: version.current, saved: synced.current.pitch, draft: fieldsRef.current.pitch,
      dirty: dirty.current || Boolean(sent.current), error: null,
    }, { version: context.version ?? 0, pitch: next.pitch })
    version.current = live.version
    if (live.error) setError(live.error)
    if (!live.dirty) { synced.current = next; setFields(next) }
    setLoaded(true)
  }, [context])

  const problems = contextProblemsOf(fields)
  const serverEmpty = !textOf(context?.pitch) && !textOf(context?.stage) && !textOf(context?.focus) && !textOf(context?.guidance)
  const set = (key: keyof ContextFields) => (value: string) => { dirty.current = true
    setFields((prev) => ({ ...prev, [key]: value }))
    setError("")
    if (!sent.current) setReceipt("")
  }

  const save = async () => { if (!writeMode || !loaded || saving) return
    if (problems.length) { document.getElementById(problems[0]!)?.focus(); return }
    const next = { pitch: readField("pitch", fields.pitch).trim(),
      stage: fields.stage,
      focus: readField("focus", fields.focus).trim(),
      guidance: readField("guidance", fields.guidance),
    }
    setFields(next)
    if (contextProblemsOf(next).length) return
    const ticket = ++saveId.current
    setSaving(true); setError(""); setReceipt("")
    const sentVersion = version.current
    sent.current = next
    pendingId.current = null
    try { const result = await client.postAction(contextEditPayload(sentVersion, next))
      if (ticket !== saveId.current) return
      if (result.status !== 200 && result.status !== 202) { sent.current = null; pendingId.current = null; setSaving(false)
        setError(result.sentence || result.outcome || FAIL)
        return
      }
      if (result.requestId) {
        pendingId.current = result.requestId
        const o = await waitForAction(() => client.getInbox(), result.requestId)
        if (ticket !== saveId.current) return
        if (!o.ok && o.code !== "pending" && o.code !== "timeout") {
          sent.current = null; pendingId.current = null; setSaving(false); setError(o.reason || FAIL); return
        }
        if (!o.ok) {
          pendingId.current = null; setSaving(false)
          setError("Save is still waiting on the server"); return
        }
        const fresh = await client.getContext() as Ctx
        if (ticket !== saveId.current) return
        land(fresh, next)
        return
      }
      await new Promise((r) => setTimeout(r, 0))
      for (let t0 = Date.now(); Date.now() - t0 < 12_000;) {
        if (ticket !== saveId.current) return
        if (!sent.current) { setSaving(false); break }
        const fresh = await client.getContext() as Ctx
        if (ticket !== saveId.current) return
        const nextVersion = fresh.version ?? 0
        if (fieldsMatch(fresh, next) && nextVersion > sentVersion) {
          land(fresh, next); return
        }
        await new Promise((r) => setTimeout(r, 200))
      }
      if (ticket !== saveId.current) return
      if (!sent.current) { setReceipt(`Saved · ${new Date().toTimeString().slice(0, 5)}`); return }
      setError("Save is still waiting on the server"); setSaving(false); pendingId.current = null
    } catch (reason) {
      if (ticket !== saveId.current) return
      sent.current = null; pendingId.current = null; setSaving(false)
      setError(reason instanceof Error ? reason.message : FAIL)
    }
  }
  const footer = error || (loaded ? contextFooter({ problems: problems.length, saving, empty: serverEmpty, savedAt: context?.updatedAt ?? null, now }) : "Loading…")
  const readLine = (id: DraftId) => (
    <p><span className="field-line"><strong>{DRAFT_LABELS[id]}</strong><span className="count">{countLabel(fields[id].length, LIMITS[id])}</span></span>{fields[id] || "Not set"}</p>
  )
  const edit = (id: DraftId, multiline?: boolean) =>
    writeMode ? <PitchField id={id} value={fields[id]} multiline={multiline} disabled={!loaded} onChange={set(id)} /> : readLine(id)
  const scan = scanAction

  return (
    <div className="card context-form">
      <header className="card-head">
        <h2 id="context-title">Product context</h2>
        {writeMode && scan ? (
          <div className="card-actions" ref={(node) => domClass("btn btn-secondary btn-sm")(node?.querySelector("button, [role=button]"))}>
            <Button variant="secondary" size="sm" accessibilityLabel={scan.label} disabled={!loaded || scan.disabled} onPress={scan.onStart}>
              <Icon name={scan.icon} />{scan.label}
            </Button>
          </div>
        ) : null}
        <ScanStatus id="context-scan-status" text={scan?.status?.text} tone={scan?.status?.tone} onCancel={scan?.showCancel ? scan.onCancel : undefined} />
      </header>
      {!loaded ? <SkeletonCard lines={4} /> : null}
      {edit("pitch")}
      <div className="field">
        <span>Stage</span>
        {writeMode ? (
          <SegmentedControl
            accessibilityLabel="Stage"
            value={fields.stage}
            disabled={!loaded}
            onChange={(id: string) => set("stage")(id)}
            options={STAGES.map((id) => ({ value: id, label: id }))}
          />
        ) : fields.stage ? <Pill tone="accent">{fields.stage}</Pill> : <span>Not set</span>}
      </div>
      {edit("focus")}
      {edit("guidance", true)}
      {writeMode ? (
        <div className="context-foot">
          <p role={error ? "alert" : undefined} className={problems.length ? "hot" : undefined}>{footer}</p>
          {receipt ? <span role="status" data-save-receipt>{receipt}</span> : null}
          <Button size="sm" accessibilityLabel="Save" disabled={!loaded || saving} onPress={() => { void save() }}>Save</Button>
        </div>
      ) : null}
    </div>
  )
}

function PitchField({ id, value, multiline, disabled, onChange }: { id: DraftId; value: string; multiline?: boolean; disabled?: boolean; onChange: (value: string) => void
}) {
  const label = DRAFT_LABELS[id], limit = LIMITS[id], over = value.length > limit
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  useEffect(() => { const node = document.getElementById(id)
    if (!isField(node)) return
    const handle = () => onChangeRef.current(node.value)
    node.addEventListener("input", handle)
    return () => node.removeEventListener("input", handle)
  }, [id])
  const change = (e: { currentTarget: { value: string } }) => onChange(e.currentTarget.value)
  const common = { id, "aria-label": label, "aria-invalid": over || undefined, disabled, value, onInput: change, onChange: change }
  return (
    <div className="field">
      <span className="field-line">
        <label htmlFor={id}>{label}</label>
        <span className={over ? "hot" : "count"}>{countLabel(value.length, limit)}</span>
      </span>
      {multiline ? <textarea {...common} rows={5} /> : <input {...common} />}
      {over ? <span className="hot" role="alert">{overLimitMessage(value.length, limit)}</span> : null}
    </div>
  )
}
