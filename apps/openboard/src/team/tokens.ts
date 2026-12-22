import type { Scheme } from "../theme/tokens"

export const scrim: Record<Scheme, string> = { dark: "rgba(0,0,0,0.56)", light: "rgba(16,24,40,0.32)" }

/** ms. Every loop and slide is skipped when Reduce Motion is on. */
export const motion = { pulse: 1400, spin: 800, expand: 160, drawer: 180, sheet: 240, resolved: 4000, skeletonDelay: 300 } as const

/** Agent faces come from avatar.ts, seeded per repo. This file only says how big they are and how status sits on them. */
export const avatar = {
  sizes: { stack: 20, chip: 24, feed: 28, rail: 36, row: 40, card: 44, phoneHero: 64, hero: 72 },
  radius: (size: number, human = false) => (human ? size / 2 : Math.round(size * 0.27)),
  fuseHeight: 3,
  fuseGap: 4,
  /** Status mark, without its 2 px ring. Below 32 it is a plain dot; from 32 it also has a glyph. */
  badge: (size: number) => (size <= 20 ? 6 : size < 32 ? 7 : size < 60 ? 12 : 16),
} as const

export const frame = { hubMax: 1296, feedMax: 1080, profileMax: 1240, logMax: 1364, logColumn: 820, rail: 264, railMini: 76, aside: 320, sideSheet: 720, dialog: 520 } as const
