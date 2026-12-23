import { Text, View } from "react-native"
import { Field, Pill, SettingsSection } from "../components/ui"
import { useTheme } from "../theme"
import type { RoutingSummary } from "./model"

type Props = {
  routing: RoutingSummary
  writeMode: boolean
  saving: boolean
  onSave: (key: string, value: string | number, toast?: string) => void
}

export function RoutingCard({ routing, writeMode, saving, onSave }: Props) {
  const { theme } = useTheme()
  const c = theme.colors, g = theme.space

  if (!writeMode) {
    return (
      <SettingsSection title="Questions">
        <Text style={{ color: c.ink, fontSize: theme.typography.body.fontSize }}>
          {routing.label}{routing.threshold !== null ? ` · ${routing.threshold} min` : ""}
        </Text>
      </SettingsSection>
    )
  }

  const mode = routing.mode === "owner" ? "owner" : "planner_first"
  const mins = routing.threshold && routing.threshold > 0 ? String(routing.threshold) : "30"

  const optStyle = (selected: boolean) => ({
    display: "flex",
    alignItems: "flex-start",
    gap: g[3],
    width: "100%",
    boxSizing: "border-box" as const,
    padding: `${g[3]}px ${g[3]}px`,
    borderRadius: theme.radius.control,
    border: `1px solid ${selected ? c.accent : c.border}`,
    background: selected ? c.surface2 : c.surface1,
    cursor: saving ? "default" : "pointer",
  })

  return (
    <div data-questions-settings="">
      <SettingsSection title="Questions" description="Choose who handles new questions first.">
        <div role="radiogroup" aria-label="Who answers first" style={{ display: "grid", gap: g[2] }}>
          <label style={optStyle(mode === "planner_first")}>
            <input
              type="radio"
              name="routing.questions"
              value="planner_first"
              checked={mode === "planner_first"}
              disabled={saving}
              onChange={() => onSave("routing.questions", "planner_first", "Planner answers first.")}
              style={{ marginTop: 3, accentColor: c.accent, flexShrink: 0 }}
            />
            <span style={{ display: "grid", gap: 4, flex: 1, minWidth: 0 }}>
              <span style={{ display: "flex", alignItems: "center", gap: g[2], flexWrap: "wrap" }}>
                <strong style={{ color: c.ink, fontSize: theme.typography.body.fontSize, fontWeight: 600 }}>Planner first</strong>
                <Pill tone="neutral">Default</Pill>
              </span>
              <span id="q-plan" style={{ color: c.ink2, fontSize: theme.typography.meta.fontSize }}>Product calls come to you.</span>
            </span>
          </label>

          <label style={optStyle(mode === "owner")}>
            <input
              type="radio"
              name="routing.questions"
              value="owner"
              checked={mode === "owner"}
              disabled={saving}
              onChange={() => onSave("routing.questions", "owner", "Every new question comes to you.")}
              style={{ marginTop: 3, accentColor: c.accent, flexShrink: 0 }}
            />
            <span style={{ display: "grid", gap: 4, flex: 1, minWidth: 0 }}>
              <strong style={{ color: c.ink, fontSize: theme.typography.body.fontSize, fontWeight: 600 }}>Always ask me</strong>
              <span id="q-own" style={{ color: c.ink2, fontSize: theme.typography.meta.fontSize }}>Questions come to you.</span>
            </span>
          </label>
        </div>

        <View style={{ maxWidth: 240 }}>
          <Field label="Planner timeout (minutes)">
            <input
              type="number"
              min={1}
              step={1}
              data-timeout-minutes=""
              aria-label="Planner timeout (minutes)"
              defaultValue={mins}
              key={`t${mins}`}
              disabled={saving}
              style={{
                width: "100%",
                boxSizing: "border-box",
                height: 36,
                padding: "0 12px",
                borderRadius: theme.radius.control,
                border: `1px solid ${c.borderStrong}`,
                background: c.surface2,
                color: c.ink,
                fontSize: theme.typography.body.fontSize,
              }}
              onBlur={(e) => {
                const value = Number(e.currentTarget.value)
                if (!Number.isFinite(value) || value <= 0 || value === routing.threshold) return
                onSave("routing.timeout_minutes", value, `${value} minutes`)
              }}
            />
          </Field>
        </View>
      </SettingsSection>
    </div>
  )
}
