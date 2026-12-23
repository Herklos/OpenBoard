import * as Haptics from "expo-haptics"
import { createHapticsAdapter, type HapticKind } from "./haptics-core.ts"

export type { HapticKind }

export const triggerHaptic = createHapticsAdapter({
  selection: () => Haptics.selectionAsync(),
  impact: (style) =>
    Haptics.impactAsync(
      style === "medium" ? Haptics.ImpactFeedbackStyle.Medium : Haptics.ImpactFeedbackStyle.Light,
    ),
  notification: (type) =>
    Haptics.notificationAsync(
      type === "success"
        ? Haptics.NotificationFeedbackType.Success
        : type === "warning"
          ? Haptics.NotificationFeedbackType.Warning
          : Haptics.NotificationFeedbackType.Error,
    ),
})
