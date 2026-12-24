import { Text, View } from "react-native"
import type { ContextPayload, ContextSuggestion, RuleItem } from "@openboard/api"
import { Button, Card } from "../../components/ui"
import { useTheme } from "../../theme"
import { PitchEditor } from "./PitchEditor"
import { ruleStatusMark, suggestionSummary } from "../model"
import type { ContextExtra } from "../context-model"

function SuggestionRows({ mode = "context", rows, refused = [], write, busyId, version, errors = {}, onAct }: {
  mode?: "context" | "rules"
  rows: ContextSuggestion[]
  refused?: ContextSuggestion[]
  write: boolean
  busyId?: string | null
  version: number
  errors?: Record<string, string>
  onAct: (id: string, action: string, body?: Record<string, unknown>) => void | Promise<boolean>
}) {
  const { theme } = useTheme()
  const ink = { color: theme.colors.ink }, muted = { color: theme.colors.ink2 }
  const busy = Boolean(busyId)
  const expect = (row: ContextSuggestion) => ({ target: row.target || (mode === "rules" ? "rule" : "context"), version })
  const kindLabel = (row: ContextSuggestion) => {
    if (row.target !== "rule") return ""
    if (row.kind === "add") return "Add"
    if (row.kind === "change") return "Change"
    if (row.kind === "decline") return "Decline"
    return ""
  }
  const approveLabel = (row: ContextSuggestion) => {
    if (row.target === "rule" && row.kind === "decline") return "Approve decline"
    if (row.target === "rule" && row.kind === "change") return "Approve change"
    return "Accept"
  }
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
