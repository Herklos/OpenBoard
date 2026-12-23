import { useEffect, useState } from "react"
import { Platform, ScrollView, Text, TextInput, View } from "react-native"
import type { ButtonVariant } from "../components/ui"
import { Button, Card, Dialog, Pill } from "../components/ui"
import { useShellMeta } from "../components/shell/shell-meta"
import { useInstances } from "../instances/context"
import { useTheme, useViewport } from "../theme"
import { CardLifecycleActions } from "./archive/CardLifecycleActions"
import { AttachmentList } from "./attachments"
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

export function CardDetailSheet({ cardId, onClose, onOpen }: { cardId: string | null; onClose: () => void; onOpen?: (id: string) => void }) { const { theme } = useTheme()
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
  useEffect(() => { setNoteFor("")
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
  const run = (action: Act, asRetry = false) => { if (!cardId || detail.busy) return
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
  const errBanner = (msg: string, sm?: boolean) => (
    <View style={gap2}>
      <Text style={errText}>{msg}</Text>
      <Button variant="secondary" size={sm ? "sm" : undefined} onPress={detail.refresh}>Retry</Button>
    </View>
  )
  const id = String(record?.id ?? cardId)
  const footActions = Platform.OS === "web" && showing ? (
    <div className="drawer-foot">
      {gate.hold ? <DecisionHoldView hold={gate.hold} /> : (
        <div className="action-row"><div className="actions">
          {showRetry ? (
            <button type="button" className="btn btn-accent" aria-label={gate.retry!.label} onClick={() => run(retryAction!, true)}>{gate.retry!.label}</button>
          ) : null}
          {!showRetry && actions.map((a) => (
            <button key={actKey(a)} type="button" className={a.tone === "primary" ? "btn btn-accent" : a.tone === "danger" ? "btn btn-danger" : "btn btn-ghost"} aria-label={a.label} disabled={locked(a)} onClick={() => run(a)}>{detail.busy === a.verb ? "…" : a.label}</button>
          ))}
        </div></div>
      )}
    </div>
  ) : null

  return (
    <Dialog open={cardId !== null} className="drawer" asSheet={detailMode === "sheet"} onClose={onClose} title={showing && record ? id : "Card"} testID="card-detail" focusSelector="#card-title">
      <ScrollView style={{ maxHeight: detailMode === "sheet" ? 520 : 640 }} contentContainerStyle={{ ...gap3, paddingBottom: sp[4] }}>
        {Platform.OS === "web" ? (
          <div className="drawer-idrow">
            <span className="idchip">{id}</span>
            <h2 id="card-title" className="drawer-title" tabIndex={-1}>{title}</h2>
            <button type="button" className="btn btn-ghost btn-icon" aria-label="Close" onClick={onClose}>×</button>
          </div>
        ) : null}
        {detail.status === "loading" ? <Text style={ink}>Loading card…</Text> : null}
        {detail.status === "missing" ? <Text style={ink}>This card was not found.</Text> : null}
        {detail.status === "error" ? errBanner(detail.error!) : null}
        {showing && detail.error ? <Card tone="warn" padding="compact">{errBanner(detail.error, true)}</Card> : null}
        {showing && record && cardId ? <AttachmentList id={cardId} files={Array.isArray(record.attachments) ? record.attachments as { sha256: string; name: string; type?: string; bytes?: number }[] : []} /> : null}
        {showing && record ? (
          <View style={gap3}>
            {Platform.OS === "web" ? <p className="vh" role="status" aria-live="polite">{gate.live}</p> : null}
            <View style={{ flexDirection: "row", flexWrap: "wrap", ...gap2 }}>
              <Pill>{id}</Pill>
              {kind ? <Pill tone="info">{kind}</Pill> : null}
              {Platform.OS === "web" ? (
                <span className={`pill pill-${gate.pill?.tone ?? (danger ? "danger" : "neutral")}`}>{gate.pill?.text ?? (stageLabel(stage) || badge)}</span>
              ) : (
                <Pill tone={gate.pill?.tone ?? (danger ? "danger" : "neutral")}>{gate.pill?.text ?? (stageLabel(stage) || badge)}</Pill>
              )}
            </View>
            <Text style={{ ...bold, fontSize: ty.drawer.fontSize, lineHeight: ty.drawer.lineHeight }}>{title}</Text>
            <CardLifecycleActions cardId={id} title={title} archived={Boolean(record.archivedAt)} running={stage === "running" || record.phase === "leased"} write={write} busy={detail.busy !== null} onAction={async (act, body) => { const res = await detail.runAction({ action: act, id, ...body }); return res.ok }} onDeleted={onClose} />
            {summary ? <Text style={{ ...ink, fontSize: ty.body.fontSize }}>{summary}</Text> : null}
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
              <TextInput value={note} onChangeText={setNote} accessibilityLabel="Note" placeholder="Note" placeholderTextColor={c.ink3} style={{ minHeight: theme.layout.controlH, borderWidth: 1, borderColor: c.border, borderRadius: theme.radius.control,
                paddingHorizontal: sp[3], paddingVertical: sp[2], color: c.ink, backgroundColor: c.surface1, fontSize: ty.body.fontSize,
              }} />
            ) : null}
            {Platform.OS !== "web" && actions.length ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", ...gap2 }}>
                {actions.map((a) => (
                  <Button key={actKey(a)} variant={TONE[a.tone ?? ""] ?? "secondary"} busy={detail.busy === a.verb} disabled={locked(a)} accessibilityLabel={a.label} onPress={() => run(a)}>{a.label}</Button>
                ))}
              </View>
            ) : null}
            {detail.actionError ? <Text style={errText}>{detail.actionError}</Text> : null}
            <LinkedSection relations={record.relations as Record<string, unknown> | undefined} selfDone={Boolean(selfDone)} onOpen={openLinked} />
            {acceptance.length ? (
              <View style={gap2}>
                <Text style={bold}>Acceptance</Text>
                {acceptance.map((item) => <Text key={item.text} style={meta}>{`${item.met ? "✓" : "○"} ${item.text}`}</Text>)}
              </View>
            ) : null}
            {usage || files.length ? (
              <View style={{ gap: sp[1] }}>
                <Text style={bold}>Usage & evidence</Text>
                {usage ? <Text style={meta}>{usage}</Text> : null}
                {files.map((file) => <Text key={file} style={{ ...meta, fontFamily: f.mono }}>{file}</Text>)}
              </View>
            ) : null}
            <View style={gap2}>
              <Text style={bold}>Timeline</Text>
              {timeline.length ? timeline.map((event) => (
                <Text key={event.seq} style={meta}>{[event.label, formatTimelineAt(event.at)].filter(Boolean).join(" · ")}</Text>
              )) : <Text style={meta}>No events yet.</Text>}
              {detail.truncated ? <Button variant="secondary" size="sm" onPress={detail.loadOlder}>Load older</Button> : null}
            </View>
          </View>
        ) : null}
      </ScrollView>
      {footActions}
    </Dialog>
  )
}
