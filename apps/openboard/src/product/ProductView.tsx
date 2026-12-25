import { useEffect, useState } from "react"
import { useRouter } from "expo-router"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { useRouteCard } from "../components/use-route-card"
import { Button, EmptyState, ErrorState, Page, SegmentedControl, SkeletonCard } from "../components/ui"
import { isOfflineStatus, offlinePageCopy } from "../components/ui/feedback/offline"
import { useInstances } from "../instances/context"
import { ContextSection } from "./context/ContextSection"
import { DecisionsSection } from "./DecisionsSection"
import { productTabLabel, type DecisionFilter, type ProductScreen, type SignalStatus } from "./model"
import { SignalsSection } from "./SignalsSection"
import { useProductData } from "./use-product-data"

const TABS: ProductScreen[] = ["signals", "decisions", "context"]

const PATH: Record<ProductScreen, string> = { signals: "/product/signals", decisions: "/product/decisions", context: "/product/context" }

export function ProductView({ screen }: { screen: ProductScreen }) {
  const router = useRouter()
  const [signalStatus, setSignalStatus] = useState<SignalStatus>("new")
  const [decisionStatus, setDecisionStatus] = useState<DecisionFilter>("all")
  const { cardId, openCard } = useRouteCard(PATH[screen])
  const { generation, status } = useInstances()
  const data = useProductData(screen, signalStatus, decisionStatus)
  const hasData = screen === "signals" ? data.signals.length > 0 : screen === "decisions" ? data.decisions.length > 0 : data.context !== null
  const [loadedOnce, setLoadedOnce] = useState(false)
  useEffect(() => { setLoadedOnce(false) }, [screen, generation])
  useEffect(() => { if (hasData) setLoadedOnce(true) }, [hasData])
  const keepContent = hasData || loadedOnce
  const offline = isOfflineStatus(status)
  const quiet = offline && !keepContent ? ((q) => <EmptyState title={q.title} body={q.body} />)(offlinePageCopy({ hasLoaded: false })) : null
  const err = data.error && !offline ? <ErrorState message={data.error} onRetry={data.refresh} /> : null

  return (
    <div data-product-page="">
      <Page
        title="Product"
        width="wide"
        actions={
          <div className="acts prod-ac">
            <Button variant="secondary" size="sm" onPress={() => router.push("/files")}>Files</Button>
            <Button variant="secondary" size="sm" onPress={() => router.push("/stats")}>Stats</Button>
          </div>
        }
      >
        <div className="prod-stack prod-page" data-product="">
          <div className="prod-sg">
            <SegmentedControl
              accessibilityLabel="Product sections"
              value={screen}
              onChange={(tab) => router.push(PATH[tab])}
              options={TABS.map((tab) => ({ value: tab, label: productTabLabel(tab, tab === "context" ? data.pendingCount : 0) }))}
            />
          </div>

          {data.error && !keepContent ? (quiet ?? err) : data.loading && !keepContent && screen !== "context" ? (
            <SkeletonCard lines={4} />
          ) : (
            <>
              {err}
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
        </div>
      </Page>
      <CardDetailSheet cardId={cardId} onClose={() => openCard(null)} onOpen={openCard} />
    </div>
  )
}
