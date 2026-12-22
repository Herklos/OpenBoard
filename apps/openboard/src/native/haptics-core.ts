export type HapticKind =
  | "selection"
  | "impact_light"
  | "impact_medium"
  | "success"
  | "warning"
  | "error"

export type HapticsDriver = {
  selection: () => Promise<void>
  impact: (style: "light" | "medium") => Promise<void>
  notification: (type: "success" | "warning" | "error") => Promise<void>
}

export type HapticsTrigger = (kind: HapticKind) => Promise<void>

export function createHapticsAdapter(driver: HapticsDriver): HapticsTrigger {
  return async (kind: HapticKind) => {
    try {
      if (kind === "selection") { await driver.selection(); return }
      if (kind === "impact_light") { await driver.impact("light"); return }
      if (kind === "impact_medium") { await driver.impact("medium"); return }
      await driver.notification(kind)
    } catch {
      // Hardware or simulator may not support haptics.
    }
  }
}

export const noopHaptics: HapticsTrigger = async () => {}
