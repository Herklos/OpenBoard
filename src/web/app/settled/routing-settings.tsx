import { h, type ComponentChildren } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { token, writeMode } from "../data.ts"
import { toast } from "../ui/toast.tsx"

type Mode = "planner_first" | "owner"
type Body = { version?: string; path?: string; values?: Record<string, unknown>; defaults?: Record<string, unknown> }

const el = (tag: string, props: Record<string, unknown> | null, ...kids: ComponentChildren[]) => h(tag, props, ...kids)
const ec = (tag: string, cls: string, ...kids: ComponentChildren[]) => h(tag, { class: cls }, ...kids)
const en = (tag: string, ...kids: ComponentChildren[]) => h(tag, null, ...kids)
const KEY = "routing.questions"
const TIME = "routing.timeout_minutes"
const SAVE = "Couldn't save. Try again"
const STALE = "Settings changed. Reload"
type Pending = { key: string; value: string | number }

function savedMode(next: Body): Mode | null {
  const value = next.values?.[KEY] ?? next.defaults?.[KEY]
  return value === "owner" || value === "planner_first" ? value : null
}

function headers(json = false) {
  const out = new Headers(json ? { "Content-Type": "application/json" } : undefined)
  if (token) out.set("Authorization", `Bearer ${token}`)
  return out
}

function savedMinutes(next: Body): string {
  const value = next.values?.[TIME] ?? next.defaults?.[TIME]
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? String(value) : "30"
}

export function RoutingSettings() {
  const [body, setBody] = useState<Body | null>(null)
  const [mode, setMode] = useState<Mode>("planner_first")
  const [mins, setMins] = useState("30")
  const [error, setError] = useState("")
  const [retry, setRetry] = useState<Pending | null>(null)
  const [saving, setSaving] = useState(false)
  const flight = useRef(false)
  const pending = useRef<Pending | null>(null)
  const bodyRef = useRef<Body | null>(null)
  const apply = (next: Body) => {
    bodyRef.current = next
    setBody(next)
    const value = savedMode(next)
    if (value) setMode(value)
    setMins(savedMinutes(next))
  }
  const load = async () => {
    const res = await fetch("/api/settings", { headers: headers() })
    if (!res.ok) return
    apply(await res.json() as Body)
  }
  useEffect(() => { void load().catch(() => {}) }, [])
  const commit = (key: string, value: string | number) => {
    const current = bodyRef.current
    if (!writeMode.value || !current?.version || !current.path) return
    const job = { key, value }
    if (flight.current) { pending.current = job; return }
    if (key === KEY && value === mode && !retry) return
    flight.current = true
    setSaving(true)
    setError("")
    setRetry(null)
    void fetch("/api/settings", { method: "PUT", headers: headers(true), body: JSON.stringify({ files: { [current.path]: current.version }, changes: [{ key, value }] }) }).then(async (res) => {
      const payload = await res.json().catch(() => null) as { files?: { version?: string }[]; error?: string } | null
      if (!res.ok) {
        setRetry(job)
        const stale = res.status === 409 || payload?.error === "settings_stale"
        setError(stale ? STALE : SAVE)
        if (stale) await load().catch(() => {})
        return
      }
      const version = payload?.files?.[0]?.version
      apply({ ...current, ...(version ? { version } : {}), values: { ...current.values, [key]: value } })
      toast(key === TIME ? `${value} minutes` : value === "planner_first" ? "Planner answers first." : "Every new question comes to you.")
    }).catch(() => { setRetry(job); setError(SAVE) }).finally(() => {
      flight.current = false
      setSaving(false)
      const next = pending.current
      pending.current = null
      if (next && (next.key !== key || next.value !== value)) commit(next.key, next.value)
    })
  }
  const saveMinutes = (event: Event) => {
    const value = Number((event.target as HTMLInputElement).value)
    if (!Number.isFinite(value) || value <= 0) { setError("Use a positive number."); return }
    commit(TIME, value)
  }
  if (!body) return null
  const choice = (value: Mode, title: ComponentChildren, copy: string, described: string) => ec("label", "opt",
    el("input", { type: "radio", name: KEY, value, checked: mode === value, "aria-describedby": described, onChange: () => commit(KEY, value) }),
    en("span", en("b", title), el("span", { id: described }, copy)),
  )
  return el("div", { "data-questions-settings": true },
    en("h2", "Questions"),
    el("fieldset", { class: "radio-set", disabled: saving || !writeMode.value },
      ec("legend", "vh", "Who answers first"),
      choice("planner_first", ["Planner first ", ec("span", "pill pill-neutral", "Default")], "Product calls come to you.", "q-plan"),
      choice("owner", "Always ask me", "Questions come to you.", "q-own"),
    ),
    ec("label", "opt",
      el("input", { type: "number", min: 0, step: "any", "data-timeout-minutes": true, "aria-label": "Planner timeout (minutes)", value: mins, disabled: saving || !writeMode.value, onInput: (event: Event) => setMins((event.currentTarget as HTMLInputElement).value), onBlur: saveMinutes }),
      en("b", "Planner timeout (minutes)"),
    ),
    writeMode.value ? null : ec("p", "meta", "Read-only board"),
    error ? el("p", { class: "q-err", role: "alert" },
      error,
      retry ? el("button", { type: "button", "data-settings-retry": true, onClick: () => commit(retry.key, retry.value) }, "Retry") : null,
      error.includes("Reload") ? el("button", { type: "button", "data-settings-reload": true, onClick: () => { void load().catch(() => {}) } }, "Reload") : null,
    ) : null,
  )
}
