import { useEffect, useMemo, useState } from "react"
import { useLocalSearchParams, useRouter } from "expo-router"
import { Platform, Pressable, ScrollView, Text, View } from "react-native"
import type { NeedItem } from "@openboard/api"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { skipShellNeed } from "../components/shell/shell-meta"
import { Button, Card, Pill } from "../components/ui"
import { useTheme, useViewport } from "../theme"
import { NeedCard } from "./NeedCard"
import { RejectedSection } from "./RejectedSection"
import { SettledSection } from "./SettledSection"
import { buildApprovePayload, buildNeedFilters, classifyNeedSection, formatAge, isBulkApprovable, needActionKey, oldestAgeSeconds, runBulkApprove, sectionLabel, type NeedSection } from "./model"
import { useNeedsData } from "./use-needs-data"

const SECTIONS: NeedSection[] = ["stuck", "approval", "blocked", "question"]

export function NeedsView() {
  const { theme } = useTheme()
  const { isPhone } = useViewport()
  const router = useRouter()
  const data = useNeedsData()
  const [filter, setFilter] = useState("all")
  const [picked, setPicked] = useState<string[]>([])
  const params = useLocalSearchParams()
  const paramCard = Array.isArray(params.card) ? params.card[0] ?? "" : params.card ?? ""
  const [cardId, setCardId] = useState<string | null>(paramCard || null)
  useEffect(() => { setCardId(paramCard || null) }, [paramCard])
  useEffect(() => {
    if (Platform.OS !== "web") return
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null
      const button = target?.closest("button, [role='button']")
      if (!button || (button.textContent || "").trim() !== "Approve") return
      const card = button.closest("[data-testid^='need-']")
      const id = card?.getAttribute("data-testid")?.slice(5) || ""
      if (id) skipShellNeed(id)
    }
    document.addEventListener("click", onClick, true)
    return () => document.removeEventListener("click", onClick, true)
  }, [])
  const settledCount = data.settled?.rows?.length ?? 0
  const filters = buildNeedFilters(data.items, settledCount)
  const active = filters.some((row) => row.id === filter) ? filter : (filters[0]?.id ?? "all")
  const visible = active === "all" || active === "settled" ? data.items : data.items.filter((item) => classifyNeedSection(item) === active)
  const showNeeds = active !== "settled"
  const showSettled = active === "all" || active === "settled"
  const queuedIds = new Set(data.queued.map((row) => row.targetId).filter(Boolean))
  const pending = data.items.filter((item) => !queuedIds.has(item.id))
  const oldest = oldestAgeSeconds(pending)
  const count = pending.length
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans }
  const muted = { color: theme.colors.ink2, fontFamily: theme.fonts.sans, fontSize: theme.typography.meta.fontSize, lineHeight: theme.typography.meta.lineHeight }
  const selected = useMemo(() => data.items.filter((item) => picked.includes(item.id) && isBulkApprovable(item)), [data.items, picked])
  const suggestions = data.suggestions
  const refs = suggestions?.refs ?? []

  const toggle = (id: string) => setPicked((prev) => prev.includes(id) ? prev.filter((row) => row !== id) : [...prev, id])

  const approveSelected = () => {
    if (data.actionsLocked()) return { failed: [] as string[] }
    const batch = selected
    return runBulkApprove(batch.map((item) => item.id), batch, (item) => data.runAction(needActionKey("approve", item.id), buildApprovePayload(item)))
      .then(({ failed }) => {
        setPicked(failed)
        return { failed }
      })
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      <ScrollView contentContainerStyle={{ paddingHorizontal: isPhone ? theme.space[4] : theme.layout.pagePadX, paddingVertical: theme.layout.pagePadY, gap: theme.space[3], maxWidth: isPhone ? undefined : 960, width: "100%", alignSelf: "center" }}>
        <View style={{ gap: 4 }}>
          <Text accessibilityRole="header" style={{ ...ink, fontSize: theme.typography.section.fontSize + (isPhone ? 4 : 8), lineHeight: theme.typography.section.lineHeight + 8, fontWeight: "700" }}>Needs me</Text>
          <Text style={muted}>{count} waiting{oldest !== null ? ` · oldest ${formatAge(oldest)}` : ""}</Text>
        </View>
        {data.error ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.colors.danger, fontFamily: theme.fonts.sans }}>{data.error}</Text> : null}
        {data.actionError ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.colors.danger, fontFamily: theme.fonts.sans }}>{data.actionError}</Text> : null}
        {data.loading && !data.items.length ? <Text style={muted}>Loading…</Text> : null}
        {!data.writeMode && !data.loading ? <Text style={muted}>Read-only. Actions are unavailable.</Text> : null}
        {filters.length > 1 ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
            {filters.map((row) => (
              <Pressable key={row.id} accessibilityRole="button" accessibilityLabel={`${row.label} ${row.count}`} accessibilityState={{ selected: active === row.id }} onPress={() => setFilter(row.id)}>
                <Pill tone={active === row.id ? "accent" : "neutral"}>{`${row.label} ${row.count}`}</Pill>
              </Pressable>
            ))}
          </View>
        ) : null}
        {selected.length && data.writeMode ? (
          <Card padding="compact">
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: theme.space[2] }}>
              <Text style={ink}>{selected.length} selected</Text>
              <Button size="sm" disabled={!!data.busyKey} onPress={() => { void approveSelected() }}>Approve</Button>
            </View>
          </Card>
        ) : null}
        {showNeeds ? SECTIONS.map((section) => {
          const rows = visible.filter((item) => classifyNeedSection(item) === section)
          if (!rows.length || (active !== "all" && active !== section)) return null
          return (
            <View key={section} style={{ gap: theme.space[2] }}>
              <Text style={{ ...ink, fontWeight: "700" }}>{sectionLabel(section)} {rows.length}</Text>
              {rows.map((item) => (
                <NeedRow key={item.id} item={item} data={data} picked={picked.includes(item.id)} onPick={toggle} onOpen={setCardId} onNavigate={(route) => router.push(route)} />
              ))}
            </View>
          )
        }) : null}
        {suggestions && (suggestions.count ?? 0) > 0 ? (
          <Card padding="compact">
            <Text style={{ ...ink, fontWeight: "700" }}>Context & rules</Text>
            <Text style={muted}>{(suggestions.count ?? 0) === 1 ? "1 suggestion" : `${suggestions.count} suggestions`}{refs.length ? ` · ${refs.slice(0, 5).join(" · ")}` : ""}</Text>
            <Button size="sm" variant="secondary" onPress={() => router.push("/product/context")}>Review</Button>
          </Card>
        ) : null}
        {showSettled ? (
          <SettledSection view={data.settled} writeMode={data.writeMode} busy={!!data.busyKey} onOpen={setCardId} onAction={data.runAction} />
        ) : null}
        <RejectedSection items={data.refused} writeMode={data.writeMode} busy={!!data.busyKey} onOpen={setCardId} onRetry={data.retryRejected} onDismiss={data.dismissRejected} />
        {!data.loading && !visible.length && !data.refused.length && !(showSettled && data.settled?.rows?.length) && !((data.suggestions?.count ?? 0) > 0) ? (
          <Card>
            <Text style={{ ...ink, fontWeight: "700" }}>Nothing needs you</Text>
            <Text style={muted}>Approvals, questions, and blockers will show up here.</Text>
          </Card>
        ) : null}
      </ScrollView>
      <CardDetailSheet cardId={cardId} onClose={() => { setCardId(null); router.setParams({ card: "" }) }} />
    </View>
  )
}

function NeedRow({ item, data, picked, onPick, onOpen, onNavigate }: {
  item: NeedItem
  data: ReturnType<typeof useNeedsData>
  picked: boolean
  onPick: (id: string) => void
  onOpen: (id: string) => void
  onNavigate: (route: string) => void
}) {
  const queued = data.queued.find((row) => row.targetId === item.id) ?? null
  return (
    <NeedCard
      item={item}
      queued={queued}
      writeMode={data.writeMode}
      picked={picked}
      busy={!!data.busyKey}
      onPick={onPick}
      onOpen={onOpen}
      onAction={data.runAction}
      onCancel={(id) => { void data.cancelQueued(id) }}
      onNavigate={onNavigate}
    />
  )
}
