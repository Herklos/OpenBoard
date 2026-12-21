import type { RoutingSummary } from "./model"

type Props = {
  routing: RoutingSummary
  writeMode: boolean
  saving: boolean
  onSave: (key: string, value: string | number, toast?: string) => void
}

export function RoutingCard({ routing, writeMode, saving, onSave }: Props) {
  if (!writeMode) {
    return (
      <div className="card">
        <h2>Questions</h2>
        <p>{routing.label}{routing.threshold !== null ? ` · ${routing.threshold} min` : ""}</p>
      </div>
    )
  }
  const mode = routing.mode === "owner" ? "owner" : "planner_first"
  const mins = routing.threshold && routing.threshold > 0 ? String(routing.threshold) : "30"
  return (
    <div className="card" data-questions-settings="">
      <h2>Questions</h2>
      <fieldset className="radio-set" disabled={saving}>
        <legend className="vh">Who answers first</legend>
        <label className="opt">
          <input type="radio" name="routing.questions" value="planner_first" checked={mode === "planner_first"} onChange={() => onSave("routing.questions", "planner_first", "Planner answers first.")} />
          <span><b>Planner first </b><span className="pill pill-neutral">Default</span></span>
          <span id="q-plan">Product calls come to you.</span>
        </label>
        <label className="opt">
          <input type="radio" name="routing.questions" value="owner" checked={mode === "owner"} onChange={() => onSave("routing.questions", "owner", "Every new question comes to you.")} />
          <span><b>Always ask me</b></span>
          <span id="q-own">Questions come to you.</span>
        </label>
      </fieldset>
      <label className="opt">
        <input type="number" min={1} step={1} data-timeout-minutes="" aria-label="Planner timeout (minutes)" defaultValue={mins} key={`t${mins}`} disabled={saving}
          onBlur={(e) => {
            const value = Number(e.currentTarget.value)
            if (!Number.isFinite(value) || value <= 0 || value === routing.threshold) return
            onSave("routing.timeout_minutes", value, `${value} minutes`)
          }} />
        <b>Planner timeout (minutes)</b>
      </label>
    </div>
  )
}
