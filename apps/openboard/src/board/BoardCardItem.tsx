import { Platform, Pressable, Text, View } from "react-native"
import { domClass, webAttrs } from "../web-attrs"
import type { BoardCard, BoardCardAttention } from "@openboard/api"
import { Button, Card, Pill } from "../components/ui"
import type { PillTone } from "../components/ui"
import { useTheme } from "../theme"
import { attentionLabel, cardTapMode, formatCardCost, formatCardFooter, formatCardReason, formatProgress, buildOneTapPayload } from "./model"

const ATTENTION: Record<BoardCardAttention["tone"], PillTone> = {
  needs: "info",
  blocked: "warn",
  fail: "danger",
  warn: "warn",
}

export function BoardCardItem({ card, onSelect, onAct, busy = false, current = false, write = true }: {
  card: BoardCard
  onSelect: (id: string) => void
  onAct?: (payload: Record<string, unknown>) => void
  busy?: boolean
  current?: boolean
  write?: boolean
}) {
  const { theme } = useTheme()
  const cost = formatCardCost(card.cost)
  const progress = formatProgress(card.progress)
  const footer = formatCardFooter(card)
  const context = [card.ctx?.area?.name, card.ctx?.parent?.title, card.ctx?.release?.name].filter(Boolean).join(" · ")
  const action = write ? card.attention?.action : undefined
  const act = Boolean(write && cardTapMode(action) === "act" && action)
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans, fontSize: theme.typography.body.fontSize, lineHeight: theme.typography.body.lineHeight }
  const meta = { color: theme.colors.ink3, fontFamily: theme.fonts.sans, fontSize: theme.typography.meta.fontSize, lineHeight: theme.typography.meta.lineHeight }

  return (
    <Card padding="compact">
      <View ref={domClass("bcard")} aria-current={current ? "true" : undefined} style={{ gap: theme.space[2], outlineWidth: current ? 2 : 0, outlineStyle: "solid", outlineOffset: 2, outlineColor: theme.colors.accent }}>
      {Platform.OS === "web" ? <a {...webAttrs({ className: "st" })} aria-label={`Open ${card.id} ${card.title}`} href={`?card=${card.id}`} onClick={(event) => { event.preventDefault(); onSelect(card.id) }} style={{ position: "absolute", width: 1, height: 1, overflow: "hidden" }}>{card.id}</a> : null}
      <Pressable accessibilityRole="button" onPress={() => onSelect(card.id)}>
        <View style={{ gap: theme.space[2] }}>
          <Text ref={domClass("bcard-id")} style={{ ...meta, fontFamily: theme.fonts.mono, color: theme.colors.ink2 }}>{card.id}</Text>
          <Text ref={domClass("bcard-title")} style={{ ...ink, fontWeight: "600" }}>{card.title}</Text>
        </View>
      </Pressable>
      <View style={{ gap: theme.space[2] }}>
          {context ? <Text style={meta}>{context}</Text> : null}
          {card.attention ? (
            <View style={{ gap: theme.space[2], padding: theme.space[2], borderRadius: theme.radius.chip, backgroundColor: theme.colors.surface2 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space[2], flexWrap: "wrap" }}>
                <Pill tone={ATTENTION[card.attention.tone]}>{attentionLabel(card.attention.tone)}</Pill>
                <Text style={{ ...meta, color: theme.colors.ink, flexShrink: 1 }}>{formatCardReason(card.id, card.attention.text)}</Text>
              </View>
            </View>
          ) : null}
          {card.attachments ? <Text ref={domClass("bcard-att")} style={meta}>{`${card.attachments}`}{card.attachments === 1 ? " attachment" : " attachments"}</Text> : null}
          {progress ? <Text style={meta}>{progress}</Text> : null}
          <View style={{ flexDirection: "row", justifyContent: "space-between", gap: theme.space[2] }}>
            <Text style={{ ...meta, flex: 1 }}>{footer}</Text>
            {cost.show ? <Text style={{ ...meta, color: cost.warn ? theme.colors.warn : theme.colors.ink2 }}>{cost.text}</Text> : null}
          </View>
        </View>
      {action || card.attention?.moreOptions ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2], alignItems: "center" }}>
          {action ? (
            <Button size="sm" variant="accent" disabled={busy} onPress={() => { if (act) onAct?.(buildOneTapPayload(card.id, action)); else onSelect(card.id) }}>
              {action.label}
            </Button>
          ) : null}
          {card.attention?.moreOptions ? (
            <Button size="sm" variant="secondary" onPress={() => onSelect(card.id)}>
              {`or ${card.attention.moreOptions} other ›`}
            </Button>
          ) : null}
        </View>
      ) : null}
      </View>
    </Card>
  )
}
