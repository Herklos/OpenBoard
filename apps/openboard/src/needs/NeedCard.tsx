import { useState } from "react"
import { Platform, Pressable, Text, TextInput, View } from "react-native"
import type { InboxItem, NeedItem } from "@openboard/api"
import { Button, Card, Pill } from "../components/ui"
import { skipShellNeed } from "../components/shell/shell-meta"
import { useTheme } from "../theme"
import { buildAnswerPayload, buildApprovePayload, buildCancelPayload, buildChoosePayload, buildRejectPayload, buildRequeuePayload, buildRunnerResumePayload, classifyNeedSection, formatAge, isBulkApprovable, needActionKey, needMeta, needTitle, resolveNeedActions, sectionLabel, type ActionBody } from "./model"

const TONE = { stuck: "warn", approval: "info", blocked: "danger", question: "accent" } as const

export function NeedCard({ item, queued, writeMode, picked, busy, onPick, onOpen, onAction, onCancel, onNavigate }: {
  item: NeedItem
  queued: InboxItem | null
  writeMode: boolean
  picked: boolean
  busy: boolean
  onPick: (id: string) => void
  onOpen: (id: string) => void
  onAction: (key: string, body: ActionBody, channel?: "pause") => Promise<boolean>
  onCancel: (requestId: string) => void
  onNavigate?: (route: string) => void
}) {
  const { theme } = useTheme()
  const [note, setNote] = useState("")
  const [noteFor, setNoteFor] = useState("")
  const [confirmFor, setConfirmFor] = useState("")
  const [answer, setAnswer] = useState("")
  const [localError, setLocalError] = useState("")
  const section = classifyNeedSection(item)
  const actions = resolveNeedActions(item)
  const writes = actions.filter((action) => action.verb !== "navigate")
  const jumps = actions.filter((action) => action.verb === "navigate" && action.route)
  const meta = needMeta(item)
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans }
  const muted = { color: theme.colors.ink2, fontFamily: theme.fonts.sans, fontSize: theme.typography.meta.fontSize, lineHeight: theme.typography.meta.lineHeight }
  const goal = item.goal?.trim() ?? ""
  const acceptance = (item.acceptance ?? []).map((row) => row.text?.trim() ?? "").filter(Boolean)
  const options = item.options ?? []
  const blockers = item.blockers ?? []
  const openable = !/^(provider|runner|login|breaker):/.test(item.id)
  const grouped = Array.isArray(item.sameAs) && item.sameAs.length > 0
  const groupSize = grouped ? (item.sameAs?.length ?? 0) + 1 : 0

  const send = async (key: string, payload: ActionBody | null, needsNote: boolean, channel?: "pause", empty = "Write a note."): Promise<boolean> => {
    if (needsNote && !payload) {
      setLocalError(empty)
      return false
    }
    if (!payload) return false
    setLocalError("")
    const ok = await onAction(key, payload, channel)
    if (!ok) return false
    setNote("")
    setNoteFor("")
    setConfirmFor("")
    setAnswer("")
    return true
  }

  return (
    <Card testID={`need-${item.id}`}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: theme.space[2] }}>
        {writeMode && isBulkApprovable(item) ? (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityLabel={`Select ${item.id}`}
            accessibilityState={{ checked: picked }}
            onPress={() => onPick(item.id)}
            style={{ width: 22, height: 22, borderRadius: 4, borderWidth: 1, borderColor: theme.colors.borderStrong, backgroundColor: picked ? theme.colors.accent : theme.colors.surface1, alignItems: "center", justifyContent: "center" }}
          >
            {picked ? <Text style={{ color: theme.colors.accentInk, fontSize: 14 }}>✓</Text> : null}
          </Pressable>
        ) : null}
        <Pressable accessibilityRole="button" disabled={!openable} onPress={() => { if (openable) onOpen(item.id) }} style={{ flex: 1 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space[2], flexWrap: "wrap" }}>
          <Pill tone="neutral">{item.id}</Pill>
          <Pill tone={TONE[section]}>{sectionLabel(section)}</Pill>
          {typeof item.ageSeconds === "number" ? <Text style={muted}>{formatAge(item.ageSeconds)}</Text> : null}
        </View>
        <Text style={{ ...ink, fontSize: theme.typography.card.fontSize, lineHeight: theme.typography.card.lineHeight, fontWeight: "700", marginTop: theme.space[2] }}>{needTitle(item)}</Text>
        {item.summary ? <Text style={{ ...muted, marginTop: 4 }}>{item.summary}</Text> : null}
        {meta ? <Text style={{ ...muted, marginTop: 4 }}>{meta}</Text> : null}
        </Pressable>
      </View>
      {goal || acceptance.length ? (
        <View style={{ marginTop: theme.space[2], gap: 4 }}>
          {goal ? <Text style={ink}>Goal: {goal}</Text> : null}
          {acceptance.map((text) => <Text key={text} style={muted}>• {text}</Text>)}
        </View>
      ) : null}
      {options.length ? (
        <View style={{ marginTop: theme.space[2], gap: 4 }}>
          {options.map((option) => (
            <Text key={option.id} style={ink}>{option.recommended ? "Recommended · " : ""}{option.label}</Text>
          ))}
        </View>
      ) : null}
      {(item.commands ?? []).length ? (
        <View style={{ marginTop: theme.space[2], gap: 4 }}>
          {item.commands?.map((command) => <Text key={command} style={muted}>{command}</Text>)}
        </View>
      ) : null}
      {blockers.length ? (
        <View style={{ marginTop: theme.space[2], gap: 4 }}>
          {blockers.map((row, index) => (
            <Text key={`${row.kind ?? "blocker"}-${index}`} style={muted}>{row.kind ?? "blocker"} · {row.cause ?? ""}</Text>
          ))}
        </View>
      ) : null}
      {item.question ? (
        <View style={{ marginTop: theme.space[3], gap: theme.space[2] }}>
          <Text style={ink}>{item.question.text}</Text>
          {item.question.why ? <Text style={muted}>{item.question.why}</Text> : null}
          {writeMode ? (
            <TextInput
              value={answer}
              onChangeText={setAnswer}
              placeholder="Your answer"
              accessibilityLabel={`Answer ${item.id}`}
              placeholderTextColor={theme.colors.ink3}
              style={{ borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.radius.control, color: theme.colors.ink, padding: theme.space[2], fontFamily: theme.fonts.sans }}
            />
          ) : null}
          {writeMode ? (
            <Button size="sm" disabled={busy || !answer.trim()} onPress={() => { void send(needActionKey("answer", item.id), buildAnswerPayload(item, answer), true, undefined, "Write an answer.") }}>Answer</Button>
          ) : null}
        </View>
      ) : null}
      {jumps.length ? (
        <View style={{ marginTop: theme.space[3], flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
          {jumps.map((action) => (
            <Button key={`${action.verb}:${action.route}`} size="sm" variant="secondary" disabled={busy} onPress={() => { if (action.route) onNavigate?.(action.route) }}>{action.label}</Button>
          ))}
        </View>
      ) : null}
      {localError ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.colors.danger, fontFamily: theme.fonts.sans, marginTop: theme.space[2] }}>{localError}</Text> : null}
      {writeMode && writes.length && !queued ? (
        <View style={{ marginTop: theme.space[3], gap: theme.space[2] }}>
          {noteFor ? (
            <TextInput
              value={note}
              onChangeText={setNote}
              placeholder="Note"
              accessibilityLabel={`Note for ${item.id}`}
              placeholderTextColor={theme.colors.ink3}
              style={{ borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.radius.control, color: theme.colors.ink, padding: theme.space[2], fontFamily: theme.fonts.sans }}
            />
          ) : null}
          {grouped ? <Text style={{ color: theme.colors.warn, fontFamily: theme.fonts.sans }}>Applies to {groupSize} cards</Text> : null}
          {confirmFor ? <Text style={ink}>Confirm this choice applies to {groupSize} cards, then press the action again.</Text> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
            {writes.map((action) => {
              const option = options.find((row) => row.id === action.option)
              const key = needActionKey(action.verb, item.id, action.option)
              const run = () => {
                if (!writeMode) return
                const wantsNote = action.needsNote || action.optionalNote === true
                if (wantsNote && noteFor !== key) {
                  setNoteFor(key)
                  setLocalError("")
                  return
                }
                if (grouped && (action.verb === "approve" || action.verb === "reject" || action.verb === "choose") && confirmFor !== key) {
                  setConfirmFor(key)
                  setLocalError("")
                  return
                }
                const payload = action.verb === "approve"
                  ? buildApprovePayload(item)
                  : action.verb === "reject"
                    ? buildRejectPayload(item, note)
                    : action.verb === "requeue"
                      ? buildRequeuePayload(item, note)
                      : action.verb === "cancel"
                        ? buildCancelPayload(item, note)
                        : action.verb === "resume"
                        ? buildRunnerResumePayload(item)
                        : buildChoosePayload(item, option ?? { id: action.option ?? "", label: action.label }, note)
                void send(key, payload, action.needsNote, action.channel).then((ok) => {
                  if (ok && action.verb === "approve") skipShellNeed(item.id)
                })
              }
              if (Platform.OS === "web") {
                return (
                  <button
                    key={key}
                    type="button"
                    disabled={busy}
                    data-need-action={action.verb}
                    onClick={run}
                    style={{
                      minHeight: 32,
                      paddingLeft: 10,
                      paddingRight: 10,
                      borderRadius: 8,
                      border: 0,
                      fontWeight: 600,
                      color: action.verb === "reject" ? theme.colors.danger : theme.colors.accentInk,
                      background: action.verb === "reject" ? theme.colors.dangerSoft : action.verb === "approve" || action.verb === "choose" ? theme.colors.accent : theme.colors.surface2,
                    }}
                  >
                    {action.label}
                  </button>
                )
              }
              return (
                <Button
                  key={key}
                  size="sm"
                  variant={action.verb === "reject" ? "danger" : action.verb === "approve" || action.verb === "choose" ? "accent" : "secondary"}
                  disabled={busy}
                  onPress={run}
                >
                  {action.label}
                </Button>
              )
            })}
          </View>
        </View>
      ) : null}
      {!writeMode ? <Text style={{ ...muted, marginTop: theme.space[2] }}>Read-only. Actions are unavailable.</Text> : null}
      {writeMode && queued?.requestId ? (
        <View style={{ marginTop: theme.space[2], flexDirection: "row", alignItems: "center", gap: theme.space[2] }}>
          <Pill tone="warn">Pending</Pill>
          <Button size="sm" variant="ghost" disabled={busy} onPress={() => onCancel(String(queued.requestId))}>Cancel</Button>
        </View>
      ) : null}
    </Card>
  )
}

