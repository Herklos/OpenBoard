import { useEffect, useState } from "react"
import { Platform, Pressable, Text, View } from "react-native"
import { ensureTouchTargetSize, computeHitSlop } from "../native/touch-target"
import { useTheme } from "../theme"
import { Dialog, Pill } from "../components/ui"
import { domClass, webAttrs } from "../web-attrs"
import { useInstances } from "./context"
import { isNative } from "./kv-storage"
import { APP_VERSION, statusBadge } from "./store"
import { useShellMeta } from "../components/shell/shell-meta"

function instanceState(status: string): { tone: "ok" | "warn" | "danger" | "info"; word: string } {
  if (status === "connected" || status === "read_only_http" || status === "read_only_scope") return { tone: "ok", word: "" }
  if (status === "connecting" || status === "reconnecting") return { tone: "warn", word: "Reconnecting…" }
  if (status === "version_mismatch") return { tone: "warn", word: "" }
  return { tone: "danger", word: "Offline" }
}

export function InstanceSwitcher({ phone = false }: { compact?: boolean; iconOnly?: boolean; phone?: boolean }) {
  const { theme } = useTheme()
  const { colors } = theme
  const { instances, active, status, switchInstance, removeInstance, setAddOpen } = useInstances()
  const [open, setOpen] = useState(false)
  const [removeFail, setRemoveFail] = useState<{ id: string; msg: string; failedToken?: string } | null>(null)
  const badge = statusBadge(status)
  const needs = useShellMeta().badgeCount
  const touch = Platform.OS !== "web"
  const side = ensureTouchTargetSize(34, touch)
  const slop = touch ? computeHitSlop(34, 34) : undefined

  useEffect(() => {
    if (!open || Platform.OS !== "web" || typeof window === "undefined") return
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false) }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open])

  const state = instanceState(status)
  return (
    <>
      <Pressable
        testID="instance-switcher"
        role="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Board: ${active.name}, ${state.word ? `${state.word}, ` : ""}${badge.label}`}
        onPress={() => setOpen(true)}
        hitSlop={slop}
        style={{ flexDirection: "row", alignItems: "center", minWidth: side, minHeight: side }}
        ref={domClass("ob-inst")}
      >
        <View aria-hidden style={{ width: 8, height: 8, borderRadius: 4, ...(touch ? state.tone === "warn" ? { borderWidth: 2, borderColor: colors.warn } : { backgroundColor: state.tone === "danger" ? colors.danger : state.tone === "info" ? colors.ink3 : colors.ok } : {}) }} ref={domClass("ob-inst-dot")} {...webAttrs({ dataSet: { tone: state.tone } })} />
        <Text ref={domClass("ob-inst-name")} numberOfLines={1} style={touch ? { color: colors.ink, fontSize: 13, fontWeight: "600" } : undefined}>{active.name}{" "}</Text>
        {state.word && !phone ? <Text ref={domClass("ob-inst-word")} style={touch ? { fontSize: 12, fontWeight: "600", color: state.tone === "danger" ? colors.danger : colors.warn } : undefined} {...webAttrs({ dataSet: { tone: state.tone } })}>{state.word}</Text> : null}
        <Text aria-hidden ref={domClass("ob-inst-chev")} style={touch ? { color: colors.ink3, fontSize: 11 } : undefined}>{touch ? "▾" : null}</Text>
      </Pressable>
      <Dialog open={open} onClose={() => { setOpen(false); setRemoveFail(null) }} title="Instances" testID="instance-menu">
        <View style={{ gap: 6 }}>
          {instances.filter((i) => !isNative || i.kind !== "local").map((item) => {
            const b = statusBadge(item.status)
            const selected = item.id === active.id
            return (
              <View key={item.id} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Pressable
                  role="button"
                  aria-current={selected ? "true" : undefined}
                  onPress={() => { switchInstance(item.id); setOpen(false) }}
                  style={{
                    flex: 1,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    paddingVertical: 8,
                    paddingHorizontal: 10,
                    borderRadius: 8,
                    backgroundColor: selected ? colors.accentSoft : colors.surface2,
                  }}
                >
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ fontWeight: "600", fontSize: 13, color: selected ? colors.accent : colors.ink }}>{item.name}</Text>
                    <Text numberOfLines={1} style={{ fontSize: 11, color: colors.ink3 }}>{item.host}</Text>
                  </View>
                  <Pill tone={b.tone}>{`${b.glyph} ${b.label}` + (selected && needs > 0 ? ` · ${needs} need you` : "")}</Pill>
                </Pressable>
                {item.kind === "remote" ? (
                  <Pressable
                    role="button"
                    aria-label={`Remove ${item.name}`}
                    hitSlop={slop}
                    onPress={() => { setRemoveFail(null); void removeInstance(item.id).then((r) => { if (!r.ok && r.error) setRemoveFail({ id: item.id, msg: r.error, failedToken: r.failedToken }) }) }}
                    style={{ minWidth: side, minHeight: side, alignItems: "center", justifyContent: "center", borderRadius: 8 }}
                  >
                    <Text style={{ color: colors.ink3, fontSize: 16 }}>×</Text>
                  </Pressable>
                ) : null}
              </View>
            )
          })}
          {removeFail ? (
            <View role="alert" testID="instance-remove-error" style={{ gap: 6, padding: 8, borderRadius: 8, backgroundColor: colors.surface2 }}>
              <Text style={{ color: colors.danger, fontSize: 12 }}>{removeFail.msg}</Text>
              <Pressable role="button" onPress={() => { const { id, failedToken } = removeFail; setRemoveFail(null); void removeInstance(id, true, failedToken) }}>
                <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>Remove locally anyway</Text>
              </Pressable>
            </View>
          ) : null}
          <View style={{ height: 1, backgroundColor: colors.border, marginVertical: 4 }} />
          {Platform.OS === "web" ? [["/needs", "All instances"], ["", `${active.host} · v${active.version || APP_VERSION} · ${active.scope === "decide" ? "Can decide" : "Read-only"}`], ["/pair", "Pair a phone…"]].map(([href, label]) => href
            ? <a key={href} href={href} ref={domClass("ob-inst-menu-item")} onClick={() => setOpen(false)}>{label}</a>
            : <p key="conn" ref={domClass("ob-inst-conn")}>{label}</p>) : null}
          <Pressable
            testID="add-instance-open"
            role="button"
            onPress={() => { setOpen(false); setAddOpen(true) }}
            style={{ paddingVertical: 10, paddingHorizontal: 10, borderRadius: 8, backgroundColor: colors.surface2 }}
          >
            <Text style={{ color: colors.accent, fontWeight: "600", fontSize: 13 }}>+ Add an instance…</Text>
          </Pressable>
        </View>
      </Dialog>
    </>
  )
}
