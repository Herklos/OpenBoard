import { useEffect, useState } from "react"
import { ScrollView, Text, TextInput, View } from "react-native"
import type { ButtonVariant } from "../components/ui"
import { Button, Card, Dialog, Pill } from "../components/ui"
import { useShellMeta } from "../components/shell/shell-meta"
import { useTheme, useViewport } from "../theme"
import { AttachmentList } from "./attachments"
import { extractAcceptance, extractCardSummary, extractEvidenceFiles, formatTimelineAt, formatUsage, mergeTimelineEvents, resolveCardActions } from "./card-model"
import { LinkedSection } from "./links/LinkedSection"
import { buildOneTapPayload, cardStatusStage, stageLabel } from "./model"
import { useCardDetail } from "./use-board-data"

const TONE: Record<string, ButtonVariant> = { primary: "accent", danger: "danger", secondary: "secondary" }

export function CardDetailSheet({ cardId, onClose, onOpen }: { cardId: string | null; onClose: () => void; onOpen?: (id: string) => void }) {
  const { theme } = useTheme()
  const { detailMode } = useViewport()
  const { write } = useShellMeta()
  const detail = useCardDetail(cardId)
  const record = detail.record
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans }
  const meta = { color: theme.colors.ink2, fontFamily: theme.fonts.sans, fontSize: theme.typography.meta.fontSize, lineHeight: theme.typography.meta.lineHeight }
  const title = typeof record?.title === "string" ? record.title : cardId ?? "Card"
  const summary = record ? extractCardSummary(record) : ""
  const acceptance = record ? extractAcceptance(record) : []
  const files = record ? extractEvidenceFiles(record) : []
  const usage = record ? formatUsage(record) : ""
  const actions = write && record ? resolveCardActions(record) : []
  const history = record && Array.isArray(record.history) ? record.history as Record<string, unknown>[] : []
  const timeline = mergeTimelineEvents(detail.events, history)
  const parked = record?.parked && typeof record.parked === "object" ? record.parked as { reason?: string; attempts?: number; error?: string; last?: string } : null
  const kind = typeof record?.kind === "string" ? record.kind : typeof record?.type === "string" ? record.type : ""
  const stage = record ? cardStatusStage(record) : ""
  const danger = stage === "failed" || stage === "blocked" || record?.status === "failed" || record?.status === "blocked"
  const showing = Boolean(cardId && record && record.id === cardId && detail.status === "ready")
  const selfDone = stage === "done" || record?.status === "done" || record?.column === "done"
  const [noteFor, setNoteFor] = useState("")
  const [note, setNote] = useState("")
  useEffect(() => { setNoteFor(""); setNote("") }, [cardId])
  useEffect(() => { if (actions.length === 0) { setNoteFor(""); setNote("") } }, [actions.length])
  const actionKey = (action: { verb: string; option?: string }) => action.option ?? action.verb
  const noteRequired = (action: { verb: string; option?: string; needsNote: boolean }) => action.needsNote && (action.verb === "reject" || action.option === "reject")
  const openLinked = onOpen ?? (() => {})

  return (
    <Dialog open={cardId !== null} className="drawer" asSheet={detailMode === "sheet"} onClose={onClose} title={showing && record ? String(record.id) : "Card"} testID="card-detail">
      <ScrollView style={{ maxHeight: detailMode === "sheet" ? 520 : 640 }} contentContainerStyle={{ gap: theme.space[3], paddingBottom: theme.space[4] }}>
        {detail.status === "loading" ? <Text style={ink}>Loading card…</Text> : null}
        {detail.status === "missing" ? <Text style={ink}>This card was not found.</Text> : null}
        {detail.status === "error" ? (
          <View style={{ gap: theme.space[2] }}>
            <Text style={{ color: theme.colors.danger, fontFamily: theme.fonts.sans }}>{detail.error}</Text>
            <Button variant="secondary" onPress={detail.refresh}>Retry</Button>
          </View>
        ) : null}
        {showing && detail.error ? (
          <Card tone="warn" padding="compact">
            <View style={{ gap: theme.space[2] }}>
              <Text style={{ color: theme.colors.danger, fontFamily: theme.fonts.sans }}>{detail.error}</Text>
              <Button variant="secondary" size="sm" onPress={detail.refresh}>Retry</Button>
            </View>
          </Card>
        ) : null}
        {showing && record && cardId ? <AttachmentList id={cardId} files={Array.isArray(record.attachments) ? record.attachments as { sha256: string; name: string; type?: string; bytes?: number }[] : []} /> : null}
        {showing && record ? (
          <View style={{ gap: theme.space[3] }}>
            <div className="drawer-idrow">
              <span className="idchip">{String(record.id ?? cardId)}</span>
              <h2 id="card-title" className="drawer-title">{title}</h2>
            </div>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
              <Pill>{String(record.id ?? cardId)}</Pill>
              {kind ? <Pill tone="info">{kind}</Pill> : null}
              {stage ? <Pill tone={danger ? "danger" : "neutral"}>{stageLabel(stage)}</Pill> : null}
            </View>
            <Text style={{ ...ink, fontSize: theme.typography.drawer.fontSize, lineHeight: theme.typography.drawer.lineHeight, fontWeight: "700" }}>{title}</Text>
            {summary ? <Text style={{ ...ink, fontSize: theme.typography.body.fontSize, lineHeight: theme.typography.body.lineHeight }}>{summary}</Text> : null}
            {parked ? (
              <Card tone="warn" padding="compact">
                <Text style={{ ...ink, fontWeight: "600" }}>Parked</Text>
                {parked.reason ? <Text style={meta}>{parked.reason}</Text> : null}
                {parked.error ? <Text style={{ ...meta, color: theme.colors.danger }}>{parked.error}</Text> : null}
                {typeof parked.attempts === "number" ? <Text style={meta}>{`${parked.attempts} attempts`}</Text> : null}
                {parked.last ? <Text style={meta}>{parked.last}</Text> : null}
              </Card>
            ) : null}
            {noteFor ? (
              <TextInput
                value={note}
                onChangeText={setNote}
                accessibilityLabel="Note"
                placeholder="Note"
                placeholderTextColor={theme.colors.ink3}
                style={{
                  minHeight: theme.layout.controlH,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  borderRadius: theme.radius.control,
                  paddingHorizontal: theme.space[3],
                  paddingVertical: theme.space[2],
                  color: theme.colors.ink,
                  backgroundColor: theme.colors.surface1,
                  fontFamily: theme.fonts.sans,
                  fontSize: theme.typography.body.fontSize,
                }}
              />
            ) : null}
            {actions.length ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
                {actions.map((action) => (
                  <Button
                    key={action.option ? `${action.verb}:${action.option}` : action.verb}
                    variant={TONE[action.tone] ?? "secondary"}
                    busy={detail.busy === action.verb}
                    disabled={detail.busy !== null || (noteFor === actionKey(action) && noteRequired(action) && !note.trim())}
                    accessibilityLabel={action.label}
                    onPress={() => {
                      if (!cardId || detail.busy) return
                      const key = actionKey(action)
                      if (action.needsNote && noteFor !== key) { setNoteFor(key); return }
                      const trimmed = note.trim()
                      if (noteRequired(action) && !trimmed) return
                      void detail.runAction(buildOneTapPayload(cardId, { ...action, ...(action.needsNote && trimmed ? { note: trimmed } : {}) })).then((ok) => {
                        if (ok) { setNoteFor(""); setNote("") }
                      })
                    }}
                  >
                    {action.label}
                  </Button>
                ))}
              </View>
            ) : null}
            {detail.actionError ? <Text style={{ color: theme.colors.danger, fontFamily: theme.fonts.sans }}>{detail.actionError}</Text> : null}
            <LinkedSection relations={record.relations as Record<string, unknown> | undefined} selfDone={Boolean(selfDone)} onOpen={openLinked} />
            {acceptance.length ? (
              <View style={{ gap: theme.space[2] }}>
                <Text style={{ ...ink, fontWeight: "700" }}>Acceptance</Text>
                {acceptance.map((item) => (
                  <Text key={item.text} style={meta}>{`${item.met ? "✓" : "○"} ${item.text}`}</Text>
                ))}
              </View>
            ) : null}
            {usage || files.length ? (
              <View style={{ gap: theme.space[1] }}>
                <Text style={{ ...ink, fontWeight: "700" }}>Usage & evidence</Text>
                {usage ? <Text style={meta}>{usage}</Text> : null}
                {files.map((file) => <Text key={file} style={{ ...meta, fontFamily: theme.fonts.mono }}>{file}</Text>)}
              </View>
            ) : null}
            <View style={{ gap: theme.space[2] }}>
              <Text style={{ ...ink, fontWeight: "700" }}>Timeline</Text>
              {timeline.length ? timeline.map((event) => (
                <Text key={event.seq} style={meta}>{[event.label, formatTimelineAt(event.at)].filter(Boolean).join(" · ")}</Text>
              )) : <Text style={meta}>No events yet.</Text>}
              {detail.truncated ? <Button variant="secondary" size="sm" onPress={detail.loadOlder}>Load older</Button> : null}
            </View>
          </View>
        ) : null}
      </ScrollView>
    </Dialog>
  )
}
