import { useEffect, useState } from "react"
import { Platform, Pressable, Text, View } from "react-native"
import { ensureTouchTargetSize, computeHitSlop } from "../native/touch-target"
import { useTheme } from "../theme"
import { Dialog, Pill } from "../components/ui"
import { useInstances } from "./context"
import { isNative } from "./kv-storage"
import { statusBadge } from "./store"

export function InstanceSwitcher({ compact = false, iconOnly = false }: { compact?: boolean; iconOnly?: boolean }) {
  const { theme } = useTheme()
  const { colors, space } = theme
  const { instances, active, status, switchInstance, removeInstance, setAddOpen } = useInstances()
  const [open, setOpen] = useState(false)
  const [removeFail, setRemoveFail] = useState<{ id: string; msg: string; failedToken?: string } | null>(null)
  const badge = statusBadge(status)
  const touch = Platform.OS !== "web"
  const side = ensureTouchTargetSize(34, touch)
  const slop = touch ? computeHitSlop(34, 34) : undefined

  useEffect(() => {
    if (!open || Platform.OS !== "web" || typeof window === "undefined") return
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false) }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open])

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space[1], minWidth: 0, flexShrink: 1 }}>
      <Pressable
        testID="instance-switcher"
        role="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Board: ${active.name}, ${badge.label}`}
        onPress={() => setOpen(true)}
        hitSlop={slop}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: compact ? 6 : 8,
          minHeight: side,
          borderRadius: 8,
          minWidth: side,
          maxWidth: iconOnly ? 120 : compact ? 150 : 220,
        }}
      >
        {!iconOnly ? <Text numberOfLines={1} style={{ color: colors.ink2, fontSize: 13 }}>{active.name}</Text> : null}
        <Text aria-hidden style={{ color: colors.ink3, fontSize: 11 }}>▾</Text>
      </Pressable>
      <Pill tone={badge.tone}>{iconOnly ? badge.glyph : `${badge.glyph} ${badge.label}`}</Pill>
      <Dialog open={open} onClose={() => { setOpen(false); setRemoveFail(null) }} title="Boards" testID="instance-menu">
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
                  <Pill tone={b.tone}>{`${b.glyph} ${b.label}`}</Pill>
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
          <Pressable
            testID="add-instance-open"
            role="button"
            onPress={() => { setOpen(false); setAddOpen(true) }}
            style={{ paddingVertical: 10, paddingHorizontal: 10, borderRadius: 8, backgroundColor: colors.surface2 }}
          >
            <Text style={{ color: colors.accent, fontWeight: "600", fontSize: 13 }}>+ Add instance…</Text>
          </Pressable>
        </View>
      </Dialog>
    </View>
  )
}
