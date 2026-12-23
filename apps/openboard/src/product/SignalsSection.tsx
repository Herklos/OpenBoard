import { useState } from "react"
import { Pressable, Text, View } from "react-native"
import { useRouter } from "expo-router"
import type { SignalItem } from "@openboard/api"
import { Button, Card, EmptyState, Input, Pill } from "../components/ui"
import { useTheme } from "../theme"
import { createSpecPayload, DECLINE_REASONS, declineSignalPayload, formatSignalAge, signalStatusLabel, signalTone, type SignalStatus } from "./model"

const TABS: SignalStatus[] = ["new", "progress", "shipped", "closed"]

export function SignalsSection({ status, counts, items, writeMode, busyId, actionError, onStatus, onOpen, onPost }: { status: SignalStatus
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
  const router = useRouter()
  const muted = { color: theme.colors.ink2, fontSize: theme.typography.meta.fontSize }
  const [declineId, setDeclineId] = useState<string | null>(null)
  const [reason, setReason] = useState<string>(DECLINE_REASONS[0])
  const [note, setNote] = useState("")
  const busy = Boolean(busyId)
  const hint = writeMode ? undefined : "Read-only"

  return (
    <View style={{ gap: theme.space[3] }}>
      <View accessibilityLabel="Signal status" style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
        {TABS.map((tab) => (
          <Pressable key={tab} accessibilityRole="button" accessibilityState={{ selected: status === tab }} onPress={() => onStatus(tab)}>
            <Pill tone={status === tab ? "accent" : "neutral"}>{`${signalStatusLabel(tab)} ${counts[tab] ?? ""}`.trim()}</Pill>
          </Pressable>
        ))}
      </View>
      {actionError ? <Text accessibilityRole="alert" style={{ color: theme.colors.danger }}>{actionError}</Text> : null}
      {items.length ? items.map((item) => (
        <Card key={item.id} accessibilityLabel={item.title}>
          <View style={{ gap: theme.space[2] }}>
            <Pressable accessibilityRole="button" onPress={() => onOpen(item.id)} style={{ gap: theme.space[1] }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: theme.space[2], flexWrap: "wrap" }}>
                <Text style={{ color: theme.colors.ink, fontWeight: "600", flex: 1, minWidth: 0 }}>{`${item.kind} ${item.id} ${item.title}`}</Text>
                <Pill tone={signalTone(item)}>{signalStatusLabel(item.status)}</Pill>
              </View>
              <Text style={muted}>{[item.domain, formatSignalAge(item.age), item.links.join(" · "), item.note].filter(Boolean).join(" · ")}</Text>
            </Pressable>
            <View style={{ flexDirection: "row", gap: theme.space[2], flexWrap: "wrap", alignItems: "center" }}>
              <Button size="sm" disabled={!writeMode || busy || item.status === "closed"} accessibilityLabel={hint || "Create spec"} onPress={() => onPost(item.id, createSpecPayload(item))}>Create spec</Button>
              <Button size="sm" variant="secondary" disabled={!writeMode || busy || item.status === "closed"} accessibilityLabel={hint || "Decline"} onPress={() => { setDeclineId(declineId === item.id ? null : item.id); setReason(DECLINE_REASONS[0]); setNote("") }}>Decline</Button>
              {!writeMode ? <Text style={muted}>Read-only.</Text> : null}
            </View>
            {writeMode && declineId === item.id ? (
              <View style={{ gap: theme.space[2], paddingTop: theme.space[2], borderTopWidth: 1, borderTopColor: theme.colors.border }}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
                  {DECLINE_REASONS.map((entry) => (
                    <Pressable key={entry} accessibilityRole="button" accessibilityState={{ selected: reason === entry }} onPress={() => setReason(entry)}>
                      <Pill tone={reason === entry ? "accent" : "neutral"}>{entry}</Pill>
                    </Pressable>
                  ))}
                </View>
                <Input accessibilityLabel="Decline note" value={note} onChangeText={setNote} placeholder="Optional note" />
                <View style={{ alignSelf: "flex-start" }}>
                  <Button size="sm" disabled={busy} onPress={() => onPost(item.id, declineSignalPayload(item.id, reason, note))}>Confirm decline</Button>
                </View>
              </View>
            ) : null}
          </View>
        </Card>
      )) : (
        <EmptyState
          title="No signals yet"
          body={status === "new" ? "Incoming product signals and user feedback will appear here." : `No ${signalStatusLabel(status).toLowerCase()} signals.`}
          action={
            status !== "new"
              ? <Button variant="secondary" size="sm" onPress={() => onStatus("new")}>View new signals</Button>
              : <Button variant="secondary" size="sm" onPress={() => router.push("/product/context")}>Edit product context</Button>
          }
        />
      )}
    </View>
  )
}
