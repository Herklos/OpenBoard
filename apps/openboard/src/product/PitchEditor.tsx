import { useEffect, useRef, useState } from "react"
import { Platform, Text, TextInput, View } from "react-native"
import type { ContextPayload } from "@openboard/api"
import { useInstances } from "../instances/context"
import { useTheme } from "../theme"
import { STAGES, LIMITS, DRAFT_LABELS, contextEditPayload, contextFooter, contextProblemsOf, countLabel, fieldsMatch, overLimitMessage, textOf,
  type ContextExtra, type ContextFields,
} from "./context-model"
import { reconcilePitchLive } from "./pitch-model"

const EMPTY: ContextFields = { pitch: "", stage: "", focus: "", guidance: "" }
const IDS = ["pitch", "focus", "guidance"] as const
const FAIL = "Could not save"
type DraftId = (typeof IDS)[number]
type Ctx = ContextPayload & ContextExtra
const isField = (n: Element | null): n is HTMLInputElement | HTMLTextAreaElement =>
  n instanceof HTMLInputElement || n instanceof HTMLTextAreaElement

function readField(id: string, fallback: string): string { if (Platform.OS !== "web") return fallback
  const node = document.getElementById(id)
  return isField(node) ? node.value : fallback
}

const fromContext = (ctx: Ctx): ContextFields =>
  ({ pitch: textOf(ctx.pitch), stage: textOf(ctx.stage), focus: textOf(ctx.focus), guidance: textOf(ctx.guidance) })

export function PitchEditor({ context, writeMode, onSaved }: { context: Ctx | null
  writeMode: boolean
  onSaved?: (next: Ctx) => void
}) { const { theme } = useTheme()
  const { client } = useInstances()
  const [fields, setFields] = useState<ContextFields>(EMPTY)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [receipt, setReceipt] = useState("")
  const [now, setNow] = useState(Date.now)
  const sent = useRef<ContextFields | null>(null)
  const version = useRef(0)
  const synced = useRef<ContextFields>(EMPTY)
  const dirty = useRef(false)
  const saveId = useRef(0)
  const fieldsRef = useRef(fields)
  fieldsRef.current = fields
  const ink = { color: theme.colors.ink }
  const fieldStyle = { borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.radius.control,
    padding: theme.space[2], ...ink, width: "100%" as const,
  }

  useEffect(() => { const t = Platform.OS === "web" ? window.setInterval(() => setNow(Date.now()), 30_000) : 0
    return () => { if (t) window.clearInterval(t) }
  }, [])

  useEffect(() => { if (!context) return
    const next = fromContext(context)
    if (sent.current && fieldsMatch(context, sent.current)) {
      const keep = !fieldsMatch(fieldsRef.current, sent.current)
      version.current = context.version ?? version.current
      synced.current = next; sent.current = null; setSaving(false)
      if (!keep) { dirty.current = false; setFields(next) }
      setLoaded(true)
      return
    }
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
    if (problems.length) { if (Platform.OS === "web") document.getElementById(problems[0]!)?.focus()
      return
    }
    const next = { pitch: readField("pitch", fields.pitch).trim(),
      stage: fields.stage,
      focus: readField("focus", fields.focus).trim(),
      guidance: readField("guidance", fields.guidance),
    }
    setFields(next)
    if (contextProblemsOf(next).length) return
    const ticket = ++saveId.current
    setSaving(true); setError(""); setReceipt("")
    sent.current = next
    try { const result = await client.postAction(contextEditPayload(version.current, next))
      if (ticket !== saveId.current) return
      if (result.status !== 200 && result.status !== 202) { sent.current = null; setSaving(false)
        setError(result.sentence || result.outcome || FAIL)
        return
      }
      const c = new Date()
      setReceipt(`Saved · ${String(c.getHours()).padStart(2, "0")}:${String(c.getMinutes()).padStart(2, "0")}`)
      window.setTimeout(() => { if (!sent.current) setReceipt("") }, 3000)
      await new Promise((r) => setTimeout(r, 0))
      for (let t0 = Date.now(); Date.now() - t0 < 12_000;) {
        if (ticket !== saveId.current) return
        const fresh = await client.getContext() as Ctx
        if (ticket !== saveId.current) return
        if (fieldsMatch(fresh, next)) { const keep = !fieldsMatch(fieldsRef.current, next)
          version.current = fresh.version ?? version.current
          const landed = fromContext(fresh)
          synced.current = landed; sent.current = null; setSaving(false)
          if (!keep) { dirty.current = false; setFields(landed) }
          onSaved?.(fresh)
          return
        }
        await new Promise((r) => setTimeout(r, 200))
      }
      if (ticket !== saveId.current) return
      setError("Save is still waiting on the server"); setSaving(false); sent.current = null
    } catch (reason) {
      if (ticket !== saveId.current) return
      sent.current = null; setSaving(false)
      setError(reason instanceof Error ? reason.message : FAIL)
    }
  }

  const footer = error || (loaded ? contextFooter({ problems: problems.length, saving, empty: serverEmpty, savedAt: context?.updatedAt ?? null, now }) : "Loading…")
  const readLine = (id: DraftId) => (
    <p><span className="field-line"><strong>{DRAFT_LABELS[id]}</strong><span className="count">{countLabel(fields[id].length, LIMITS[id])}</span></span>{fields[id] || "Not set"}</p>
  )
  const edit = (id: DraftId, multiline?: boolean) =>
    writeMode ? <Field id={id} value={fields[id]} multiline={multiline} disabled={!loaded} onChange={set(id)} /> : readLine(id)

  if (Platform.OS !== "web") { const gap = theme.space
    return (
      <View style={{ gap: gap[2] }}>
        {IDS.map((id) => (
          <View key={id} style={{ gap: gap[1] }}>
            <Text style={{ ...ink, fontWeight: "700" }}>{DRAFT_LABELS[id]}</Text>
            {writeMode
              ? <TextInput nativeID={id} accessibilityLabel={DRAFT_LABELS[id]} value={fields[id]} onChangeText={set(id)} multiline={id === "guidance"} style={fieldStyle} />
              : <Text style={ink}>{fields[id] || "—"}</Text>}
          </View>
        ))}
        <Text style={{ ...ink, fontWeight: "700" }}>Stage</Text>
        <Text style={ink}>{fields.stage || "—"}</Text>
      </View>
    )
  }

  return (
    <div className="card context-form">
      <header className="card-head"><h2 id="context-title">Product context</h2></header>
      {edit("pitch")}
      <div className="field">
        <span>Stage</span>
        {writeMode ? (
          <div className="segmented" role="group" aria-label="Stage">
            {STAGES.map((id) => <button key={id} type="button" aria-pressed={fields.stage === id} disabled={!loaded} onClick={() => set("stage")(id)}>{id}</button>)}
          </div>
        ) : fields.stage ? <span className="pill pill-accent">{fields.stage}</span> : <span>Not set</span>}
      </div>
      {edit("focus")}
      {edit("guidance", true)}
      {writeMode ? (
        <div className="context-foot">
          <p role={error ? "alert" : undefined} className={problems.length ? "hot" : undefined}>{footer}</p>
          {receipt ? <span role="status" data-save-receipt>{receipt}</span> : null}
          <button type="button" aria-label="Save" disabled={!loaded || saving} onClick={() => { void save() }}>Save</button>
        </div>
      ) : null}
    </div>
  )
}

function Field({ id, value, multiline, disabled, onChange }: { id: DraftId; value: string; multiline?: boolean; disabled?: boolean; onChange: (value: string) => void
}) { const label = DRAFT_LABELS[id], limit = LIMITS[id], over = value.length > limit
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
      {multiline ? <textarea {...common} rows={7} /> : <input {...common} />}
      {over ? <span className="hot" role="alert">{overLimitMessage(value.length, limit)}</span> : null}
    </div>
  )
}
