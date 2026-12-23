import { useEffect, useRef, useState } from "react"
import type { ContextPayload } from "@openboard/api"
import { waitForAction } from "../../board/card-model"
import { Button, Icon, Pill, SegmentedControl, SkeletonCard, type IconName } from "../../components/ui"
import { useTheme } from "../../theme"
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
  const { theme } = useTheme()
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
  const footer = error || (loaded ? contextFooter({ problems: problems.length, saving, empty: serverEmpty, savedAt: context?.updatedAt ?? null, now }) : "")
  const c = theme.colors, g = theme.space
  const readLine = (id: DraftId) => (
    <div style={{ display: "grid", gap: 4 }}>
      <span className="field-line" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <strong style={{ fontSize: theme.typography.meta.fontSize, color: c.ink2 }}>{DRAFT_LABELS[id]}</strong>
        <span className="count" style={{ fontSize: 12, color: c.ink3 }}>{countLabel(fields[id].length, LIMITS[id])}</span>
      </span>
      <p style={{ margin: 0, color: c.ink, fontSize: theme.typography.body.fontSize }}>{fields[id] || "Not set"}</p>
    </div>
  )
  const edit = (id: DraftId, multiline?: boolean) =>
    writeMode ? <PitchField id={id} value={fields[id]} multiline={multiline} disabled={!loaded} onChange={set(id)} /> : readLine(id)
  const scan = scanAction

  if (!loaded) {
    return (
      <div className="card context-form" style={{ padding: g[4], borderRadius: theme.radius.card, border: `1px solid ${c.border}`, background: c.surface1, display: "grid", gap: g[3] }}>
        <h2 id="context-title" style={{ margin: 0, fontSize: theme.typography.card.fontSize, fontWeight: 600, color: c.ink }}>Product context</h2>
        <SkeletonCard lines={4} />
      </div>
    )
  }

  return (
    <div className="card context-form" style={{ padding: g[4], borderRadius: theme.radius.card, border: `1px solid ${c.border}`, background: c.surface1, display: "grid", gap: g[4] }}>
      <header className="card-head" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: g[2], flexWrap: "wrap" }}>
        <h2 id="context-title" style={{ margin: 0, fontSize: theme.typography.card.fontSize, fontWeight: 600, color: c.ink }}>Product context</h2>
        {writeMode && scan ? (
          <div className="card-actions">
            <Button variant="secondary" size="sm" accessibilityLabel={scan.label} disabled={!loaded || scan.disabled} onPress={scan.onStart}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><Icon name={scan.icon} /><span>{scan.label}</span></span>
            </Button>
          </div>
        ) : null}
        <ScanStatus id="context-scan-status" text={scan?.status?.text} tone={scan?.status?.tone} onCancel={scan?.showCancel ? scan.onCancel : undefined} />
      </header>
      {edit("pitch")}
      <div className="field" style={{ display: "grid", gap: g[1] }}>
        <span style={{ fontSize: theme.typography.meta.fontSize, fontWeight: 600, color: c.ink2 }}>Stage</span>
        {writeMode ? (
          <div style={{ alignSelf: "flex-start" }}>
            <SegmentedControl
              accessibilityLabel="Stage"
              value={fields.stage}
              disabled={!loaded}
              onChange={(id: string) => set("stage")(id)}
              options={STAGES.map((id) => ({ value: id, label: id }))}
            />
          </div>
        ) : fields.stage ? <Pill tone="accent">{fields.stage}</Pill> : <span style={{ color: c.ink2 }}>Not set</span>}
      </div>
      {edit("focus")}
      {edit("guidance", true)}
      {writeMode ? (
        <div className="context-foot" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: g[3], flexWrap: "wrap", paddingTop: g[2], borderTop: `1px solid ${c.border}` }}>
          <p role={error ? "alert" : undefined} className={problems.length ? "hot" : undefined} style={{ margin: 0, fontSize: theme.typography.meta.fontSize, color: problems.length || error ? c.danger : c.ink2, flex: "1 1 180px" }}>{footer}</p>
          {receipt ? <span role="status" data-save-receipt style={{ fontSize: theme.typography.meta.fontSize, color: c.ok }}>{receipt}</span> : null}
          <Button size="sm" accessibilityLabel="Save" disabled={!loaded || saving} onPress={() => { void save() }}>Save</Button>
        </div>
      ) : null}
    </div>
  )
}

function PitchField({ id, value, multiline, disabled, onChange }: { id: DraftId; value: string; multiline?: boolean; disabled?: boolean; onChange: (value: string) => void
}) {
  const { theme } = useTheme()
  const c = theme.colors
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
  const inputStyle = {
    width: "100%",
    boxSizing: "border-box" as const,
    background: c.surface2,
    color: c.ink,
    border: `1px solid ${over ? c.danger : c.borderStrong}`,
    borderRadius: theme.radius.control,
    padding: multiline ? "10px 12px" : "0 12px",
    minHeight: multiline ? 120 : 38,
    fontSize: theme.typography.body.fontSize,
    fontFamily: "inherit",
    lineHeight: 1.5,
    resize: multiline ? ("vertical" as const) : undefined,
  }
  const common = { id, "aria-label": label, "aria-invalid": over || undefined, disabled, value, onInput: change, onChange: change, style: inputStyle }
  return (
    <div className="field" style={{ display: "grid", gap: theme.space[1] }}>
      <span className="field-line" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <label htmlFor={id} style={{ fontSize: theme.typography.meta.fontSize, fontWeight: 600, color: c.ink2 }}>{label}</label>
        <span className={over ? "hot" : "count"} style={{ fontSize: 12, fontFamily: theme.fonts.mono, color: over ? c.danger : c.ink3 }}>{countLabel(value.length, limit)}</span>
      </span>
      {multiline ? <textarea {...common} rows={5} /> : <input {...common} />}
      {over ? <span className="hot" role="alert" style={{ fontSize: 12, color: c.danger }}>{overLimitMessage(value.length, limit)}</span> : null}
    </div>
  )
}
