import { useEffect, useRef, useState } from "react"
import { Platform, Text, TextInput, View } from "react-native"
import type { ContextPayload } from "@openboard/api"
import { useInstances } from "../instances/context"
import { useTheme } from "../theme"
import {
  STAGES, LIMITS, contextEditPayload, contextFooter, contextProblemsOf, countLabel, fieldsMatch, overLimitMessage, textOf,
  type ContextExtra, type ContextFields,
} from "./context-model"

const EMPTY: ContextFields = { pitch: "", stage: "", focus: "", guidance: "" }

function readField(id: string, fallback: string): string {
  if (Platform.OS !== "web") return fallback
  const node = document.getElementById(id)
  if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) return node.value
  return fallback
}

export function PitchEditor({ context, writeMode, onSaved }: {
  context: (ContextPayload & ContextExtra) | null
  writeMode: boolean
  onSaved?: (next: ContextPayload & ContextExtra) => void
}) {
  const { theme } = useTheme()
  const { client } = useInstances()
  const [fields, setFields] = useState<ContextFields>(EMPTY)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [receipt, setReceipt] = useState("")
  const [now, setNow] = useState(Date.now())
  const sent = useRef<ContextFields | null>(null)
  const version = useRef(0)
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans }
  const fieldStyle = {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.control,
    padding: theme.space[2],
    color: theme.colors.ink,
    fontFamily: theme.fonts.sans,
    width: "100%" as const,
  }

  useEffect(() => {
    const timer = Platform.OS === "web" ? window.setInterval(() => setNow(Date.now()), 30_000) : 0
    return () => { if (timer) window.clearInterval(timer) }
  }, [])

  useEffect(() => {
    if (!context) return
    const next = {
      pitch: textOf(context.pitch),
      stage: textOf(context.stage),
      focus: textOf(context.focus),
      guidance: textOf(context.guidance),
    }
    version.current = context.version ?? 0
    if (!sent.current) setFields(next)
    setLoaded(true)
    if (sent.current && fieldsMatch(context, sent.current)) {
      sent.current = null
      setSaving(false)
      setFields(next)
    }
  }, [context])

  const problems = contextProblemsOf(fields)
  const serverEmpty = !textOf(context?.pitch) && !textOf(context?.stage) && !textOf(context?.focus) && !textOf(context?.guidance)
  const set = (key: keyof ContextFields) => (value: string) => {
    setFields((prev) => ({ ...prev, [key]: value }))
    setError("")
    setReceipt("")
  }

  const save = async () => {
    if (!writeMode || !loaded || saving) return
    if (problems.length) {
      if (Platform.OS === "web") document.getElementById(problems[0]!)?.focus()
      return
    }
    const next = {
      pitch: readField("pitch", fields.pitch).trim(),
      stage: fields.stage,
      focus: readField("focus", fields.focus).trim(),
      guidance: readField("guidance", fields.guidance),
    }
    setFields(next)
    if (contextProblemsOf(next).length) return
    setSaving(true)
    setError("")
    sent.current = next
    try {
      const result = await client.postAction(contextEditPayload(version.current, next))
      if (result.status !== 200 && result.status !== 202) {
        sent.current = null
        setSaving(false)
        setError(result.sentence || result.outcome || "Could not save")
        return
      }
      const clock = new Date()
      setReceipt(`Saved · ${String(clock.getHours()).padStart(2, "0")}:${String(clock.getMinutes()).padStart(2, "0")}`)
      window.setTimeout(() => setReceipt(""), 4000)
      const started = Date.now()
      while (Date.now() - started < 12_000) {
        const fresh = await client.getContext() as ContextPayload & ContextExtra
        if (fieldsMatch(fresh, next)) {
          sent.current = null
          setSaving(false)
          version.current = fresh.version ?? version.current
          setFields({
            pitch: textOf(fresh.pitch),
            stage: textOf(fresh.stage),
            focus: textOf(fresh.focus),
            guidance: textOf(fresh.guidance),
          })
          onSaved?.(fresh)
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      setError("Save is still waiting on the server")
      setSaving(false)
      sent.current = null
    } catch (reason) {
      sent.current = null
      setSaving(false)
      setError(reason instanceof Error ? reason.message : "Could not save")
    }
  }

  const invalid = problems.length > 0
  const footer = error || (loaded ? contextFooter({ problems: problems.length, saving, empty: serverEmpty, savedAt: context?.updatedAt ?? null, now }) : "Loading…")

  if (Platform.OS !== "web") {
    return (
      <View style={{ gap: theme.space[2] }}>
        {(["pitch", "focus", "guidance"] as const).map((id) => (
          <View key={id} style={{ gap: theme.space[1] }}>
            <Text style={{ ...ink, fontWeight: "700" }}>{DRAFT_LABEL(id)}</Text>
            {writeMode ? (
              <TextInput nativeID={id} accessibilityLabel={DRAFT_LABEL(id)} value={fields[id]} onChangeText={set(id)} multiline={id === "guidance"} style={fieldStyle} />
            ) : <Text style={ink}>{fields[id] || "—"}</Text>}
          </View>
        ))}
        <Text style={{ ...ink, fontWeight: "700" }}>Stage</Text>
        <Text style={ink}>{fields.stage || "—"}</Text>
      </View>
    )
  }

  const shown = (value: string) => value || "Not set"
  return (
    <div className="card context-form">
      <header className="card-head"><h2 id="context-title">Product context</h2></header>
      {writeMode ? (
        <Field id="pitch" label="Pitch" value={fields.pitch} limit={LIMITS.pitch} disabled={!loaded} onChange={set("pitch")} />
      ) : (
        <p><span className="field-line"><strong>Pitch</strong><span className="count">{countLabel(fields.pitch.length, LIMITS.pitch)}</span></span>{shown(fields.pitch)}</p>
      )}
      <div className="field">
        <span>Stage</span>
        {writeMode ? (
          <div className="segmented" role="group" aria-label="Stage">
            {STAGES.map((id) => (
              <button key={id} type="button" aria-pressed={fields.stage === id} disabled={!loaded} onClick={() => set("stage")(id)}>{id}</button>
            ))}
          </div>
        ) : fields.stage ? <span className="pill pill-accent">{fields.stage}</span> : <span>Not set</span>}
      </div>
      {writeMode ? (
        <Field id="focus" label="Current focus" value={fields.focus} limit={LIMITS.focus} disabled={!loaded} onChange={set("focus")} />
      ) : (
        <p><span className="field-line"><strong>Current focus</strong><span className="count">{countLabel(fields.focus.length, LIMITS.focus)}</span></span>{shown(fields.focus)}</p>
      )}
      {writeMode ? (
        <Field id="guidance" label="Agent guidance" value={fields.guidance} limit={LIMITS.guidance} multiline disabled={!loaded} onChange={set("guidance")} />
      ) : (
        <p><span className="field-line"><strong>Agent guidance</strong><span className="count">{countLabel(fields.guidance.length, LIMITS.guidance)}</span></span>{shown(fields.guidance)}</p>
      )}
      {writeMode ? (
        <div className="context-foot">
          <p role={error ? "alert" : undefined} className={invalid ? "hot" : undefined}>{footer}</p>
          {receipt ? <span role="status" data-save-receipt>{receipt}</span> : null}
          <button type="button" aria-label="Save" disabled={!loaded || saving} onClick={() => { void save() }}>Save</button>
        </div>
      ) : null}
    </div>
  )
}

function DRAFT_LABEL(id: "pitch" | "focus" | "guidance"): string {
  return id === "pitch" ? "Pitch" : id === "focus" ? "Current focus" : "Agent guidance"
}

function Field(props: {
  id: "pitch" | "focus" | "guidance"
  label: string
  value: string
  limit: number
  multiline?: boolean
  disabled?: boolean
  onChange: (value: string) => void
}) {
  const over = props.value.length > props.limit
  const onChangeRef = useRef(props.onChange)
  onChangeRef.current = props.onChange
  // Native input listener so browser tests that set .value + dispatch Event("input") update React state.
  useEffect(() => {
    const node = document.getElementById(props.id)
    if (!(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement)) return
    const handle = () => onChangeRef.current(node.value)
    node.addEventListener("input", handle)
    return () => node.removeEventListener("input", handle)
  }, [props.id])
  const common = {
    id: props.id,
    "aria-label": props.label,
    "aria-invalid": over ? true : undefined,
    disabled: props.disabled,
    value: props.value,
    onInput: (event: { currentTarget: { value: string } }) => props.onChange(event.currentTarget.value),
    onChange: (event: { currentTarget: { value: string } }) => props.onChange(event.currentTarget.value),
  }
  return (
    <div className="field">
      <span className="field-line">
        <label htmlFor={props.id}>{props.label}</label>
        <span className={over ? "hot" : "count"}>{countLabel(props.value.length, props.limit)}</span>
      </span>
      {props.multiline ? <textarea {...common} rows={7} /> : <input {...common} />}
      {over ? <span className="hot" role="alert">{overLimitMessage(props.value.length, props.limit)}</span> : null}
    </div>
  )
}
