import { useEffect, useState } from "react"
import { Platform, ScrollView, Text, View } from "react-native"
import type { ButtonVariant } from "../components/ui"
import { Button, Card, Dialog, EmptyState, ErrorState, Input, Pill, SkeletonCard } from "../components/ui"
import { useShellMeta } from "../components/shell/shell-meta"
import { useInstances } from "../instances/context"
import { useTheme, useViewport } from "../theme"
import { CardLifecycleActions } from "./archive/CardLifecycleActions"
import { AttachmentList } from "./attachments"
import { MarkdownBody } from "./card/MarkdownBody"
import { DecisionCalloutView, DecisionHoldView } from "./decision/chrome"
import { decisionBadge } from "./decision/badge"
import { useDecision } from "./decision/use-decision"
import { extractAcceptance, extractCardSummary, extractEvidenceFiles, formatTimelineAt, formatUsage, mergeTimelineEvents, resolveCardActions } from "./card-model"
import { LinkedSection } from "./links/LinkedSection"
import { buildOneTapPayload, cardStatusStage, stageLabel } from "./model"
import { useCardDetail } from "./use-board-data"

const TONE: Record<string, ButtonVariant> = { primary: "accent", danger: "danger", secondary: "secondary" }
type Act = { verb: string; option?: string; needsNote: boolean; label: string; tone?: string; seen?: { phase: string; step: string; pendingHash: string }; hash?: string }
const keyOf = (a: { verb: string; option?: string }) => a.option ?? a.verb
const noteNeed = (a: { verb: string; option?: string; needsNote: boolean }) => a.needsNote && (a.verb === "reject" || a.option === "reject")
const actKey = (a: Act) => a.option ? `${a.verb}:${a.option}` : a.verb
const failedReject = new Map<string, string>()

export function CardDetailSheet({ cardId, onClose, onOpen }: { cardId: string | null; onClose: () => void; onOpen?: (id: string) => void }) {
  const { theme } = useTheme()
  const { detailMode } = useViewport()
  const { write } = useShellMeta()
  const { active } = useInstances()
  const rejectKey = cardId ? `${active.id}:${cardId}` : ""
  const detail = useCardDetail(cardId)
  const record = detail.record
  const c = theme.colors, f = theme.fonts, ty = theme.typography, sp = theme.space
  const ink = { color: c.ink }
  const meta = { color: c.ink2, fontSize: ty.meta.fontSize }
  const gap2 = { gap: sp[2] }, gap3 = { gap: sp[3] }, bold = { ...ink, fontWeight: "700" as const }
  const sectionHead = { color: c.ink, fontSize: 13, fontWeight: "600" as const, letterSpacing: 0.2 }
  const sectionBox = { borderTopWidth: 1, borderTopColor: c.border, paddingTop: sp[3], gap: sp[2] }
  const title = typeof record?.title === "string" ? record.title : cardId ?? "Card"
  const summary = record ? extractCardSummary(record) : ""
  const acceptance = record ? extractAcceptance(record) : []
  const files = record ? extractEvidenceFiles(record) : []
  const usage = record ? formatUsage(record) : ""
  const actions = write && record && !record.archivedAt ? resolveCardActions(record) : []
  const history = record && Array.isArray(record.history) ? record.history as Record<string, unknown>[] : []
  const timeline = mergeTimelineEvents(detail.events, history)
  const parked = record?.parked && typeof record.parked === "object" ? record.parked as { reason?: string; attempts?: number; error?: string; last?: string } : null
  const kind = typeof record?.kind === "string" ? record.kind : typeof record?.type === "string" ? record.type : ""
  const stage = record ? cardStatusStage(record) : ""
  const danger = stage === "failed" || stage === "blocked" || record?.status === "failed" || record?.status === "blocked"
  const showing = Boolean(cardId && record && record.id === cardId && detail.status === "ready")
  const selfDone = stage === "done" || record?.status === "done" || record?.column === "done"
  const badge = record ? decisionBadge(record) : ""
  const gate = useDecision(cardId && showing ? cardId : "", badge)
  const [noteFor, setNoteFor] = useState("")
  const [note, setNote] = useState("")
  useEffect(() => {
    setNoteFor("")
    setNote(rejectKey ? failedReject.get(rejectKey) ?? "" : "")
  }, [rejectKey])
  useEffect(() => { if (actions.length === 0) { setNoteFor(""); setNote(rejectKey ? failedReject.get(rejectKey) ?? "" : "") } }, [actions.length, rejectKey])
  useEffect(() => {
    if (!rejectKey || !showing || gate.retry || gate.hold || badge === "Needs review" || !failedReject.has(rejectKey)) return
    failedReject.delete(rejectKey)
    setNote("")
  }, [rejectKey, showing, gate.retry, gate.hold, badge])
  const openLinked = onOpen ?? (() => {})
  const noteTrim = note.trim()
  const run = (action: Act, asRetry = false) => {
    if (!cardId || detail.busy) return
    const key = keyOf(action)
    const remembered = rejectKey ? failedReject.get(rejectKey) ?? "" : ""
    const stored = noteTrim || (asRetry && noteNeed(action) ? remembered : "")
    if (!asRetry && action.needsNote && noteFor !== key) { setNoteFor(key); return }
    if (noteNeed(action) && !stored) { setNoteFor(key); return }
    if (noteNeed(action) && stored && rejectKey) failedReject.set(rejectKey, stored)
    if (action.verb === "approve" || action.verb === "reject" || asRetry) gate.mark(action.verb === "reject" ? "reject" : "approve")
    void detail.runAction(buildOneTapPayload(cardId, { ...action, ...(stored ? { note: stored } : {}) })).then((result) => {
      if (!result.ok || result.status !== 200) return
      if (rejectKey) failedReject.delete(rejectKey)
      setNoteFor(""); setNote("")
    })
  }
  const retryAction = write && gate.retry
    ? actions.find((a) => a.verb === gate.retry!.id || a.option === gate.retry!.id) ?? null
    : null
  const showRetry = Boolean(write && gate.retry && retryAction)
  const locked = (a: Act) => detail.busy !== null || (noteFor === keyOf(a) && noteNeed(a) && !noteTrim)
  const errText = { color: c.danger }
  const id = String(record?.id ?? cardId)
  const footActions = Platform.OS === "web" && showing && (gate.hold || showRetry || actions.length > 0) ? (
    <div className="drawer-foot" style={{ borderTop: `1px solid ${c.border}`, paddingTop: sp[3], paddingBottom: sp[4], paddingLeft: sp[4], paddingRight: sp[4], marginTop: sp[2], display: "grid", gap: sp[2] }}>
      {gate.hold ? <DecisionHoldView hold={gate.hold} /> : (
        <>
          {!showRetry && actions.length > 0 ? (
            <div style={{ fontSize: 12, fontWeight: 600, color: c.ink2 }}>Choose an option</div>
          ) : null}
          <div className="action-row"><div className="actions" style={{ display: "flex", flexWrap: "wrap", gap: sp[2] }}>
            {showRetry ? (
              <button type="button" className="btn btn-accent" aria-label={gate.retry!.label} onClick={() => run(retryAction!, true)}>{gate.retry!.label}</button>
            ) : null}
            {!showRetry && actions.map((a) => {
              const dis = locked(a)
              return (
                <button key={actKey(a)} type="button" className={a.tone === "primary" ? "btn btn-accent" : a.tone === "danger" ? "btn btn-danger" : "btn btn-secondary"} aria-label={a.label} disabled={dis} onClick={() => run(a)}>{detail.busy === a.verb ? "…" : a.label}</button>
              )
            })}
          </div></div>
        </>
      )}
    </div>
  ) : null

  return (
    <Dialog open={cardId !== null} className="drawer" asSheet={detailMode === "sheet"} onClose={onClose} title={showing && record ? id : "Card"} testID="card-detail" focusSelector="#card-title">
      <ScrollView style={{ maxHeight: detailMode === "sheet" ? 520 : 640 }} contentContainerStyle={{ ...gap3, paddingHorizontal: sp[4], paddingTop: sp[4], paddingBottom: sp[4] }}>
        {Platform.OS === "web" ? (
          <div className="drawer-idrow" style={{ display: "flex", alignItems: "flex-start", gap: sp[2], paddingBottom: sp[2], borderBottom: `1px solid ${c.border}` }}>
            <div style={{ flex: 1, minWidth: 0, display: "grid", gap: 4 }}>
              <span className="idchip" style={{ fontFamily: f.mono, fontSize: ty.meta.fontSize, color: c.ink2 }}>{id}</span>
              <h2 id="card-title" className="drawer-title" tabIndex={-1} style={{ margin: 0, color: c.ink, fontSize: ty.drawer.fontSize, lineHeight: `${ty.drawer.lineHeight}px`, fontWeight: 700, wordBreak: "break-word" }}>{title}</h2>
            </div>
            <button type="button" className="btn btn-ghost btn-icon" style={{ fontSize: 20 }} aria-label="Close" onClick={onClose}>×</button>
          </div>
        ) : null}
        {detail.status === "loading" ? (
          <View style={gap3}>
            <SkeletonCard lines={4} />
          </View>
        ) : null}
        {detail.status === "missing" ? (
          <EmptyState title="Card not found" body="This card may have been deleted or moved." />
        ) : null}
        {detail.status === "error" ? (
          <ErrorState title="Could not load card" message={detail.error!} onRetry={detail.refresh} />
        ) : null}
        {showing && detail.error ? (
          <ErrorState title="Refresh failed" message={detail.error} onRetry={detail.refresh} />
        ) : null}
        {showing && record ? (
          <View style={gap3}>
            {Platform.OS === "web" ? <p className="vh" role="status" aria-live="polite">{gate.live}</p> : null}
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", ...gap2 }}>
              {kind ? <Pill tone="info">{kind}</Pill> : null}
              {Platform.OS === "web" ? (
                <span className={`pill pill-${gate.pill?.tone ?? (danger ? "danger" : "neutral")}`}>{gate.pill?.text ?? (stageLabel(stage) || badge)}</span>
              ) : (
                <Pill tone={gate.pill?.tone ?? (danger ? "danger" : "neutral")}>{gate.pill?.text ?? (stageLabel(stage) || badge)}</Pill>
              )}
            </View>
            {Platform.OS !== "web" ? <Text style={{ ...bold, fontSize: ty.drawer.fontSize, lineHeight: ty.drawer.lineHeight }}>{title}</Text> : null}
            {summary ? <MarkdownBody text={summary} /> : null}
            {gate.callout ? (Platform.OS === "web" ? <DecisionCalloutView callout={gate.callout} /> : (
              <Card tone="warn" padding="compact">
                <Text style={bold}>{gate.callout.title}</Text>
                <Text style={ink}>{gate.callout.body}</Text>
              </Card>
            )) : null}
            {parked ? (
              <Card tone="warn" padding="compact">
                <Text style={{ ...ink, fontWeight: "600" }}>Parked</Text>
                {parked.reason ? <Text style={meta}>{parked.reason}</Text> : null}
                {parked.error ? <Text style={{ ...meta, color: c.danger }}>{parked.error}</Text> : null}
                {typeof parked.attempts === "number" ? <Text style={meta}>{`${parked.attempts} attempts`}</Text> : null}
                {parked.last ? <Text style={meta}>{parked.last}</Text> : null}
              </Card>
            ) : null}
            {noteFor ? (
              <Input value={note} onChangeText={setNote} accessibilityLabel="Note" placeholder="Add a note" />
            ) : null}
            {Platform.OS !== "web" && actions.length ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", ...gap2 }}>
                {actions.map((a) => (
                  <Button key={actKey(a)} variant={TONE[a.tone ?? ""] ?? "secondary"} busy={detail.busy === a.verb} disabled={locked(a)} accessibilityLabel={a.label} onPress={() => run(a)}>{a.label}</Button>
                ))}
              </View>
            ) : null}
            {detail.actionError ? <Text style={errText}>{detail.actionError}</Text> : null}
            {cardId ? <AttachmentList id={cardId} files={Array.isArray(record.attachments) ? record.attachments as { sha256: string; name: string; type?: string; bytes?: number }[] : []} /> : null}
            <LinkedSection relations={record.relations as Record<string, unknown> | undefined} selfDone={Boolean(selfDone)} onOpen={openLinked} />
            {acceptance.length ? (
              <View style={sectionBox}>
                <Text style={sectionHead}>Acceptance</Text>
                {acceptance.map((item) => <Text key={item.text} style={meta}>{`${item.met ? "✓" : "○"} ${item.text}`}</Text>)}
              </View>
            ) : null}
            {usage || files.length ? (
              <View style={sectionBox}>
                <Text style={sectionHead}>Usage & evidence</Text>
                {usage ? <Text style={meta}>{usage}</Text> : null}
                {files.map((file) => <Text key={file} style={{ ...meta, fontFamily: f.mono }}>{file}</Text>)}
              </View>
            ) : null}
            <View style={sectionBox}>
              <Text style={sectionHead}>Timeline</Text>
              {timeline.length ? timeline.map((event) => (
                <Text key={event.seq} style={meta}>{[event.label, formatTimelineAt(event.at)].filter(Boolean).join(" · ")}</Text>
              )) : <Text style={meta}>No events yet.</Text>}
              {detail.truncated ? <Button variant="secondary" size="sm" onPress={detail.loadOlder}>Load older</Button> : null}
            </View>
            {write ? (
              <View style={sectionBox}>
                <CardLifecycleActions cardId={id} title={title} archived={Boolean(record.archivedAt)} running={stage === "running" || record.phase === "leased"} write={write} busy={detail.busy !== null} onAction={async (act, body) => { const res = await detail.runAction({ action: act, id, ...body }); return res.ok }} onDeleted={onClose} />
              </View>
            ) : null}
          </View>
        ) : null}
      </ScrollView>
      {footActions}
    </Dialog>
  )
}
