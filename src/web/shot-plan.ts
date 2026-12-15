export const SHOT_SIZES = [
  [390, 844],
  [820, 900],
  [1280, 800],
] as const

export const SHOT_THEMES = ["light", "dark"] as const

export const SHOT_HOME = ["idle", "running"] as const

export const SHOT_HOME_SIZES = [
  [390, 844],
  [1280, 800],
] as const

export const SHOT_ACTIVITY = ["all", "problems", "drawer"] as const

export const SHOT_ACTIVITY_SIZES = [
  [390, 844],
  [1280, 800],
] as const

export const SHOT_SCREENS = [
  ["home", "Home"],
  ["needs", "Needs me"],
  ["board", "Board"],
  ["tasks", "Tasks"],
  ["specs", "Specs"],
  ["activity", "Activity"],
  ["stats", "Stats"],
  ["agents", "Agents"],
] as const

export const SHOT_OVERLAYS = ["card", "decision", "composer", "search", "states"] as const

export const SHOT_NEED_STATES = ["queued", "stalled", "refused", "reject-validation"] as const

export const SHOT_DRAWER_STATES = ["blocked", "running", "review", "done"] as const

export const SHOT_DRAWER_SIZES = [
  [1280, 800],
  [390, 844],
] as const
