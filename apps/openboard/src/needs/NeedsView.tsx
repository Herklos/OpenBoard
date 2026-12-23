import { useEffect, useMemo, useRef, useState } from "react"
import { useRouter } from "expo-router"
import { Pressable, ScrollView, Text, View } from "react-native"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { takePendingForActive, type PendingInstanceIntent } from "../components/route-card-query"
import { useRouteCard } from "../components/use-route-card"
import { Button, Card, Pill } from "../components/ui"
import { useInstances } from "../instances/context"
import { showsData } from "../instances/store"
import { useTheme, useViewport } from "../theme"
import { InstanceNeedsBar } from "./InstanceNeedsBar"
import { NeedCard } from "./NeedCard"
import { RejectedSection } from "./RejectedSection"
import { SettledSection } from "./SettledSection"
import { buildInstanceChips, filterMergedNeeds, type MergedNeedEntry, type MergedRefusedEntry } from "./merged"
import { buildApprovePayload, buildNeedFilters, bulkSelectionKey, classifyNeedSection, formatAge, isBulkApprovable, needActionKey, oldestAgeSeconds, sectionLabel, type NeedSection } from "./model"
import { useNeedsData, type NeedsData } from "./use-needs-data"

const SECTIONS: NeedSection[] = ["stuck", "approval", "blocked", "question"]

function groupRefusedByInstance(rows: MergedRefusedEntry[]): Array<[string, MergedRefusedEntry[]]> {
  const byInstance = new Map<string, MergedRefusedEntry[]>()
  for (const row of rows) {
    const list = byInstance.get(row.instanceId) ?? []
    list.push(row)
    byInstance.set(row.instanceId, list)
  }
  return [...byInstance.entries()]
}

export function NeedsView() {
  const { theme } = useTheme()
  const { isPhone } = useViewport()
  const router = useRouter()
  const data = useNeedsData()
  const { instances, active: activeInstance, generation, switchInstance, setAddOpen } = useInstances()
  const [instanceFilter, setInstanceFilter] = useState("all")
  const [filter, setFilter] = useState("all")
  const boardEpochRef = useRef(0)
  const pendingRouteRef = useRef<PendingInstanceIntent<string> | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  useEffect(() => { boardEpochRef.current += 1; setPicked([]); return () => { boardEpochRef.current += 1 } }, [activeInstance.id, instanceFilter])
  useEffect(() => {
    const taken = takePendingForActive(pendingRouteRef.current, activeInstance.id)
    if (taken.keep || !taken.value) return
    pendingRouteRef.current = null
    router.push(taken.value as never)
  }, [activeInstance.id, generation, router])
  const { cardId, openCard, openCardAfterSwitch } = useRouteCard("/needs")

  const chips = useMemo(() => buildInstanceChips(instances, data.merged.items), [instances, data.merged.items])
  const activeInstFilter = chips.some((c) => c.id === instanceFilter) ? instanceFilter : "all"
  const scopedEntries = useMemo(() => filterMergedNeeds(data.merged.items, activeInstFilter), [data.merged.items, activeInstFilter])
  const scopedSettled = useMemo(
    () => activeInstFilter === "all" ? data.merged.settled : data.merged.settled.filter((s) => s.instanceId === activeInstFilter),
    [data.merged.settled, activeInstFilter],
  )
  const scopedRefused = useMemo(
    () => activeInstFilter === "all" ? data.merged.refused : data.merged.refused.filter((r) => r.instanceId === activeInstFilter),
    [data.merged.refused, activeInstFilter],
  )
  const scopedSuggestions = useMemo(
    () => activeInstFilter === "all" ? data.merged.suggestions : data.merged.suggestions.filter((s) => s.instanceId === activeInstFilter),
    [data.merged.suggestions, activeInstFilter],
  )
  const scopedErrors = useMemo(
    () => activeInstFilter === "all" ? data.merged.errors : data.merged.errors.filter((e) => e.instanceId === activeInstFilter),
    [data.merged.errors, activeInstFilter],
  )

  const settledCount = scopedSettled.reduce((sum, entry) => sum + (entry.view.rows?.length ?? 0), 0)
  const filters = buildNeedFilters(scopedEntries.map((entry) => entry.item), settledCount)
  const active = filters.some((row) => row.id === filter) ? filter : (filters[0]?.id ?? "all")
  const visible = active === "all" || active === "settled"
    ? scopedEntries
    : scopedEntries.filter((entry) => classifyNeedSection(entry.item) === active)
  const showNeeds = active !== "settled"
  const showSettled = active === "all" || active === "settled"
  const pending = scopedEntries.filter((entry) => !entry.queued)
  const oldest = oldestAgeSeconds(pending.map((entry) => entry.item))
  const count = pending.length
  const includedInstanceCount = Math.max(0, chips.length - 1)
  const selectedSlice = useMemo(() => {
    if (activeInstFilter === "all") {
      if (data.multiInstance) return null
      return data.slices.find((s) => showsData(s.instance.status)) ?? null
    }
    return data.slices.find((s) => s.instance.id === activeInstFilter) ?? null
  }, [activeInstFilter, data.multiInstance, data.slices])
  const ink = { color: theme.colors.ink }
  const muted = { color: theme.colors.ink2, fontSize: theme.typography.meta.fontSize }
  const selected = useMemo(
    () => scopedEntries.filter((entry) => picked.includes(bulkSelectionKey(entry.instanceId, entry.item)) && entry.decideMode && isBulkApprovable(entry.item)),
    [scopedEntries, picked],
  )
  const scopedEntriesRef = useRef(scopedEntries)
  scopedEntriesRef.current = scopedEntries

  const toggle = (key: string) => setPicked((prev) => prev.includes(key) ? prev.filter((row) => row !== key) : [...prev, key])

  const openEntryCard = (entry: MergedNeedEntry) => {
    if (entry.instanceId === activeInstance.id) return openCard(entry.item.id)
    openCardAfterSwitch(entry.item.id, entry.instanceId)
    switchInstance(entry.instanceId)
  }

  const openInstanceCard = (instanceId: string, id: string) => {
    if (instanceId === activeInstance.id) return openCard(id)
    openCardAfterSwitch(id, instanceId)
    switchInstance(instanceId)
  }

  const openSourceRoute = (instanceId: string, route: string) => {
    if (instanceId === activeInstance.id) {
      router.push(route as never)
      return
    }
    pendingRouteRef.current = { value: route, instanceId }
    switchInstance(instanceId)
  }

  const approveSelected = async () => {
    if (data.actionsLocked()) return { failed: [] as string[] }
    const epoch = boardEpochRef.current
    const batch = selected
    const failed: string[] = []
    for (const entry of batch) {
      if (boardEpochRef.current !== epoch) break
      const pick = bulkSelectionKey(entry.instanceId, entry.item)
      const latest = scopedEntriesRef.current.find((row) => row.key === entry.key)
      if (!latest || !data.decideModeOf(latest.instanceId) || !isBulkApprovable(latest.item)) {
        failed.push(pick)
        continue
      }
      if (bulkSelectionKey(latest.instanceId, latest.item) !== pick) {
        failed.push(pick)
        continue
      }
      const ok = await data.runAction(latest.instanceId, needActionKey("approve", latest.item.id), buildApprovePayload(latest.item))
      if (!ok) failed.push(pick)
    }
    if (boardEpochRef.current === epoch) setPicked(failed)
    return { failed }
  }

  const subtitle = data.multiInstance && activeInstFilter === "all" && includedInstanceCount > 1
    ? `${count} waiting across ${includedInstanceCount} instances · newest first${oldest !== null ? ` · oldest ${formatAge(oldest)}` : ""}`
    : `${count} waiting${oldest !== null ? ` · oldest ${formatAge(oldest)}` : ""}`

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      <ScrollView contentContainerStyle={{ paddingHorizontal: isPhone ? theme.space[4] : theme.layout.pagePadX, paddingVertical: theme.layout.pagePadY, gap: theme.space[3], maxWidth: isPhone ? undefined : 960, width: "100%", alignSelf: "center" }}>
        <View style={{ gap: 4 }}>
          <Text
            accessibilityRole="header"
            style={{ ...ink, fontSize: theme.typography.section.fontSize + (isPhone ? 4 : 8), lineHeight: theme.typography.section.lineHeight + 8, fontWeight: "700" }}
          >
            Needs me
          </Text>
          <Text style={muted}>{subtitle}</Text>
        </View>
        {data.error ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.colors.danger }}>{data.error}</Text> : null}
        {data.multiInstance && scopedErrors.map((err) => (
          <Text key={err.instanceId} accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.colors.danger }}>
            {err.instanceName}: {err.message}
          </Text>
        ))}
        {data.actionError ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.colors.danger }}>{data.actionError}</Text> : null}
        {data.loading && !data.merged.items.length ? <Text style={muted}>Loading…</Text> : null}
        <InstanceNeedsBar
          chips={chips}
          selectedId={activeInstFilter}
          onSelect={setInstanceFilter}
          excluded={data.merged.excluded}
          selectedInstance={!data.loading ? selectedSlice?.instance ?? null : null}
          selectedWriteMode={selectedSlice?.writeMode ?? false}
          onPairAgain={() => setAddOpen(true)}
        />
        {filters.length > 1 ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
            {filters.map((row) => (
              <Pressable key={row.id} accessibilityRole="button" accessibilityLabel={`${row.label} ${row.count}`} accessibilityState={{ selected: active === row.id }} onPress={() => setFilter(row.id)}>
                <Pill tone={active === row.id ? "accent" : "neutral"}>{ `${row.label} ${row.count}` }</Pill>
              </Pressable>
            ))}
          </View>
        ) : null}
        {selected.length ? (
          <Card padding="compact">
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: theme.space[2] }}>
              <Text style={ink}>{selected.length} selected</Text>
              <Button size="sm" disabled={!!data.busyKey} onPress={() => { void approveSelected() }}>Approve</Button>
            </View>
          </Card>
        ) : null}
        {showNeeds && data.multiInstance ? (
          <View style={{ gap: theme.space[2] }}>
            {visible.map((entry) => (
              <NeedRow
                key={entry.key}
                entry={entry}
                data={data}
                showInstance
                isActiveInstance={entry.instanceId === activeInstance.id}
                picked={picked.includes(bulkSelectionKey(entry.instanceId, entry.item))}
                onPick={toggle}
                onOpen={openEntryCard}
                onNavigate={(route) => openSourceRoute(entry.instanceId, route)}
              />
            ))}
          </View>
        ) : null}
        {showNeeds && !data.multiInstance ? SECTIONS.map((section) => {
          const rows = visible.filter((entry) => classifyNeedSection(entry.item) === section)
          if (!rows.length || (active !== "all" && active !== section)) return null
          return (
            <View key={section} style={{ gap: theme.space[2] }}>
              <Text style={{ ...ink, fontWeight: "700" }}>{sectionLabel(section)} {rows.length}</Text>
              {rows.map((entry) => (
                <NeedRow
                  key={entry.key}
                  entry={entry}
                  data={data}
                  showInstance={false}
                  isActiveInstance={entry.instanceId === activeInstance.id}
                  picked={picked.includes(bulkSelectionKey(entry.instanceId, entry.item))}
                  onPick={toggle}
                  onOpen={openEntryCard}
                  onNavigate={(route) => openSourceRoute(entry.instanceId, route)}
                />
              ))}
            </View>
          )
        }) : null}
        {scopedSuggestions.map((entry) => {
          const refs = entry.view.refs ?? []
          const total = entry.view.count ?? 0
          return (
            <Card key={`sugg-${entry.instanceId}`} padding="compact">
              <Text style={{ ...ink, fontWeight: "700" }}>{data.multiInstance ? `${entry.instanceTag} · Context & rules` : "Context & rules"}</Text>
              <Text style={muted}>{total === 1 ? "1 suggestion" : `${total} suggestions`}{refs.length ? ` · ${refs.slice(0, 5).join(" · ")}` : ""}</Text>
              <Button size="sm" variant="secondary" onPress={() => openSourceRoute(entry.instanceId, "/product/context")}>Review</Button>
            </Card>
          )
        })}
        {showSettled ? scopedSettled.map((entry) => (
          <SettledSection
            key={`settled-${entry.instanceId}`}
            view={entry.view}
            writeMode={entry.writeMode}
            busy={!!data.busyKey}
            sourceLabel={data.multiInstance ? entry.instanceTag : undefined}
            onOpen={(id) => openInstanceCard(entry.instanceId, id)}
            onAction={(key, body) => data.runAction(entry.instanceId, key, body)}
          />
        )) : null}
        {groupRefusedByInstance(scopedRefused).map(([instId, rows]) => (
          <RejectedSection
            key={`refused-${instId}`}
            items={rows.map((r) => r.item)}
            writeMode={rows[0]!.writeMode}
            busy={!!data.busyKey}
            sourceLabel={data.multiInstance ? rows[0]!.instanceTag : undefined}
            onOpen={(id) => openInstanceCard(instId, id)}
            onRetry={(id) => { void data.retryRejected(instId, id) }}
            onDismiss={(id) => { void data.dismissRejected(instId, id) }}
          />
        ))}
        {!data.loading && !visible.length && !scopedRefused.length && !(showSettled && settledCount > 0) && !scopedSuggestions.length ? (
          <Card>
            <Text style={{ ...ink, fontWeight: "700" }}>Nothing needs you</Text>
            <Text style={muted}>Approvals, questions, and blocked cards show up here.</Text>
          </Card>
        ) : null}
      </ScrollView>
      <CardDetailSheet cardId={cardId} onClose={() => openCard(null)} onOpen={openCard} />
    </View>
  )
}

function NeedRow({ entry, data, showInstance, isActiveInstance, picked, onPick, onOpen, onNavigate }: {
  entry: MergedNeedEntry
  data: NeedsData
  showInstance: boolean
  isActiveInstance: boolean
  picked: boolean
  onPick: (key: string) => void
  onOpen: (entry: MergedNeedEntry) => void
  onNavigate: (route: string) => void
}) {
  return (
    <NeedCard
      item={entry.item}
      queued={entry.queued}
      writeMode={entry.writeMode}
      decideMode={entry.decideMode}
      readOnlyReason={entry.readOnlyReason}
      instanceId={showInstance ? entry.instanceId : undefined}
      instanceTag={showInstance ? entry.instanceTag : undefined}
      instanceName={showInstance ? entry.instanceName : undefined}
      isActiveInstance={isActiveInstance}
      picked={picked}
      busy={!!data.busyKey}
      onPick={() => onPick(bulkSelectionKey(entry.instanceId, entry.item))}
      onOpen={() => onOpen(entry)}
      onAction={(key, body, channel) => data.runAction(entry.instanceId, key, body, channel)}
      onCancel={(id) => { void data.cancelQueued(entry.instanceId, id) }}
      onNavigate={onNavigate}
    />
  )
}
