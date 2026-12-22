import { useState } from "react"
import { Platform, Pressable, ScrollView, Text, View } from "react-native"
import { useRouter } from "expo-router"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { useRouteCard } from "../components/use-route-card"
import { Pill } from "../components/ui"
import { useTheme } from "../theme"
import { ContextSection } from "./context/ContextSection"
import { DecisionsSection } from "./DecisionsSection"
import { productTabLabel, type DecisionFilter, type ProductScreen, type SignalStatus } from "./model"
import { SignalsSection } from "./SignalsSection"
import { useProductData } from "./use-product-data"

const TABS: ProductScreen[] = ["signals", "decisions", "context"]

export function ProductView({ screen }: { screen: ProductScreen }) { const { theme } = useTheme()
  const router = useRouter()
  const [signalStatus, setSignalStatus] = useState<SignalStatus>("new")
  const [decisionStatus, setDecisionStatus] = useState<DecisionFilter>("all")
  const path = screen === "signals" ? "/product/signals" : screen === "decisions" ? "/product/decisions" : "/product/context"
  const { cardId, openCard } = useRouteCard(path)
  const data = useProductData(screen, signalStatus, decisionStatus)
  const ink = { color: theme.colors.ink }
  const muted = { color: theme.colors.ink2, fontSize: theme.typography.meta.fontSize }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3], maxWidth: 960, width: "100%", alignSelf: "center" }}>
        {Platform.OS === "web" ? <h1 style={{ ...ink, fontSize: 28, margin: 0 }}>Product</h1> : <Text accessibilityRole="header" style={{ ...ink, fontSize: 28, fontWeight: "700" }}>Product</Text>}
        {data.error ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.colors.danger }}>{data.error}</Text> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2], alignItems: "center" }}>
          <Pressable accessibilityRole="button" onPress={() => router.push("/files")}>
            <Pill tone="neutral">Files</Pill>
          </Pressable>
          {TABS.map((tab) => (
            <Pressable key={tab} accessibilityRole="button" accessibilityState={{ selected: screen === tab }} onPress={() => router.push(tab === "signals" ? "/product/signals" : tab === "decisions" ? "/product/decisions" : "/product/context")}>
              <Pill tone={screen === tab ? "accent" : "neutral"}>{productTabLabel(tab, tab === "context" ? data.pendingCount : 0)}</Pill>
            </Pressable>
          ))}
          <Pressable accessibilityRole="link" onPress={() => router.push("/stats")}>
            <Text style={{ color: theme.colors.accent }}>Stats</Text>
          </Pressable>
        </View>
        {data.loading && !data.signals.length && !data.decisions.length && !data.context ? <Text style={muted}>Loading…</Text> : null}
        {screen === "signals" ? (
          <SignalsSection status={signalStatus} counts={data.signalCounts} items={data.signals} writeMode={data.writeMode} busyId={data.busyId} actionError={data.actionError} onStatus={setSignalStatus} onOpen={openCard} onPost={(id, body) => { void data.postSignal(id, body) }} />
        ) : null}
        {screen === "decisions" ? (
          <DecisionsSection status={decisionStatus} counts={data.decisionCounts} items={data.decisions} onStatus={setDecisionStatus} onOpen={openCard} />
        ) : null}
        {screen === "context" ? (
          <ContextSection context={data.context} rules={data.rules} ruleSuggestions={data.ruleSuggestions} ruleRefused={data.ruleRefused} rulesScan={data.rulesScan} rulesOtherBusy={data.rulesOtherBusy} writeMode={data.writeMode} busyId={data.busyId} actionError={data.actionError} rowErrors={data.rowErrors} contextVersion={data.contextVersion} rulesVersion={data.rulesVersion} rulesRev={data.rulesRev} onDecide={(id, action, body) => data.decide(id, action, body)} onDeleteNote={(id) => { void data.deleteNote(id) }} onSaved={data.refresh} />
        ) : null}
      </ScrollView>
      <CardDetailSheet cardId={cardId} onClose={() => openCard(null)} onOpen={openCard} />
    </View>
  )
}
