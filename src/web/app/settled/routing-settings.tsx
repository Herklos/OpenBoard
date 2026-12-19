import { useEffect, useState } from "preact/hooks"
import { needs, token, writeMode } from "../data.ts"
import { toast } from "../ui/toast.tsx"

type Body = { version?: string; path?: string; values?: Record<string, unknown>; defaults?: Record<string, unknown> }

export function RoutingSettings() {
  const [body, setBody] = useState<Body | null>(null)
  const [mode, setMode] = useState<"planner_first" | "owner">("planner_first")
  const [error, setError] = useState("")
  const stats = needs.value.settled?.stats
  const settled = stats?.settled ?? 0
  const overruled = stats?.overruled ?? 0
  const pct = settled > 0 ? Math.round((stats?.overruleRate ?? overruled / settled) * 100) : 0
  useEffect(() => {
    const headers = new Headers()
    if (token) headers.set("Authorization", `Bearer ${token}`)
    void fetch("/api/settings", { headers }).then(async (res) => {
      if (!res.ok) return
      const next = await res.json() as Body
      const value = next.values?.["routing.questions"] ?? next.defaults?.["routing.questions"]
      setBody(next)
      if (value === "owner" || value === "planner_first") setMode(value)
    }).catch(() => {})
  }, [])
  const save = (value: "planner_first" | "owner") => {
    if (!writeMode.value || !body?.version || !body.path) return
    setMode(value)
    setError("")
    const headers = new Headers({ "Content-Type": "application/json" })
    if (token) headers.set("Authorization", `Bearer ${token}`)
    void fetch("/api/settings", { method: "PUT", headers, body: JSON.stringify({ files: { [body.path]: body.version }, changes: [{ key: "routing.questions", value }] }) }).then(async (res) => {
      const payload = await res.json().catch(() => null) as { files?: { version?: string }[]; error?: string } | null
      if (!res.ok) {
        setError(res.status === 409 || payload?.error === "settings_stale" ? "Settings changed since you opened this. Reload" : "Couldn't save. Try again")
        return
      }
      const version = payload?.files?.[0]?.version
      if (version) setBody({ ...body, version, values: { ...body.values, "routing.questions": value } })
      toast(value === "planner_first" ? "Questions now go to the planner first." : "Every question now comes to you.")
    }).catch(() => setError("Couldn't save. Try again"))
  }
  if (!body) return null
  return (
    <div data-questions-settings>
      <h2>Questions</h2>
      <fieldset class="radio-set">
        <legend class="vh">Who answers agent questions first</legend>
        <label class="opt"><input type="radio" name="routing.questions" value="planner_first" checked={mode === "planner_first"} disabled={!writeMode.value} aria-describedby="q-plan" onChange={() => save("planner_first")} />
          <span><b>Planner first <span class="pill pill-neutral">Default</span></b><span id="q-plan">The planner answers what the spec, rules and context already settle, and passes product calls on to you. You can check its answers in Needs me.</span></span>
        </label>
        <label class="opt"><input type="radio" name="routing.questions" value="owner" checked={mode === "owner"} disabled={!writeMode.value} aria-describedby="q-own" onChange={() => save("owner")} />
          <span><b>Always ask me</b><span id="q-own">Every agent question comes to you. The card waits until you answer.</span></span>
        </label>
      </fieldset>
      <p class="meta">routing.questions · applies to new questions. Questions already waiting stay where they are.</p>
      {settled >= 1 ? <p class="meta">Last 7 days: the planner settled {settled} and you overruled {overruled} ({pct}%).</p> : null}
      {writeMode.value ? null : <p class="meta">Read-only board</p>}
      {error ? <p class="q-err" role="alert">{error}</p> : null}
    </div>
  )
}
