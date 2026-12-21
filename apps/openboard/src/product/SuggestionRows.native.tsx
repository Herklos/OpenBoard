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

export function SuggestionRows({ mode = "context", rows, refused = [], write, busyId, version, errors = {}, onAct }: Props) {
  const { theme } = useTheme()
  const ink = { color: theme.colors.ink }, muted = { color: theme.colors.ink2 }
  const busy = Boolean(busyId)
  const expect = (row: ContextSuggestion) => ({ target: row.target || (mode === "rules" ? "rule" : "context"), version })
  return (
    <View style={{ gap: 8 }}>
      {rows.map((row) => (
        <View key={row.id} style={{ gap: 4 }}>
          <Text style={ink}>{suggestionSummary(row)}</Text>
          {errors[row.id] ? <Text style={{ color: theme.colors.danger }}>{errors[row.id]}</Text> : null}
          {write ? (
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Button size="sm" disabled={busy} onPress={() => onAct(row.id, "suggestion.approve", { expect: expect(row) })}>Accept</Button>
              <Button size="sm" variant="secondary" disabled={busy} onPress={() => onAct(row.id, "suggestion.refuse")}>Refuse</Button>
            </View>
          ) : <Text style={muted}>Read-only.</Text>}
        </View>
      ))}
      {refused.map((row) => (
        <View key={row.id} style={{ gap: 4 }}>
          <Text style={muted}>{suggestionSummary(row)}</Text>
          {write ? <Button size="sm" variant="secondary" disabled={busy} onPress={() => onAct(row.id, "suggestion.restore")}>Restore</Button> : null}
        </View>
      ))}
    </View>
  )
}
