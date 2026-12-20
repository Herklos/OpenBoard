import { Platform, Text, TextInput, View } from "react-native"
import type { ContextPayload, ContextSuggestion, RuleItem } from "@openboard/api"
import { Button, Card } from "../components/ui"
import { useTheme } from "../theme"
import { PitchEditor } from "./PitchEditor"
import { ruleStatusMark, suggestionSummary } from "./model"
import { contextNoteMode } from "./pitch-model"

export function ContextSection({ context, rules, ruleSuggestions, ruleRefused, writeMode, busyId, actionError, onDecide, onDeleteNote, onSaved }: {
  context: ContextPayload | null
  rules: RuleItem[]
  ruleSuggestions?: ContextSuggestion[]
  ruleRefused?: ContextSuggestion[]
  writeMode: boolean
  busyId?: string | null
  actionError?: string | null
  onDecide: (id: string, action: "suggestion.approve" | "suggestion.refuse") => void
  onDeleteNote?: (id: string) => void
  onSaved?: () => void
}) {
  const { theme } = useTheme()
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans }
  const muted = { color: theme.colors.ink2, fontFamily: theme.fonts.sans }
  const pending = (context?.suggestions ?? []).filter((row) => row.status === "pending" || row.status === "revising")
  const fields = [["Pitch", context?.pitch], ["Stage", context?.stage], ["Focus", context?.focus], ["Guidance", context?.guidance]] as const
  const noteField = {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.control,
    padding: theme.space[2],
    color: theme.colors.ink,
    fontFamily: theme.fonts.sans,
    minHeight: 64,
  }
  return (
    <View style={{ gap: theme.space[2] }} {...{ dataSet: { context: "1" } }}>
      {writeMode ? null : <Text style={muted}>Read-only link: this page was opened with --read-only.</Text>}
      <Card><PitchEditor context={context} writeMode={writeMode} onSaved={() => onSaved?.()} /></Card>
      <Card>{fields.map(([label, value]) => <Text key={label} style={ink}>{`${label}: ${value || "—"}`}</Text>)}</Card>
      <Card>
        <Text style={{ ...ink, fontWeight: "700" }}>Notes</Text>
        {(context?.notes ?? []).map((note) => (
          <View key={note.id} {...{ dataSet: { note: note.id } }} style={{ gap: theme.space[1] }}>
            <Text style={ink}>{`${note.title} · ${note.author ?? ""} · ${note.date ?? ""}`}</Text>
            {contextNoteMode(writeMode) === "edit" ? (Platform.OS === "web" ? (
              <textarea aria-label={`Note ${note.title}`} data-note-edit={note.id} defaultValue={note.text} style={noteField as never} />
            ) : (
              <TextInput accessibilityLabel={`Note ${note.title}`} editable multiline defaultValue={note.text} style={noteField} />
            )) : (
              <Text style={ink}>{note.text}</Text>
            )}
            {contextNoteMode(writeMode) === "edit" ? (
              <View {...{ dataSet: { noteDelete: note.id } }}>
                <Button size="sm" variant="secondary" disabled={Boolean(busyId)} accessibilityLabel={`Delete note ${note.title}`} onPress={() => { if (!busyId) onDeleteNote?.(note.id) }}>Delete</Button>
              </View>
            ) : null}
          </View>
        ))}
        {context?.notes?.length ? null : <Text style={muted}>No notes.</Text>}
      </Card>
      <Card>
        <Text style={{ ...ink, fontWeight: "700" }}>Pending suggestions</Text>
        {actionError ? <Text accessibilityRole="alert" style={{ color: theme.colors.danger }}>{actionError}</Text> : null}
        {pending.map((row) => {
          const busy = Boolean(busyId)
          return (
            <View key={row.id}>
              <Text style={ink}>{suggestionSummary(row)}</Text>
              {writeMode ? <View style={{ flexDirection: "row", gap: 8 }}><Button size="sm" disabled={busy} onPress={() => { if (!busy) onDecide(row.id, "suggestion.approve") }}>Accept</Button><Button size="sm" variant="secondary" disabled={busy} onPress={() => { if (!busy) onDecide(row.id, "suggestion.refuse") }}>Refuse</Button></View> : <Text style={muted}>Read-only.</Text>}
            </View>
          )
        })}
        {pending.length ? null : <Text style={muted}>No pending suggestions.</Text>}
      </Card>
      {(context?.refused ?? []).length ? <Card><Text style={{ ...ink, fontWeight: "700" }}>Refused</Text>{context?.refused?.map((row) => <Text key={row.id} style={muted}>{suggestionSummary(row)}</Text>)}</Card> : null}
      <Card>
        <Text style={{ ...ink, fontWeight: "700" }}>Rule suggestions</Text>
        {(ruleSuggestions ?? []).map((row) => {
          const busy = Boolean(busyId)
          return (
            <View key={row.id}>
              <Text style={ink}>{suggestionSummary(row)}</Text>
              {writeMode ? <View style={{ flexDirection: "row", gap: 8 }}><Button size="sm" disabled={busy} onPress={() => { if (!busy) onDecide(row.id, "suggestion.approve") }}>Accept</Button><Button size="sm" variant="secondary" disabled={busy} onPress={() => { if (!busy) onDecide(row.id, "suggestion.refuse") }}>Refuse</Button></View> : <Text style={muted}>Read-only.</Text>}
            </View>
          )
        })}
        {(ruleSuggestions ?? []).length ? null : <Text style={muted}>No rule suggestions.</Text>}
      </Card>
      {(ruleRefused ?? []).length ? <Card><Text style={{ ...ink, fontWeight: "700" }}>Refused rules</Text>{ruleRefused?.map((row) => <Text key={row.id} style={muted}>{suggestionSummary(row)}</Text>)}</Card> : null}
      <Card>
        <Text style={{ ...ink, fontWeight: "700" }}>Rules</Text>
        {rules.map((rule) => (
          <Text key={rule.id} style={ink}>{`${rule.id} ${rule.text} ${ruleStatusMark(rule.status)}${rule.note ? ` · ${rule.note}` : ""}`}</Text>
        ))}
        {rules.length ? null : <Text style={muted}>No rules.</Text>}
      </Card>
    </View>
  )
}
