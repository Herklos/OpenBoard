import { useState } from "react"
import { Pressable, Text, TextInput, View } from "react-native"
import type { SignalItem } from "@openboard/api"
import { Button, Card, Pill } from "../components/ui"
import { useTheme } from "../theme"
import { createSpecPayload, DECLINE_REASONS, declineSignalPayload, formatSignalAge, signalStatusLabel, signalTone, type SignalStatus } from "./model"

const TABS: SignalStatus[] = ["new", "progress", "shipped", "closed"]

export function SignalsSection({ status, counts, items, writeMode, busyId, actionError, onStatus, onOpen, onPost }: {
  status: SignalStatus
  counts: Record<string, number>
  items: SignalItem[]
  writeMode: boolean
  busyId: string | null
  actionError: string | null
  onStatus: (status: SignalStatus) => void
  onOpen: (id: string) => void
  onPost: (id: string, body: Record<string, unknown>) => void
}) {
  const { theme } = useTheme()
  const muted = { color: theme.colors.ink2, fontFamily: theme.fonts.sans }
  const [declineId, setDeclineId] = useState<string | null>(null)
  const [reason, setReason] = useState<string>(DECLINE_REASONS[0])
  const [note, setNote] = useState("")
  const busy = Boolean(busyId)
  const hint = writeMode ? undefined : "Read-only"
  return (
    <View style={{ gap: theme.space[2] }}>
      <View accessibilityLabel="Signal status" style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
        {TABS.map((tab) => <Pressable key={tab} accessibilityRole="button" accessibilityState={{ selected: status === tab }} onPress={() => onStatus(tab)}><Pill tone={status === tab ? "accent" : "neutral"}>{`${signalStatusLabel(tab)} ${counts[tab] ?? ""}`.trim()}</Pill></Pressable>)}
      </View>
      {actionError ? <Text accessibilityRole="alert" style={{ color: theme.colors.danger }}>{actionError}</Text> : null}
      {items.length ? items.map((item) => (
        <Card key={item.id} accessibilityLabel={item.title}>
          <Pressable accessibilityRole="button" onPress={() => onOpen(item.id)}>
            <Text style={{ color: theme.colors.ink, fontWeight: "700" }}>{`${item.kind} ${item.id} ${item.title}`}</Text>
            <Pill tone={signalTone(item)}>{signalStatusLabel(item.status)}</Pill>
            <Text style={muted}>{[item.domain, formatSignalAge(item.age), item.links.join(" · "), item.note].filter(Boolean).join("\n")}</Text>
          </Pressable>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Button size="sm" disabled={!writeMode || busy || item.status === "closed"} accessibilityLabel={hint || "Create spec"} onPress={() => onPost(item.id, createSpecPayload(item))}>Create spec</Button>
            <Button size="sm" variant="secondary" disabled={!writeMode || busy || item.status === "closed"} accessibilityLabel={hint || "Decline"} onPress={() => { setDeclineId(declineId === item.id ? null : item.id); setReason(DECLINE_REASONS[0]); setNote("") }}>Decline</Button>
          </View>
          {!writeMode ? <Text style={muted}>Read-only.</Text> : null}
          {writeMode && declineId === item.id ? (
            <View style={{ gap: 8 }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>{DECLINE_REASONS.map((entry) => <Pressable key={entry} accessibilityRole="button" accessibilityState={{ selected: reason === entry }} onPress={() => setReason(entry)}><Pill tone={reason === entry ? "accent" : "neutral"}>{entry}</Pill></Pressable>)}</View>
              <TextInput accessibilityLabel="Decline note" value={note} onChangeText={setNote} placeholder="Note" placeholderTextColor={theme.colors.ink2} style={{ color: theme.colors.ink, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, padding: 8 }} />
              <Button size="sm" disabled={busy} onPress={() => onPost(item.id, declineSignalPayload(item.id, reason, note))}>Decline</Button>
            </View>
          ) : null}
        </Card>
      )) : <Text style={muted}>No signals.</Text>}
    </View>
  )
}
