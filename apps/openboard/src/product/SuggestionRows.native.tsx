import { Text, View } from "react-native"
import type { ContextSuggestion } from "@openboard/api"
import { Button } from "../components/ui"
import { useTheme } from "../theme"
import { suggestionSummary } from "./model"

type Props = {
  mode?: "context" | "rules"
  rows: ContextSuggestion[]
  refused?: ContextSuggestion[]
  write: boolean
  busyId?: string | null
  version: number
  errors?: Record<string, string>
  onAct: (id: string, action: string, body?: Record<string, unknown>) => void | Promise<boolean>
}

function kindLabel(row: ContextSuggestion): string {
  if (row.target !== "rule") return ""
  if (row.kind === "add") return "Add"
  if (row.kind === "change") return "Change"
  if (row.kind === "decline") return "Decline"
  return ""
}

function approveLabel(row: ContextSuggestion): string {
  if (row.target === "rule" && row.kind === "decline") return "Approve decline"
  if (row.target === "rule" && row.kind === "change") return "Approve change"
  return "Accept"
}

export function SuggestionRows({ mode = "context", rows, refused = [], write, busyId, version, errors = {}, onAct }: Props) {
  const { theme } = useTheme()
  const ink = { color: theme.colors.ink }, muted = { color: theme.colors.ink2 }
  const busy = Boolean(busyId)
  const expect = (row: ContextSuggestion) => ({ target: row.target || (mode === "rules" ? "rule" : "context"), version })
  return (
    <View style={{ gap: 8 }}>
      {rows.map((row) => {
        const op = mode === "rules" ? kindLabel(row) : ""
        return (
          <View key={row.id} style={{ gap: 4 }}>
            <Text style={ink}>{[op, suggestionSummary(row)].filter(Boolean).join(" · ")}</Text>
            {mode === "rules" && row.kind === "add" ? <Text style={muted}>id on approve</Text> : null}
            {mode === "rules" && row.kind !== "add" && row.ref ? <Text style={muted}>{row.kind === "decline" ? `Decline ${row.ref}` : row.ref}</Text> : null}
            {errors[row.id] ? <Text style={{ color: theme.colors.danger }}>{errors[row.id]}</Text> : null}
            {write ? (
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Button size="sm" disabled={busy} onPress={() => onAct(row.id, "suggestion.approve", { expect: expect(row) })}>{approveLabel(row)}</Button>
                <Button size="sm" variant="secondary" disabled={busy} onPress={() => onAct(row.id, "suggestion.refuse")}>Refuse</Button>
              </View>
            ) : <Text style={muted}>Read-only.</Text>}
          </View>
        )
      })}
      {refused.map((row) => (
        <View key={row.id} style={{ gap: 4 }}>
          <Text style={muted}>{suggestionSummary(row)}</Text>
          {write ? <Button size="sm" variant="secondary" disabled={busy} onPress={() => onAct(row.id, "suggestion.restore")}>Restore</Button> : null}
        </View>
      ))}
    </View>
  )
}
