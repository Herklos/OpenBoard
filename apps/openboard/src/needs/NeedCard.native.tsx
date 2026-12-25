import { useState } from "react"
import { Platform, Pressable, Text, TextInput, View } from "react-native"
import type { InboxItem, NeedItem } from "@openboard/api"
import { Button, Card, Pill } from "../components/ui"
import { skipShellNeed } from "../components/shell/shell-meta"
import { triggerHaptic } from "../native/haptics"
import { useTheme } from "../theme"
import { describeReadOnlyReason, isWarnReadOnly, type ReadOnlyReason } from "./merged"
import { buildAnswerPayload, buildApprovePayload, buildCancelPayload, buildChoosePayload, buildRejectPayload, buildRequeuePayload, buildRunnerResumePayload, classifyNeedSection, formatAge, isBulkApprovable, needActionKey, needDetailLines, needMeta, needTitle, resolveNeedActions, sectionLabel, visibleNeedWrites, type ActionBody } from "./model"

const TONE = { stuck: "warn", approval: "info", blocked: "danger", question: "accent" } as const

export function NeedCard({ item, queued, writeMode, decideMode, readOnlyReason, instanceId, instanceTag, instanceName, isActiveInstance = true, picked, busy, onPick, onOpen, onAction, onCancel, onNavigate }: {
  item: NeedItem
  queued: InboxItem | null
  writeMode: boolean
  decideMode?: boolean
  readOnlyReason?: ReadOnlyReason | null
  instanceId?: string
  instanceTag?: string
  instanceName?: string
  isActiveInstance?: boolean
  picked: boolean
  busy: boolean
  onPick: (id: string) => void
  onOpen: (id: string) => void
  onAction: (key: string, body: ActionBody, channel?: "pause") => Promise<boolean>
  onCancel: (requestId: string) => void
  onNavigate?: (route: string) => void
}) {
  const { theme } = useTheme()
  const c = theme.colors, ty = theme.typography, sp = theme.space
  const [note, setNote] = useState("")
  const [noteFor, setNoteFor] = useState("")
  const [confirmFor, setConfirmFor] = useState("")
  const [answer, setAnswer] = useState("")
  const [localError, setLocalError] = useState("")
  const [menuOpen, setMenuOpen] = useState(false)
  const section = classifyNeedSection(item)
  const actions = resolveNeedActions(item)
  const canDecideAction = decideMode ?? writeMode
  const writes = visibleNeedWrites(actions, writeMode, canDecideAction)
  const jumps = actions.filter((a) => a.verb === "navigate" && a.route)
  const meta = needMeta(item)
  const ink = { color: c.ink }
  const muted = { color: c.ink2, fontSize: ty.meta.fontSize }
  const gap2 = { gap: sp[2] }, mt2 = { marginTop: sp[2] }, mt3 = { marginTop: sp[3] }, stack = { marginTop: sp[2], gap: 4 }
  const wrap = { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: sp[2] }
  const input = { borderWidth: 1, borderColor: c.border, borderRadius: 8, color: c.ink, padding: sp[2] }
  const goal = item.goal?.trim() ?? ""
  const acceptance = (item.acceptance ?? []).map((row) => row.text?.trim() ?? "").filter(Boolean)
  const options = item.options ?? []
  const blockers = item.blockers ?? []
  const openable = !/^(provider|runner|login|breaker):/.test(item.id)
  const grouped = Array.isArray(item.sameAs) && item.sameAs.length > 0
  const groupSize = grouped ? (item.sameAs?.length ?? 0) + 1 : 0

  const send = async (key: string, payload: ActionBody | null, needsNote: boolean, channel?: "pause", empty = "Write a note."): Promise<boolean> => {
    if (needsNote && !payload) { setLocalError(empty); return false }
    if (!payload) return false
    setLocalError("")
    const ok = await onAction(key, payload, channel)
    void triggerHaptic(ok ? "success" : "error")
    if (!ok) return false
    setNote(""); setNoteFor(""); setConfirmFor(""); setAnswer("")
    return true
  }

  return (
    <Card testID={instanceId ? `need-${instanceId}-${item.id}` : `need-${item.id}`}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: sp[3] }}>
        {canDecideAction && isBulkApprovable(item) ? (
          <Pressable accessibilityRole="checkbox" accessibilityLabel={`Select ${item.id}`} accessibilityState={{ checked: picked }} onPress={() => onPick(item.id)}
            style={{ width: 20, height: 20, borderRadius: 6, borderWidth: 1.5, borderColor: picked ? c.accent : c.borderStrong, backgroundColor: picked ? c.accent : c.surface2, alignItems: "center", justifyContent: "center" }}>
            {picked ? <Text style={{ color: c.accentInk, fontSize: 12 }}>✓</Text> : null}
          </Pressable>
        ) : null}
        <View style={{ flex: 1 }}>
        <Pressable accessibilityRole="button" disabled={!openable} onPress={() => { if (openable) onOpen(item.id) }}>
          <View style={{ flexDirection: "row", alignItems: "center", ...gap2, flexWrap: "wrap" }}>
            {instanceTag ? <Pill tone="neutral">{instanceTag}</Pill> : null}
            <Pill tone="neutral">{item.id}</Pill>
            {instanceName ? <Text style={muted}>{instanceName}</Text> : null}
            <Pill tone={TONE[section]}>{sectionLabel(section)}</Pill>
            {typeof item.ageSeconds === "number" ? <Text style={muted}>{formatAge(item.ageSeconds)}</Text> : null}
          </View>
          <Text style={{ ...ink, fontSize: ty.card.fontSize, lineHeight: ty.card.lineHeight, fontWeight: "700", ...mt2 }}>{needTitle(item)}</Text>
          {needDetailLines(item).map((line) => <Text key={line} style={{ ...muted, marginTop: 4 }}>{line}</Text>)}
          {meta ? <Text style={{ ...muted, marginTop: 4 }}>{meta}</Text> : null}
        </Pressable>
      {goal || acceptance.length ? (
        <View style={stack}>
          {goal ? <Text style={ink}>Goal: {goal}</Text> : null}
          {acceptance.map((text) => <Text key={text} style={muted}>• {text}</Text>)}
        </View>
      ) : null}
      {options.length ? (
        <View style={stack}>{options.map((option) => <Text key={option.id} style={ink}>{option.recommended ? "Recommended · " : ""}{option.label}</Text>)}</View>
      ) : null}
      {blockers.length ? (
        <View style={stack}>{blockers.map((row, index) => <Text key={`${row.kind ?? "blocker"}-${index}`} style={muted}>{row.kind ?? "blocker"} · {row.cause ?? ""}</Text>)}</View>
      ) : null}
      {item.question ? (
        <View style={{ ...mt3, ...gap2 }}>
          <Text style={ink}>{item.question.text}</Text>
          {item.question.why ? <Text style={muted}>{item.question.why}</Text> : null}
          {writeMode ? <TextInput value={answer} onChangeText={setAnswer} placeholder="Your answer" accessibilityLabel={`Answer ${item.id}`} placeholderTextColor={c.ink3} style={input} /> : null}
          {writeMode ? <Button size="sm" disabled={busy || !answer.trim()} onPress={() => { void send(needActionKey("answer", item.id), buildAnswerPayload(item, answer), true, undefined, "Write an answer.") }}>Answer</Button> : null}
        </View>
      ) : null}
      {jumps.length ? (
        <View style={{ ...mt3, ...wrap }}>
          {jumps.map((action) => (
            <Button key={`${action.verb}:${action.route}`} size="sm" variant="secondary" disabled={busy} onPress={() => { if (action.route) onNavigate?.(action.route) }}>{action.label}</Button>
          ))}
        </View>
      ) : null}
      {localError ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: c.danger, ...mt2 }}>{localError}</Text> : null}
      {canDecideAction && writes.length && !queued ? (
        <View style={{ ...mt3, ...gap2 }}>
          {noteFor ? <TextInput value={note} onChangeText={setNote} placeholder="Note" accessibilityLabel={`Note for ${item.id}`} placeholderTextColor={c.ink3} style={input} /> : null}
          {grouped ? <Text style={{ color: c.warn }}>Applies to {groupSize} cards</Text> : null}
          {confirmFor ? <Text style={ink}>Confirm this choice applies to {groupSize} cards, then press the action again.</Text> : null}
          <View style={{ ...wrap, alignItems: "center", width: "100%" }}>
            {writes.map((action) => {
              const option = options.find((row) => row.id === action.option)
              const key = needActionKey(action.verb, item.id, action.option)
              const accent = action.verb === "approve" || action.verb === "choose"
              const run = () => {
                if (!canDecideAction) return
                if ((action.needsNote || action.optionalNote === true) && noteFor !== key) { setNoteFor(key); setLocalError(""); return }
                if (grouped && (action.verb === "approve" || action.verb === "reject" || action.verb === "choose") && confirmFor !== key) {
                  setConfirmFor(key); setLocalError(""); return
                }
                const payload = action.verb === "approve" ? buildApprovePayload(item)
                  : action.verb === "reject" ? buildRejectPayload(item, note)
                  : action.verb === "requeue" ? buildRequeuePayload(item, note)
                  : action.verb === "cancel" ? buildCancelPayload(item, note)
                  : action.verb === "resume" ? buildRunnerResumePayload(item)
                  : buildChoosePayload(item, option ?? { id: action.option ?? "", label: action.label }, note)
                void send(key, payload, action.needsNote, action.channel).then((ok) => {
                  if (ok && action.verb === "approve" && isActiveInstance) skipShellNeed(item.id)
                })
              }
              if (Platform.OS === "web") {
                return <button key={key} type="button" disabled={busy} data-need-action={action.verb} onClick={run} className={accent ? "btn btn-accent" : "btn btn-secondary"}>{action.label}</button>
              }
              return <Button key={key} size="sm" variant={accent ? "accent" : "secondary"} disabled={busy} onPress={run}>{action.label}</Button>
            })}
            <View style={{ marginLeft: "auto", position: "relative" }}>
              {Platform.OS === "web" ? (
                <button type="button" className="btn btn-ghost btn-icon" aria-label="More actions" aria-expanded={menuOpen ? "true" : "false"} data-need-more="" onClick={() => setMenuOpen((v) => !v)}>⋯</button>
              ) : (
                <Button size="sm" variant="ghost" accessibilityLabel="More actions" onPress={() => setMenuOpen((v) => !v)}>⋯</Button>
              )}
              {menuOpen ? (
                Platform.OS === "web" ? (
                  <div role="menu" className="menu need-more-menu" style={{ position: "absolute", right: 0, top: "100%", zIndex: 5, minWidth: 200, padding: 6, borderRadius: 8, border: `1px solid ${c.border}`, background: c.surface1 }}>
                    {(item.commands ?? []).slice(0, 1).map((command) => (
                      <button key={command} type="button" role="menuitem" className="btn btn-ghost" style={{ width: "100%", justifyContent: "flex-start" }} onClick={() => { void navigator.clipboard?.writeText(command); setMenuOpen(false) }}>Copy terminal command</button>
                    ))}
                    {!(item.commands ?? []).length ? (
                      <button type="button" role="menuitem" className="btn btn-ghost" style={{ width: "100%", justifyContent: "flex-start" }} onClick={() => { void navigator.clipboard?.writeText(`openboard show ${item.id}`); setMenuOpen(false) }}>Copy terminal command</button>
                    ) : null}
                    {openable ? <button type="button" role="menuitem" className="btn btn-ghost" style={{ width: "100%", justifyContent: "flex-start" }} onClick={() => { setMenuOpen(false); onOpen(item.id) }}>Open the card</button> : null}
                  </div>
                ) : (
                  <View style={{ position: "absolute", right: 0, top: 36, zIndex: 5, minWidth: 200, padding: sp[1], borderRadius: 8, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1, gap: 4 }}>
                    <Button size="sm" variant="ghost" onPress={() => { const cmd = (item.commands ?? [])[0] ?? `openboard show ${item.id}`; void navigator.clipboard?.writeText(cmd); setMenuOpen(false) }}>Copy terminal command</Button>
                    {openable ? <Button size="sm" variant="ghost" onPress={() => { setMenuOpen(false); onOpen(item.id) }}>Open the card</Button> : null}
                  </View>
                )
              ) : null}
            </View>
          </View>
        </View>
      ) : null}
      {!canDecideAction || readOnlyReason ? (
        <Text testID={instanceId ? `need-readonly-${instanceId}-${item.id}` : `need-readonly-${item.id}`}
          style={{ color: isWarnReadOnly(readOnlyReason) ? c.warn : c.ink2, fontSize: ty.meta.fontSize, ...mt2 }}>
          {describeReadOnlyReason(readOnlyReason ?? "local_read_only")}
        </Text>
      ) : null}
      {writeMode && queued?.requestId ? (
        <View style={{ ...mt2, flexDirection: "row", alignItems: "center", ...gap2 }}>
          <Pill tone="warn">Pending</Pill>
          <Button size="sm" variant="ghost" disabled={busy} onPress={() => onCancel(String(queued.requestId))}>Cancel</Button>
        </View>
      ) : null}
        </View>
      </View>
    </Card>
  )
}
