import { StyleSheet } from "react-native"
import type { Theme } from "../theme/tokens"
import type { ViewportInfo } from "../theme/viewport"
import { avatar, frame } from "./tokens"

export function teamStyles(theme: Theme, vp: ViewportInfo) {
  const { colors: c, space: s, radius: r, typography: t, layout, fonts } = theme
  const phone = vp.isPhone
  const touch = phone ? layout.controlHTouch : layout.controlH
  const mono = { fontFamily: fonts.mono, ...t.row }
  const cardBox = { backgroundColor: c.surface1, borderColor: c.border, borderWidth: 1, borderRadius: r.card } as const
  const callout = (backgroundColor: string, borderColor: string) =>
    ({ flexDirection: "row", alignItems: phone ? "stretch" : "center", flexWrap: "wrap", gap: s[3], backgroundColor, borderColor, borderWidth: 1, borderRadius: r.banner, paddingVertical: 10, paddingLeft: 14, paddingRight: 12 }) as const

  return StyleSheet.create({
    // hub
    hub: { width: "100%", maxWidth: frame.hubMax, alignSelf: "center", paddingHorizontal: phone ? s[4] : vp.isWide ? layout.pagePadX : s[5], paddingTop: phone ? 14 : layout.pagePadY, paddingBottom: 40, gap: phone ? 14 : s[5] },
    strip: { ...cardBox, flexDirection: phone ? "column" : "row", flexWrap: phone ? "nowrap" : "wrap", alignItems: phone ? "stretch" : "center", gap: phone ? s[3] : s[5], paddingVertical: 14, paddingHorizontal: phone ? s[4] : 18 },
    stripRule: { backgroundColor: c.border, ...(phone ? { height: 1 } : { width: 1, alignSelf: "stretch" }) },
    slot: { flexDirection: "row", alignItems: "center", gap: 6, padding: 4, paddingRight: 10, borderRadius: r.control, backgroundColor: c.surface2, flex: phone ? 1 : undefined },
    ticks: { flexDirection: "row", flex: 1, gap: 2 },
    tick: { flex: 1, height: 10, borderRadius: 2, backgroundColor: c.surface3 },
    tickOn: { backgroundColor: c.ink2 },
    tickFull: { backgroundColor: c.warn },
    liveGrid: { flexDirection: vp.isWide ? "row" : "column", gap: s[4] },
    liveCard: { ...cardBox, flex: vp.isWide ? 1 : undefined, padding: phone ? s[4] : 18, gap: s[3], justifyContent: "space-between" },
    liveCardLow: { borderColor: c.danger },
    steps: { backgroundColor: c.bg, borderColor: c.border, borderWidth: 1, borderRadius: r.control, paddingVertical: 6, paddingHorizontal: s[3] },
    step: { flexDirection: "row", alignItems: "center", gap: s[2], minHeight: 28 },
    group: { ...cardBox, overflow: "hidden" },
    row: { flexDirection: phone ? "column" : "row", alignItems: phone ? "stretch" : "center", gap: phone ? 10 : vp.isWide ? s[4] : 14, paddingVertical: 14, paddingHorizontal: phone ? s[4] : 18 },
    rowRule: { borderBottomWidth: 1, borderBottomColor: c.border },
    rowHover: { backgroundColor: c.surface2 },
    rowActions: { flexDirection: "row", gap: phone ? s[2] : s[1], paddingLeft: phone ? 52 : 0 },
    // avatar
    tile: { alignItems: "center", justifyContent: "center" },
    fuse: { height: avatar.fuseHeight, marginTop: avatar.fuseGap, borderRadius: 2, backgroundColor: c.surface3, overflow: "hidden" },
    fuseDashes: { flexDirection: "row", gap: 3, marginTop: avatar.fuseGap },
    fuseDash: { flex: 1, height: avatar.fuseHeight, borderRadius: 2, backgroundColor: c.borderStrong },
    badge: { position: "absolute", top: -4, right: -4, borderRadius: r.pill, borderWidth: 2, alignItems: "center", justifyContent: "center" },
    // banner
    bannerWarn: callout(c.warnSoft, c.warn),
    bannerDanger: callout(c.dangerSoft, c.danger),
    bannerInfo: callout(c.infoSoft, c.info),
    bannerOk: callout(c.okSoft, c.ok),
    // profile
    split: { flex: 1, flexDirection: "row", alignItems: "stretch" },
    rail: { width: vp.isWide ? frame.rail : frame.railMini, backgroundColor: c.surface1, borderRightWidth: 1, borderRightColor: c.border, paddingVertical: s[4], paddingHorizontal: s[3], gap: 2 },
    railItem: { flexDirection: "row", alignItems: "center", gap: s[3], paddingVertical: s[2], paddingHorizontal: 10, borderRadius: r.banner },
    railItemOn: { backgroundColor: c.surface3 },
    profile: { flex: 1, maxWidth: frame.profileMax, paddingHorizontal: phone ? s[4] : vp.isWide ? layout.pagePadX : s[5], paddingTop: phone ? s[4] : layout.pagePadY, paddingBottom: 40, gap: 18 },
    tabs: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: c.border },
    tab: { flex: phone ? 1 : undefined, height: 44, paddingHorizontal: phone ? s[1] : 14, alignItems: "center", justifyContent: "center", borderBottomWidth: 2, borderBottomColor: "transparent", marginBottom: -1 },
    tabOn: { borderBottomColor: c.accent },
    columns: { flexDirection: vp.isWide ? "row" : "column", alignItems: vp.isWide ? "flex-start" : "stretch", gap: s[4] },
    columnMain: { flex: vp.isWide ? 1 : undefined, minWidth: 0, gap: s[4] },
    columnAside: { width: vp.isWide ? frame.aside : undefined, gap: s[4] },
    card: { ...cardBox, paddingVertical: phone ? 14 : s[4], paddingHorizontal: phone ? s[4] : s[5], gap: s[2] },
    actionBar: { flexDirection: "row", gap: s[2], paddingTop: 10, paddingHorizontal: s[4], backgroundColor: c.surface1, borderTopWidth: 1, borderTopColor: c.border },
    // log
    logRow: { flexDirection: "row", gap: s[3] },
    logTime: { width: 44, paddingTop: 4, textAlign: "right", color: c.ink3, fontVariant: ["tabular-nums"], ...t.meta },
    prose: { color: c.ink, fontSize: phone ? 14 : 15, lineHeight: phone ? 22 : 24 },
    thinking: { color: c.ink2, ...t.row },
    briefing: { backgroundColor: c.surface2, borderRadius: r.banner },
    tools: { ...cardBox, borderRadius: r.control, overflow: "hidden" },
    toolsFailed: { borderColor: c.danger },
    toolRule: { borderTopWidth: 1, borderTopColor: c.border },
    toolRow: { flexDirection: "row", alignItems: "center", gap: s[2], minHeight: phone ? 44 : 38, paddingHorizontal: 10 },
    toolRowHover: { backgroundColor: c.surface2 },
    toolVerb: { color: c.ink, fontWeight: "600", ...t.row },
    toolTarget: { flex: 1, minWidth: 0, color: c.ink2, ...mono },
    toolMeta: { color: c.ink3, fontVariant: ["tabular-nums"], ...t.meta },
    toolPanel: { gap: s[2], paddingTop: s[1], paddingHorizontal: phone ? s[2] : 10, paddingBottom: phone ? s[2] : 10 },
    code: { backgroundColor: c.surface2, borderRadius: r.control, overflow: "hidden" },
    codeText: { color: c.ink, ...mono },
    diffLine: { flexDirection: "row", minWidth: "100%" },
    diffAdd: { backgroundColor: c.okSoft },
    diffDel: { backgroundColor: c.dangerSoft },
    diffNo: { width: 36, paddingRight: s[2], textAlign: "right", color: c.ink3, ...mono },
    diffSign: { width: 14, ...mono },
    crash: { backgroundColor: c.dangerSoft, borderColor: c.danger, borderWidth: 1, borderRadius: r.card, padding: s[4], gap: s[3] },
    verdict: { backgroundColor: c.surface2, borderColor: c.ok, borderWidth: 1, borderRadius: r.card, padding: s[4], gap: 10 },
    jump: { position: "absolute", bottom: s[4], alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 6, height: touch, paddingHorizontal: s[4], borderRadius: r.pill, borderWidth: 1, borderColor: c.borderStrong, backgroundColor: c.surface3, boxShadow: theme.shadows.dialog },
    // sheets
    sideSheet: { position: "absolute", top: 0, right: 0, bottom: 0, width: frame.sideSheet, maxWidth: "100%", backgroundColor: c.surface1, borderLeftWidth: 1, borderLeftColor: c.borderStrong, boxShadow: theme.shadows.dialog },
    bottomSheet: { backgroundColor: c.surface1, borderTopLeftRadius: r.dialog, borderTopRightRadius: r.dialog },
    dialog: { width: frame.dialog, maxWidth: "100%", padding: s[5], gap: 14, backgroundColor: c.surface1, borderWidth: 1, borderColor: c.borderStrong, borderRadius: r.dialog, boxShadow: theme.shadows.dialog },
    option: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: phone ? 52 : 44, paddingVertical: 6, paddingHorizontal: 10, borderRadius: r.control },
    optionOn: { backgroundColor: c.accentSoft },
    scope: { flex: phone ? undefined : 1, flexDirection: "row", gap: 10, paddingVertical: 10, paddingHorizontal: s[3], borderRadius: r.control, borderWidth: 1, borderColor: c.borderStrong },
    scopeOn: { borderColor: c.accent, backgroundColor: c.accentSoft },
  })
}
