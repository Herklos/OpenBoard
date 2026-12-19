import assert from "node:assert/strict"
import { test } from "node:test"
import { buttonStyle, cardStyle, dialogStyle, pillStyle } from "../../apps/openboard/src/components/ui/styles.ts"
import { getTheme } from "../../apps/openboard/src/theme/tokens.ts"

const theme = getTheme("dark")
const { colors } = theme

const variants = ["accent", "danger", "secondary", "ghost"] as const
const tones = ["accent", "ok", "warn", "danger", "info", "neutral"] as const

function base(variant: (typeof variants)[number], extra: Record<string, unknown> = {}) {
  return buttonStyle(theme, { variant, size: "md", iconOnly: false, isPhone: false, disabled: false, busy: false, pressed: false, ...extra })
}

test("buttonStyle covers variants, sizes, icon-only, phone, disabled, and pressed", () => {
  const expectFill = {
    accent: { backgroundColor: colors.accent, color: colors.accentInk, borderColor: "transparent" },
    danger: { backgroundColor: colors.danger, color: colors.accentInk, borderColor: "transparent" },
    secondary: { backgroundColor: colors.surface2, color: colors.ink, borderColor: colors.border },
    ghost: { backgroundColor: "transparent", color: colors.ink, borderColor: "transparent" },
  }
  for (const variant of variants) {
    const style = base(variant)
    assert.equal(style.height, 36)
    assert.equal(style.borderRadius, theme.radius.control)
    assert.equal(style.paddingHorizontal, 12)
    assert.equal(style.backgroundColor, expectFill[variant].backgroundColor)
    assert.equal(style.color, expectFill[variant].color)
    assert.equal(style.borderColor, expectFill[variant].borderColor)
    assert.equal(style.borderWidth, variant === "secondary" ? 1 : 0)
    const small = base(variant, { size: "sm" })
    assert.equal(small.height, 32)
    assert.equal(small.paddingHorizontal, 10)
    const phone = base(variant, { isPhone: true, size: "sm" })
    assert.ok(phone.height >= 44)
    const icon = base(variant, { iconOnly: true })
    assert.equal(icon.width, icon.height)
    assert.equal(icon.paddingHorizontal, 0)
    const pressed = base(variant, { pressed: true })
    if (variant === "secondary" || variant === "ghost") assert.equal(pressed.backgroundColor, colors.surface3)
    else assert.equal(pressed.opacity, 0.92)
    assert.notDeepEqual(pressed, style)
  }
  for (const variant of ["secondary", "ghost"] as const) {
    assert.equal(base(variant, { disabled: true }).color, colors.ink3)
  }
  const busy = base("accent", { busy: true })
  assert.equal(busy.pointerEvents, "none")
  assert.equal(base("accent").pointerEvents, "auto")
  assert.equal(base("secondary", { disabled: true }).pointerEvents, "none")
})

test("pillStyle uses soft backgrounds and a 22px pill", () => {
  const expectTone = {
    accent: [colors.accentSoft, colors.accent],
    ok: [colors.okSoft, colors.ok],
    warn: [colors.warnSoft, colors.warn],
    danger: [colors.dangerSoft, colors.danger],
    info: [colors.infoSoft, colors.info],
    neutral: [colors.surface2, colors.ink2],
  }
  for (const tone of tones) {
    const style = pillStyle(theme, tone)
    assert.equal(style.backgroundColor, expectTone[tone][0])
    assert.equal(style.color, expectTone[tone][1])
    assert.equal(style.height, 22)
    assert.equal(style.borderRadius, 999)
  }
})

test("cardStyle covers default, compact, warn, and danger", () => {
  const card = cardStyle(theme, {})
  assert.equal(card.backgroundColor, colors.surface1)
  assert.equal(card.borderColor, colors.border)
  assert.equal(card.borderWidth, 1)
  assert.equal(card.borderRadius, theme.radius.card)
  assert.equal(card.paddingVertical, 16)
  assert.equal(card.paddingHorizontal, 18)
  const compact = cardStyle(theme, { padding: "compact" })
  assert.equal(compact.paddingVertical, 12)
  assert.equal(compact.paddingHorizontal, 12)
  assert.equal(compact.backgroundColor, colors.surface1)
  const warn = cardStyle(theme, { tone: "warn" })
  assert.equal(warn.backgroundColor, colors.warnSoft)
  assert.equal(warn.borderColor, colors.warn)
  const danger = cardStyle(theme, { tone: "danger" })
  assert.equal(danger.backgroundColor, colors.dangerSoft)
  assert.equal(danger.borderColor, colors.danger)
})

test("dialogStyle is a bottom sheet on phone and a centered dialog otherwise", () => {
  const phone = dialogStyle(theme, { isPhone: true })
  assert.equal(phone.alignSelf, "stretch")
  assert.equal(phone.bottom, 0)
  assert.equal(phone.borderTopLeftRadius, 14)
  assert.equal(phone.borderTopRightRadius, 14)
  assert.equal(phone.borderBottomLeftRadius, 0)
  assert.equal(phone.borderBottomRightRadius, 0)
  const desk = dialogStyle(theme, { isPhone: false })
  assert.equal(desk.maxWidth, 600)
  assert.equal(desk.borderRadius, 14)
  assert.equal(desk.borderColor, colors.borderStrong)
  assert.equal(desk.borderWidth, 1)
  assert.equal(desk.alignSelf, "center")
})
