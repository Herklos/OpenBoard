import { useEffect, useState } from "react"
import { View } from "react-native"
import { useRouter } from "expo-router"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { useRouteCard } from "../components/use-route-card"
import { Button, ErrorState, Page, SegmentedControl, SkeletonCard } from "../components/ui"
import { useInstances } from "../instances/context"
import { useTheme } from "../theme"
import { ContextSection } from "./context/ContextSection"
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
  const path = screen === "signals" ? "/product/signals" : screen === "decisions" ? "/product/decisions" : "/product/context"
  const { cardId, openCard } = useRouteCard(path)
  const { generation } = useInstances()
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
            <ErrorState message={data.error} onRetry={data.refresh} />
          ) : data.loading && !keepContent && screen !== "context" ? (
            <SkeletonCard lines={4} />
          ) : (
            <>
              {data.error ? <ErrorState message={data.error} onRetry={data.refresh} /> : null}
              {screen === "signals" ? (
                <SignalsSection status={signalStatus} counts={data.signalCounts} items={data.signals} writeMode={data.writeMode} busyId={data.busyId} actionError={data.actionError} onStatus={setSignalStatus} onOpen={openCard} onPost={(id, body) => { void data.postSignal(id, body) }} />
              ) : null}
              {screen === "decisions" ? (
                <DecisionsSection status={decisionStatus} counts={data.decisionCounts} items={data.decisions} onStatus={setDecisionStatus} onOpen={openCard} />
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
