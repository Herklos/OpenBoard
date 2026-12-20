import { useState } from "react"
import { Pressable, Text, TextInput, View } from "react-native"
import type { SettledRow, SettledView } from "@openboard/api"
import { Button, Card, Pill } from "../components/ui"
import { useTheme } from "../theme"
import { buildOverrulePayload, buildSettledAckPayload, type ActionBody } from "./model"

export function SettledSection({ view, writeMode, busy, onOpen, onAction }: {
  view: SettledView | null
  writeMode: boolean
  busy: boolean
  onOpen: (id: string) => void
  onAction: (key: string, body: ActionBody) => Promise<boolean>
}) {
  const { theme } = useTheme()
  const rows = view?.rows ?? []
  const [open, setOpen] = useState<number | null>(null)
  const [editing, setEditing] = useState<number | null>(null)
  const [draft, setDraft] = useState("")
  const [sendBack, setSendBack] = useState(false)
  const [localError, setLocalError] = useState("")
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans }
  const muted = { color: theme.colors.ink2, fontFamily: theme.fonts.sans, fontSize: theme.typography.meta.fontSize, lineHeight: theme.typography.meta.lineHeight }
  if (!rows.length || (view?.mode && view.mode !== "planner_first" && view.mode !== "owner")) return null
  const week = view?.week
  const settled = week?.settled ?? 0
  const overruled = week?.overruled ?? 0
  const rate = Math.round((week?.overruleRate ?? 0) * 100)
  const title = "Handled without you"

  const overrule = async (row: SettledRow) => {
    const payload = buildOverrulePayload(row, draft, sendBack && row.canSendBack === true)
    if (!payload) {
      setLocalError("Write an answer.")
      return
    }
    setLocalError("")
    const ok = await onAction(`overrule:${row.seq}`, payload)
    if (!ok) return
    setEditing(null)
    setDraft("")
  }

  return (
    <View accessibilityLabel="Handled without you" style={{ gap: theme.space[2] }}>
      <Text style={{ ...ink, fontSize: theme.typography.section.fontSize, lineHeight: theme.typography.section.lineHeight, fontWeight: "700" }}>{title}</Text>
      {settled >= 1 ? <Text style={muted}>Last 7 days: {settled} settled · {overruled} overruled ({rate}%)</Text> : null}
      {rows.map((row) => {
        const shown = open === row.seq
        const form = editing === row.seq
        return (
          <Card key={row.seq} padding="compact">
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2], alignItems: "center" }}>
              <Pressable accessibilityRole="button" accessibilityLabel={row.id} onPress={() => onOpen(row.id)}><Pill tone="neutral">{row.id}</Pill></Pressable>
              <Text style={{ ...ink, flex: 1 }}>{row.question || row.title || row.id}</Text>
              {row.state === "fine" ? <Pill tone="ok">Fine</Pill> : null}
              {row.state === "overruled" ? <Pill tone="info">Overruled</Pill> : null}
            </View>
            {row.answer && row.state !== "overruled" ? <Text style={{ ...muted, marginTop: 4 }}>{row.answer}</Text> : null}
            <Text style={{ ...muted, marginTop: 4 }}>{row.askedBy || "agent"}{row.model ? ` · ${row.model}` : ""}</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2], marginTop: theme.space[2] }}>
              <Button size="sm" variant="ghost" onPress={() => setOpen(shown ? null : row.seq)}>{shown ? "Hide" : "Details"}</Button>
              {writeMode && row.state === "open" ? (
                <Button size="sm" variant="ghost" disabled={busy} onPress={() => onAction(`ack:${row.seq}`, buildSettledAckPayload(row.seq))}>Fine</Button>
              ) : null}
              {writeMode && row.state !== "overruled" ? (
                <Button size="sm" variant="secondary" disabled={busy} onPress={() => { setLocalError(""); setEditing(form ? null : row.seq); setDraft(""); setSendBack(false) }}>Overrule</Button>
              ) : null}
            </View>
            {shown ? (
              <View style={{ marginTop: theme.space[2], gap: 4 }}>
                <Text style={muted}>State: {row.state || "open"}</Text>
                {row.cardPhase ? <Text style={muted}>Card: {row.cardPhase}</Text> : null}
                {row.overruledText ? <Text style={ink}>{row.overruledText}</Text> : null}
              </View>
            ) : null}
            {form ? (
              <View style={{ marginTop: theme.space[2], gap: theme.space[2] }}>
                <TextInput
                  value={draft}
                  onChangeText={setDraft}
                  placeholder="Your answer"
                  accessibilityLabel={`Overrule ${row.id}`}
                  placeholderTextColor={theme.colors.ink3}
                  style={{ borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.radius.control, color: theme.colors.ink, padding: theme.space[2], fontFamily: theme.fonts.sans }}
                />
                {row.canSendBack ? (
                  <Pressable accessibilityRole="switch" accessibilityState={{ checked: sendBack }} onPress={() => setSendBack((value) => !value)}>
                    <Text style={ink}>{sendBack ? "☑" : "☐"} Send card back</Text>
                  </Pressable>
                ) : null}
                {localError ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.colors.danger, fontFamily: theme.fonts.sans }}>{localError}</Text> : null}
                <Button size="sm" disabled={busy || !draft.trim()} onPress={() => overrule(row)}>Save overrule</Button>
              </View>
            ) : null}
          </Card>
        )
      })}
    </View>
  )
}
