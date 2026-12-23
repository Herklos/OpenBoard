import { Platform, Pressable, Text, View } from "react-native"
import { Button, Card, Pill } from "../components/ui"
import type { BoardInstance } from "../instances/store"
import { computeHitSlop, ensureTouchTargetSize } from "../native/touch-target"
import { useTheme } from "../theme"
import { describeReadOnlyReason, resolveReadOnlyReason, type ExcludedInstanceNotice, type InstanceFilterChip } from "./merged"

export function InstanceNeedsBar({
  chips,
  selectedId,
  onSelect,
  excluded,
  selectedInstance,
  selectedWriteMode,
  onPairAgain,
}: {
  chips: InstanceFilterChip[]
  selectedId: string
  onSelect: (id: string) => void
  excluded: ExcludedInstanceNotice[]
  selectedInstance: BoardInstance | null
  selectedWriteMode: boolean
  onPairAgain: () => void
}) {
  const { theme } = useTheme()
  const c = theme.colors, sp = theme.space, ty = theme.typography
  const touch = Platform.OS !== "web"
  const chipSide = ensureTouchTargetSize(32, touch)
  const chipSlop = touch ? computeHitSlop(32, 32) : undefined
  const selectedReason = selectedInstance ? resolveReadOnlyReason(selectedInstance, selectedWriteMode) : null
  if (!chips.length && !excluded.length && !selectedReason) return null

  return (
    <View style={{ gap: sp[2] }}>
      {chips.length > 1 ? (
        <View testID="instance-filter-chips" style={{ flexDirection: "row", flexWrap: "wrap", gap: sp[2] }}>
          {chips.map((chip) => {
            const active = selectedId === chip.id
            const text = chip.tag ? `${chip.tag} ${chip.label} ${chip.count}` : `${chip.label} ${chip.count}`
            return (
              <Pressable
                key={chip.id}
                testID={`instance-chip-${chip.id}`}
                accessibilityRole="button"
                accessibilityLabel={text}
                accessibilityState={{ selected: active }}
                onPress={() => onSelect(chip.id)}
                hitSlop={chipSlop}
                style={{ minHeight: chipSide, minWidth: chipSide, justifyContent: "center" }}
              >
                <Pill tone={active ? "accent" : "neutral"}>{text}</Pill>
              </Pressable>
            )
          })}
        </View>
      ) : null}
      {selectedInstance && selectedReason ? (
        <View
          testID="instance-readonly-banner"
          role="status"
          style={{
            paddingHorizontal: sp[3],
            paddingVertical: sp[2],
            borderRadius: theme.radius.control,
            borderWidth: 1,
            borderColor: c.border,
            backgroundColor: c.surface2,
          }}
        >
          <Text style={{ color: selectedReason === "reconnecting" || selectedReason === "unreachable" || selectedReason === "version_mismatch" ? c.warn : c.ink2, fontSize: ty.meta.fontSize }}>
            {selectedInstance.name}: {describeReadOnlyReason(selectedReason)}
          </Text>
        </View>
      ) : null}
      {excluded.map((row) => (
        <Card key={row.instanceId} testID={`excluded-instance-${row.instanceId}`} padding="compact">
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: sp[2], flexWrap: "wrap" }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: sp[2], flex: 1 }}>
              <Pill tone={row.status === "revoked" ? "danger" : "warn"}>{row.instanceTag}</Pill>
              <Text style={{ color: c.ink, fontSize: ty.meta.fontSize, flex: 1 }}>{row.message}</Text>
            </View>
            <Button size="sm" variant="secondary" onPress={onPairAgain}>{row.actionLabel}</Button>
          </View>
        </Card>
      ))}
    </View>
  )
}
