import { useEffect, useState } from "react"
import { Pressable, Text, View } from "react-native"
import { useRouter } from "expo-router"
import type { DecisionItem, SignalItem } from "@openboard/api"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { useRouteCard } from "../components/use-route-card"
import { Button, Card, EmptyState, ErrorState, Input, Page, Pill, SegmentedControl, SkeletonCard } from "../components/ui"
import { isOfflineStatus, offlinePageCopy } from "../components/ui/feedback/offline"
import { useInstances } from "../instances/context"
import { useTheme } from "../theme"
import { ContextSection } from "./context/ContextSection"
import {
  createSpecPayload,
  DECLINE_REASONS,
  declineSignalPayload,
  decisionStatusLabel,
  decisionTone,
  formatSignalAge,
  productTabLabel,
  signalStatusLabel,
  signalTone,
  type DecisionFilter,
  type ProductScreen,
  type SignalStatus,
} from "./model"
import { useProductData } from "./use-product-data"

const TABS: ProductScreen[] = ["signals", "decisions", "context"]
const SIGNAL_TABS: SignalStatus[] = ["new", "progress", "shipped", "closed"]
const DECISION_FILTERS: DecisionFilter[] = ["all", "needs", "decided", "superseded"]

function StatusPills<T extends string>({
  label, tabs, value, counts, tabLabel, onChange,
}: {
  label: string
  tabs: readonly T[]
  value: T
  counts: Record<string, number>
  tabLabel: (tab: T) => string
  onChange: (tab: T) => void
}) {
  const { theme } = useTheme()
  return (
    <View accessibilityLabel={label} style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
      {tabs.map((tab) => (
        <Pressable key={tab} accessibilityRole="button" accessibilityState={{ selected: value === tab }} onPress={() => onChange(tab)}>
          <Pill tone={value === tab ? "accent" : "neutral"}>{`${tabLabel(tab)} ${counts[tab] ?? ""}`.trim()}</Pill>
        </Pressable>
      ))}
    </View>
  )
}

function SignalsSection({ status, counts, items, writeMode, busyId, actionError, error, onStatus, onOpen, onPost }: {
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
  const { theme } = useTheme()
  const router = useRouter()
  const muted = { color: theme.colors.ink2, fontSize: theme.typography.meta.fontSize }
  const [declineId, setDeclineId] = useState<string | null>(null)
  const [reason, setReason] = useState<(typeof DECLINE_REASONS)[number]>(DECLINE_REASONS[0])
  const [note, setNote] = useState("")
  const busy = Boolean(busyId)
  const hint = writeMode ? undefined : "Read-only"

  return (
    <View style={{ gap: theme.space[3] }}>
      <StatusPills label="Signal status" tabs={SIGNAL_TABS} value={status} counts={counts} tabLabel={signalStatusLabel} onChange={onStatus} />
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
                <StatusPills label="Decline reason" tabs={DECLINE_REASONS} value={reason} counts={{}} tabLabel={(entry) => entry} onChange={setReason} />
                <Input accessibilityLabel="Decline note" value={note} onChangeText={setNote} placeholder="Optional note" />
                <View style={{ alignSelf: "flex-start" }}>
                  <Button size="sm" disabled={busy} onPress={() => onPost(item.id, declineSignalPayload(item.id, reason, note))}>Confirm decline</Button>
                </View>
              </View>
            ) : null}
          </View>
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
    </View>
  )
}

function DecisionsSection({ status, counts, items, error, onStatus, onOpen }: {
  status: DecisionFilter
  counts: Record<string, number>
  items: DecisionItem[]
  error?: string | null
  onStatus: (status: DecisionFilter) => void
  onOpen: (id: string) => void
}) {
  const { theme } = useTheme()
  const muted = { color: theme.colors.ink2, fontSize: theme.typography.meta.fontSize }
  return (
    <View style={{ gap: theme.space[3] }}>
      <StatusPills label="Decision status" tabs={DECISION_FILTERS} value={status} counts={counts} tabLabel={decisionStatusLabel} onChange={onStatus} />
      {items.length ? (
        <View style={{ gap: theme.space[2] }}>
          {items.map((item) => (
            <Card key={item.id} padding="compact" onPress={() => onOpen(item.id)} accessibilityLabel={item.title}>
              <View style={{ gap: theme.space[1] }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: theme.space[2], flexWrap: "wrap" }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space[2], flex: 1, minWidth: 0, flexWrap: "wrap" }}>
                    <Text style={{ fontFamily: theme.fonts.mono, fontSize: theme.typography.meta.fontSize, color: theme.colors.ink2 }}>{item.id}</Text>
                    <Text style={{ color: theme.colors.ink, fontWeight: "600", flexShrink: 1 }}>{item.title}</Text>
                  </View>
                  <Pill tone={decisionTone(item)}>{decisionStatusLabel(item.status)}</Pill>
                </View>
                {[item.from, item.date].filter(Boolean).length ? (
                  <Text style={muted}>{[item.from, item.date].filter(Boolean).join(" · ")}</Text>
                ) : null}
              </View>
            </Card>
          ))}
        </View>
      ) : error ? null : (
        <EmptyState
          title="No decisions yet"
          body="Product and architecture decisions recorded for this board appear here."
          action={status !== "all" ? <Button variant="secondary" size="sm" onPress={() => onStatus("all")}>Show all decisions</Button> : undefined}
        />
      )}
    </View>
  )
}

export function ProductView({ screen }: { screen: ProductScreen }) {
  const { theme } = useTheme()
  const router = useRouter()
  const [signalStatus, setSignalStatus] = useState<SignalStatus>("new")
  const [decisionStatus, setDecisionStatus] = useState<DecisionFilter>("all")
  const path = screen === "signals" ? "/product/signals" : screen === "decisions" ? "/product/decisions" : "/product/context"
  const { cardId, openCard } = useRouteCard(path)
  const { generation, status } = useInstances()
  const offline = isOfflineStatus(status)
  const data = useProductData(screen, signalStatus, decisionStatus)
  const hasData = screen === "signals" ? data.signals.length > 0 : screen === "decisions" ? data.decisions.length > 0 : data.context !== null
  const [loadedOnce, setLoadedOnce] = useState(false)
  useEffect(() => { setLoadedOnce(false) }, [screen, generation])
  useEffect(() => { if (hasData) setLoadedOnce(true) }, [hasData])
  const keepContent = hasData || loadedOnce

  return (
    <View style={{ flex: 1 }}>
      <Page
        title="Product"
        width="wide"
        actions={
          <View style={{ flexDirection: "row", gap: theme.space[2] }}>
            <Button variant="secondary" size="sm" onPress={() => router.push("/files")}>Files</Button>
            <Button variant="secondary" size="sm" onPress={() => router.push("/stats")}>Stats</Button>
          </View>
        }
      >
        <View style={{ gap: theme.space[4] }}>
          <View style={{ alignSelf: "flex-start" }}>
            <SegmentedControl
              accessibilityLabel="Product sections"
              value={screen}
              onChange={(tab) => router.push(tab === "signals" ? "/product/signals" : tab === "decisions" ? "/product/decisions" : "/product/context")}
              options={TABS.map((tab) => ({ value: tab, label: productTabLabel(tab, tab === "context" ? data.pendingCount : 0) }))}
            />
          </View>

          {data.error && !keepContent ? (
            offline ? ((q) => <EmptyState title={q.title} body={q.body} />)(offlinePageCopy({ hasLoaded: false })) : <ErrorState message={data.error} onRetry={data.refresh} />
          ) : data.loading && !keepContent && screen !== "context" ? (
            <SkeletonCard lines={4} />
          ) : (
            <>
              {data.error && !offline ? <ErrorState message={data.error} onRetry={data.refresh} /> : null}
              {screen === "signals" ? (
                <SignalsSection status={signalStatus} counts={data.signalCounts} items={data.signals} writeMode={data.writeMode} busyId={data.busyId} actionError={data.actionError} error={data.error} onStatus={setSignalStatus} onOpen={openCard} onPost={(id, body) => { void data.postSignal(id, body) }} />
              ) : null}
              {screen === "decisions" ? (
                <DecisionsSection status={decisionStatus} counts={data.decisionCounts} items={data.decisions} error={data.error} onStatus={setDecisionStatus} onOpen={openCard} />
              ) : null}
              {screen === "context" ? (
                <ContextSection context={data.context} rules={data.rules} ruleSuggestions={data.ruleSuggestions} ruleRefused={data.ruleRefused} rulesScan={data.rulesScan} rulesOtherBusy={data.rulesOtherBusy} writeMode={data.writeMode} busyId={data.busyId} actionError={data.actionError} rowErrors={data.rowErrors} contextVersion={data.contextVersion} rulesVersion={data.rulesVersion} rulesRev={data.rulesRev} onDecide={(id, action, body) => data.decide(id, action, body)} onDeleteNote={(id) => { void data.deleteNote(id) }} onSaved={data.refresh} />
              ) : null}
            </>
          )}
        </View>
      </Page>
      <CardDetailSheet cardId={cardId} onClose={() => openCard(null)} onOpen={openCard} />
    </View>
  )
}
