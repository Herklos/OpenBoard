import { domClass, webAttrs } from "../../web-attrs"
import type { BoardCard, BoardCardAttention } from "@openboard/api"
import { Button, Card, Pill } from "../../components/ui"
import type { PillTone } from "../../components/ui"
import { useTheme } from "../../theme"
import { attentionLabel, cardTapMode, formatCardCost, formatCardFooter, formatCardReason, formatProgress, buildOneTapPayload } from "../model"

const ATTENTION: Record<BoardCardAttention["tone"], PillTone> = { needs: "info", blocked: "warn", fail: "danger", warn: "warn" }

export function BoardCardItem({ card, onSelect, onAct, busy = false, current = false, write = true }: {
  card: BoardCard; onSelect: (id: string) => void; onAct?: (payload: Record<string, unknown>) => void; busy?: boolean; current?: boolean; write?: boolean
}) {
  const { theme: t } = useTheme()
  const cost = formatCardCost(card.cost), progress = formatProgress(card.progress), footer = formatCardFooter(card)
  const context = [card.ctx?.area?.name, card.ctx?.parent?.title, card.ctx?.release?.name].filter(Boolean).join(" · ")
  const rawAction = card.attention?.action
  const action = rawAction && (write || rawAction.verb === "open") ? rawAction : undefined
  const act = Boolean(write && cardTapMode(action) === "act" && action)
  const g = t.space[2], meta = { color: t.colors.ink3, fontSize: t.typography.meta.fontSize, lineHeight: "16px" }
  const openLabel = `Open ${card.id} ${card.title}`
  return (
    <Card padding="compact">
      <div
        ref={domClass("bcard") as never}
        aria-current={current ? "true" : undefined}
        style={{
          display: "grid",
          gap: g,
          border: "none",
          padding: 0,
          margin: 0,
          background: "transparent",
          minHeight: 0,
          outline: current ? `2px solid ${t.colors.accent}` : undefined,
          outlineOffset: 2,
        }}
      >
        <a
          {...webAttrs({ className: "st" })}
          role="button"
          aria-label={openLabel}
          href={`?card=${card.id}`}
          onClick={(e) => { e.preventDefault(); onSelect(card.id) }}
          onKeyDown={(e) => { if (e.key === " ") { e.preventDefault(); onSelect(card.id) } }}
          style={{ textDecoration: "none", color: "inherit", display: "grid", gap: 4 }}
        >
          <div ref={domClass("bcard-id") as never} style={{ ...meta, fontFamily: t.fonts.mono, color: t.colors.ink2 }}>{`${card.id} `}</div>
          <div ref={domClass("bcard-title") as never} style={{ color: t.colors.ink, fontSize: t.typography.body.fontSize, lineHeight: "20px", fontWeight: 600, wordBreak: "break-word" }}>{card.title}</div>
        </a>
        <div style={{ display: "grid", gap: g }}>
          {context ? <div style={meta}>{context}</div> : null}
          {card.attention ? (
            <div style={{ display: "grid", gap: g, padding: g, borderRadius: t.radius.chip, background: t.colors.surface2 }}>
              <div style={{ display: "flex", alignItems: "center", gap: g, flexWrap: "wrap" }}>
                <Pill tone={ATTENTION[card.attention.tone]}>{attentionLabel(card.attention.tone)}</Pill>
                <span style={{ ...meta, color: t.colors.ink, flexShrink: 1 }}>{formatCardReason(card.id, card.attention.text)}</span>
              </div>
            </div>
          ) : null}
          {card.attachments ? <div ref={domClass("bcard-att") as never} style={meta}>{`${card.attachments} attachment${card.attachments === 1 ? "" : "s"}`}</div> : null}
          {progress ? <div style={meta}>{progress}</div> : null}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: g }}>
            <span style={{ ...meta, flex: 1 }}>{footer}</span>
            {cost.show ? <span style={{ ...meta, color: cost.warn ? t.colors.warn : t.colors.ink2 }}>{cost.text}</span> : null}
          </div>
        </div>
        {action || card.attention?.moreOptions ? (
          <div style={{ display: "flex", flexWrap: "wrap", gap: g, alignItems: "center" }}>
            {action ? <Button size="sm" variant="accent" disabled={busy} onPress={() => { if (act) onAct?.(buildOneTapPayload(card.id, action)); else onSelect(card.id) }}>{action.label}</Button> : null}
            {card.attention?.moreOptions ? <Button size="sm" variant="secondary" onPress={() => onSelect(card.id)}>{`or ${card.attention.moreOptions} other ›`}</Button> : null}
          </div>
        ) : null}
      </div>
    </Card>
  )
}
