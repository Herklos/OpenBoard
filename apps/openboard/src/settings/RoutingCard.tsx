import { Field, Pill, SettingsSection } from "../components/ui"
import type { RoutingSummary } from "./model"

type Props = {
  routing: RoutingSummary
  writeMode: boolean
  saving: boolean
  onSave: (key: string, value: string | number, toast?: string) => void
}

const OPTIONS = [
  { value: "planner_first", title: "Planner first", body: "Product calls come to you.", toast: "Planner answers first.", hintId: "q-plan", pill: true },
  { value: "owner", title: "Always ask me", body: "Questions come to you.", toast: "Every new question comes to you.", hintId: "q-own", pill: false },
] as const

export function RoutingCard({ routing, writeMode, saving, onSave }: Props) {
  if (!writeMode) {
    return (
      <SettingsSection title="Questions">
        <p className="q-ro">
          {routing.label}{routing.threshold !== null ? ` · ${routing.threshold} min` : ""}
        </p>
      </SettingsSection>
    )
  }

  const mode = routing.mode === "owner" ? "owner" : "planner_first"
  const mins = routing.threshold && routing.threshold > 0 ? String(routing.threshold) : "30"

  return (
    <div data-questions-settings="">
      <SettingsSection title="Questions" description="Choose who handles new questions first.">
        <div role="radiogroup" aria-label="Who answers first" className="q-opts">
          {OPTIONS.map((opt) => (
            <label key={opt.value} className="q-opt" data-on={mode === opt.value ? "true" : "false"} data-busy={saving ? "true" : undefined}>
              <input
                type="radio"
                name="routing.questions"
                value={opt.value}
                checked={mode === opt.value}
                disabled={saving}
                onChange={() => onSave("routing.questions", opt.value, opt.toast)}
              />
              <span className="q-opt-body">
                <span className="q-opt-title">
                  <strong>{opt.title}</strong>
                  {opt.pill ? <Pill tone="neutral">Default</Pill> : null}
                </span>
                <span id={opt.hintId} className="q-opt-desc">{opt.body}</span>
              </span>
            </label>
          ))}
        </div>

        <div className="settings-to">
          <Field label="Planner timeout (minutes)">
            <label>
              <span className="vh">Planner timeout (minutes)</span>
              <input
                type="number"
                min={1}
                step={1}
                data-timeout-minutes=""
                aria-label="Planner timeout (minutes)"
                defaultValue={mins}
                key={`t${mins}`}
                disabled={saving}
                className="settings-input"
                onBlur={(e) => {
                  const value = Number(e.currentTarget.value)
                  if (!Number.isFinite(value) || value <= 0 || value === routing.threshold) return
                  onSave("routing.timeout_minutes", value, `${value} minutes`)
                }}
              />
            </label>
          </Field>
        </div>
      </SettingsSection>
    </div>
  )
}
