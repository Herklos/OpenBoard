export const SHOT_SIZES = [
  [390, 844],
  [768, 1024],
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
  ["needs", "Needs me"],
  ["board", "Board"],
  ["agents", "Agents"],
  ["failures", "Failures"],
  ["roadmap", "Roadmap"],
  ["release", "Release"],
  ["activity", "Activity"],
  ["stats", "Stats"],
] as const

export const SHOT_OVERLAYS = ["drawer", "composer"] as const

export const SHOT_NEED_STATES = ["queued", "stalled", "refused", "reject-validation"] as const
