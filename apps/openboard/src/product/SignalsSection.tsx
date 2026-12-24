import { useState } from "react"
import { Pressable } from "react-native"
import { useRouter } from "expo-router"
import type { SignalItem } from "@openboard/api"
import { Button, Card, EmptyState, Input, Pill } from "../components/ui"
import { createSpecPayload, DECLINE_REASONS, declineSignalPayload, formatSignalAge, signalStatusLabel, signalTone, type SignalStatus } from "./model"

const TABS: SignalStatus[] = ["new", "progress", "shipped", "closed"]

export function StatusPills<T extends string>({
  label, tabs, value, counts, tabLabel, onChange,
}: {
  label: string
  tabs: readonly T[]
  value: T
  counts: Record<string, number>
  tabLabel: (tab: T) => string
  onChange: (tab: T) => void
}) {
  return (
    <div className="prod-pl" aria-label={label}>
      {tabs.map((tab) => (
        <Pressable key={tab} accessibilityRole="button" accessibilityState={{ selected: value === tab }} onPress={() => onChange(tab)}>
          <Pill tone={value === tab ? "accent" : "neutral"}>{`${tabLabel(tab)} ${counts[tab] ?? ""}`.trim()}</Pill>
        </Pressable>
      ))}
    </div>
  )
}

export function SignalsSection({ status, counts, items, writeMode, busyId, actionError, error, onStatus, onOpen, onPost }: {
  status: SignalStatus
  counts: Record<string, number>
  items: SignalItem[]
  writeMode: boolean
  busyId: string | null
  actionError: string | null
  error?: string | null
  onStatus: (status: SignalStatus) => void
  onOpen: (id: string) => void
  onPost: (id: string, body: Record<string, unknown>) => void
}) {
  const router = useRouter()
  const [declineId, setDeclineId] = useState<string | null>(null)
  const [reason, setReason] = useState<(typeof DECLINE_REASONS)[number]>(DECLINE_REASONS[0])
  const [note, setNote] = useState("")
  const busy = Boolean(busyId)
  const hint = writeMode ? undefined : "Read-only"

  return (
    <div className="prod-stack" data-product="">
      <StatusPills label="Signal status" tabs={TABS} value={status} counts={counts} tabLabel={signalStatusLabel} onChange={onStatus} />
      {actionError ? <p className="prod-al" role="alert">{actionError}</p> : null}
      {items.length ? items.map((item) => (
        <Card key={item.id} accessibilityLabel={item.title}>
          <div className="prod-stack prod-ssm">
            <Pressable accessibilityRole="button" onPress={() => onOpen(item.id)}>
              <div className="prod-stack prod-sxs">
                <div className="prod-row">
                  <span className="prod-title">{`${item.kind} ${item.id} ${item.title}`}</span>
                  <Pill tone={signalTone(item)}>{signalStatusLabel(item.status)}</Pill>
                </div>
                <div className="prod-muted">{[item.domain, formatSignalAge(item.age), item.links.join(" · "), item.note].filter(Boolean).join(" · ")}</div>
              </div>
            </Pressable>
            <div className="prod-ac">
              <Button size="sm" disabled={!writeMode || busy || item.status === "closed"} accessibilityLabel={hint || "Create spec"} onPress={() => onPost(item.id, createSpecPayload(item))}>Create spec</Button>
              <Button size="sm" variant="secondary" disabled={!writeMode || busy || item.status === "closed"} accessibilityLabel={hint || "Decline"} onPress={() => { setDeclineId(declineId === item.id ? null : item.id); setReason(DECLINE_REASONS[0]); setNote("") }}>Decline</Button>
              {!writeMode ? <span className="prod-muted">Read-only.</span> : null}
            </div>
            {writeMode && declineId === item.id ? (
              <div className="prod-dc">
                <StatusPills label="Decline reason" tabs={DECLINE_REASONS} value={reason} counts={{}} tabLabel={(entry) => entry} onChange={setReason} />
                <Input accessibilityLabel="Decline note" value={note} onChangeText={setNote} placeholder="Optional note" />
                <div>
                  <Button size="sm" disabled={busy} onPress={() => onPost(item.id, declineSignalPayload(item.id, reason, note))}>Confirm decline</Button>
                </div>
              </div>
            ) : null}
          </div>
        </Card>
      )) : error ? null : (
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
    </div>
  )
}
