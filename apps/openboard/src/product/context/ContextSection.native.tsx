import { Text, View } from "react-native"
import type { ContextPayload, ContextSuggestion, RuleItem } from "@openboard/api"
import { Button, Card } from "../../components/ui"
import { useTheme } from "../../theme"
import { PitchEditor } from "./PitchEditor"
import { SuggestionRows } from "../SuggestionRows"
import { ruleStatusMark } from "../model"
import type { ContextExtra } from "../context-model"

export function ContextSection({ context, rules, ruleSuggestions, ruleRefused, writeMode, busyId, rowErrors, contextVersion, rulesVersion, onDecide, onDeleteNote, onSaved }: {
  context: (ContextPayload & ContextExtra) | null
  rules: RuleItem[]
  ruleSuggestions?: ContextSuggestion[]
  ruleRefused?: ContextSuggestion[]
  writeMode: boolean
  busyId?: string | null
  actionError?: string | null
  rowErrors?: Record<string, string>
  contextVersion: number
  rulesVersion: number
  rulesRev: string
  onDecide: (id: string, action: string, body?: Record<string, unknown>) => void | Promise<boolean>
  onDeleteNote?: (id: string) => void
  onSaved?: () => void
}) {
  const { theme } = useTheme()
  const ink = { color: theme.colors.ink }
  const muted = { color: theme.colors.ink2 }
  const title = { ...ink, fontWeight: "700" as const }
  const pendingRows = (context?.suggestions ?? []).filter((row) => row.status === "pending" || row.status === "revising")
  const notes = context?.notes ?? []
  const busy = Boolean(busyId)
  return (
    <View style={{ gap: theme.space[2] }} {...{ dataSet: { context: "1" } }}>
      {writeMode ? null : <Text style={muted}>Read-only link: this page was opened with --read-only.</Text>}
      <Card><PitchEditor context={context} writeMode={writeMode} onSaved={onSaved} /></Card>
      <Card>
        <Text style={title}>Notes</Text>
        {notes.map((note) => (
          <View key={note.id} {...{ dataSet: { note: note.id } }} style={{ gap: theme.space[1] }}>
            <Text style={ink}>{`${note.title} · ${note.author ?? ""} · ${note.date ?? ""}`}</Text>
            <Text style={ink}>{note.text}</Text>
            {writeMode ? (
              <View {...{ dataSet: { noteDelete: note.id } }}>
                <Button size="sm" variant="secondary" disabled={busy} accessibilityLabel={`Delete note ${note.title}`} onPress={() => { if (!busyId) onDeleteNote?.(note.id) }}>Delete</Button>
              </View>
            ) : null}
          </View>
        ))}
        {notes.length ? null : <Text style={muted}>No notes.</Text>}
      </Card>
      <Card>
        <Text style={title}>Pending suggestions</Text>
        <SuggestionRows mode="context" rows={pendingRows} refused={context?.refused ?? []} write={writeMode} busyId={busyId} version={contextVersion} errors={rowErrors} onAct={onDecide} />
      </Card>
      <Card>
        <Text style={title}>Rule suggestions</Text>
        <SuggestionRows mode="rules" rows={ruleSuggestions ?? []} refused={ruleRefused ?? []} write={writeMode} busyId={busyId} version={rulesVersion} errors={rowErrors} onAct={onDecide} />
      </Card>
      <Card>
        <Text style={title}>Rules</Text>
        {rules.map((rule) => (
          <Text key={rule.id} style={ink}>{`${rule.id} ${rule.text} ${ruleStatusMark(rule.status)}${rule.note ? ` · ${rule.note}` : ""}`}</Text>
        ))}
        {rules.length ? null : <Text style={muted}>No rules.</Text>}
      </Card>
    </View>
  )
}
