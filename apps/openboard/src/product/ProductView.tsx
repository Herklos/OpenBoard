import { useEffect, useState } from "react"
import { Platform, Pressable, ScrollView, Text, View } from "react-native"
import { useLocalSearchParams, useRouter } from "expo-router"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { Pill } from "../components/ui"
import { useTheme } from "../theme"
import { ContextSection } from "./ContextSection"
import { DecisionsSection } from "./DecisionsSection"
import { productTabLabel, type DecisionFilter, type ProductScreen, type SignalStatus } from "./model"
import { SignalsSection } from "./SignalsSection"
import { useProductData } from "./use-product-data"

const TABS: ProductScreen[] = ["signals", "decisions", "context"]

export function ProductView({ screen }: { screen: ProductScreen }) {
  const { theme } = useTheme()
  const router = useRouter()
  const [signalStatus, setSignalStatus] = useState<SignalStatus>("new")
  const [decisionStatus, setDecisionStatus] = useState<DecisionFilter>("all")
  const params = useLocalSearchParams()
  const paramCard = Array.isArray(params.card) ? params.card[0] ?? "" : params.card ?? ""
  const [cardId, setCardId] = useState<string | null>(paramCard || null)
  useEffect(() => { setCardId(paramCard || null) }, [paramCard])
  const data = useProductData(screen, signalStatus, decisionStatus)
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans }
  const muted = { color: theme.colors.ink2, fontFamily: theme.fonts.sans, fontSize: theme.typography.meta.fontSize, lineHeight: theme.typography.meta.lineHeight }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3], maxWidth: 960, width: "100%", alignSelf: "center" }}>
        {Platform.OS === "web" ? <h1 style={{ ...ink, fontSize: 28, margin: 0 }}>Product</h1> : <Text accessibilityRole="header" style={{ ...ink, fontSize: 28, fontWeight: "700" }}>Product</Text>}
        {data.error ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.colors.danger, fontFamily: theme.fonts.sans }}>{data.error}</Text> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2], alignItems: "center" }}>
          {TABS.map((tab) => (
            <Pressable key={tab} accessibilityRole="button" accessibilityState={{ selected: screen === tab }} onPress={() => router.push(tab === "signals" ? "/product/signals" : tab === "decisions" ? "/product/decisions" : "/product/context")}>
              <Pill tone={screen === tab ? "accent" : "neutral"}>{productTabLabel(tab, tab === "context" ? data.pendingCount : 0)}</Pill>
            </Pressable>
          ))}
          <Pressable accessibilityRole="link" onPress={() => router.push("/stats")}>
            <Text style={{ color: theme.colors.accent, fontFamily: theme.fonts.sans }}>Stats</Text>
          </Pressable>
        </View>
        {data.loading && !data.signals.length && !data.decisions.length && !data.context ? <Text style={muted}>Loading…</Text> : null}
        {screen === "signals" ? (
          <SignalsSection status={signalStatus} counts={data.signalCounts} items={data.signals} writeMode={data.writeMode} busyId={data.busyId} actionError={data.actionError} onStatus={setSignalStatus} onOpen={setCardId} onPost={(id, body) => { void data.postSignal(id, body) }} />
        ) : null}
        {screen === "decisions" ? (
          <DecisionsSection status={decisionStatus} counts={data.decisionCounts} items={data.decisions} onStatus={setDecisionStatus} onOpen={setCardId} />
        ) : null}
        {screen === "context" ? (
          <ContextSection context={data.context} rules={data.rules} ruleSuggestions={data.ruleSuggestions} ruleRefused={data.ruleRefused} writeMode={data.writeMode} busyId={data.busyId} actionError={data.actionError} onDecide={(id, action) => { void data.decide(id, action) }} onDeleteNote={(id) => { void data.deleteNote(id) }} onSaved={data.refresh} />
        ) : null}
      </ScrollView>
      <CardDetailSheet cardId={cardId} onClose={() => { setCardId(null); router.setParams({ card: "" }) }} onOpen={setCardId} />
    </View>
  )
}
