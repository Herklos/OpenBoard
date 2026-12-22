/**
 * Deterministic agent avatars. Pure TypeScript: no imports, no DOM, no Math.random, no trigonometry.
 *
 *   traits = prng(hash32(repoSeed + ":" + agentKey))   topper, mouth, marking, collar, pattern (custom roles: head and eyes too)
 *   cast   = prng(hash32(repoSeed + ":cast"))          deals the eight built-in roles different colours, heads and eyes
 *
 * The same seed and key give byte-identical SVG on every engine. Colours are the same in dark and light,
 * so an agent looks like itself everywhere. Everything is drawn on a 48 x 48 grid.
 */
export const AVATAR_VERSION = "v1"

export type AvatarProps = Record<string, string | number>
export type AvatarNode = { tag: "path" | "rect" | "circle" | "ellipse" | "g"; props: AvatarProps; children?: AvatarNode[] }
/** mini: face only. chip: + topper. card: + mouth and marking. hero: + collar and pattern. */
export type AvatarDetail = "mini" | "chip" | "card" | "hero"
export type AvatarTraits = { palette: number; head: number; eyes: number; topper: number; mouth: number; mark: number; collar: number; pattern: number }

/** Deal order is part of the format. Never reorder or insert; a new built-in role is dealt like a custom one. */
export const CAST_ROLES = ["orchestrator", "planner", "builder", "reviewer", "qa", "roadmapper", "releaser", "strategist"] as const

export const PALETTES = [
  { name: "brick", tile: "#bf5e64", shade: "#a1434a", face: "#ffebea", ink: "#301718", pop: "#56e5d2" },
  { name: "clay", tile: "#c2714a", shade: "#a4562f", face: "#feece4", ink: "#2f190e", pop: "#4fe0f9" },
  { name: "ochre", tile: "#ae7d38", shade: "#926219", face: "#faeee1", ink: "#2b1c08", pop: "#73d6ff" },
  { name: "olive", tile: "#868437", shade: "#6c6a18", face: "#f1f2e1", ink: "#212108", pop: "#b0c5ff" },
  { name: "moss", tile: "#5a8544", shade: "#416b2a", face: "#eaf4e5", ink: "#162410", pop: "#d8b7ff" },
  { name: "jade", tile: "#429576", shade: "#227a5c", face: "#e3f5ed", ink: "#09251b", pop: "#faacf0" },
  { name: "teal", tile: "#2d8a8b", shade: "#006f70", face: "#e0f5f5", ink: "#012525", pop: "#ffa7c6" },
  { name: "sky", tile: "#3492b4", shade: "#067798", face: "#e1f4fc", ink: "#05232e", pop: "#ffab98" },
  { name: "denim", tile: "#3e79bf", shade: "#225ea2", face: "#e6f1ff", ink: "#112032", pop: "#ffb674" },
  { name: "iris", tile: "#7271c8", shade: "#5957aa", face: "#edefff", ink: "#1c1d32", pop: "#eec563" },
  { name: "orchid", tile: "#9c6fc2", shade: "#8154a5", face: "#f4ecfc", ink: "#241a2e", pop: "#cbd36f" },
  { name: "rose", tile: "#b65d90", shade: "#984376", face: "#fcebf3", ink: "#2d1723", pop: "#8ae2a0" },
] as const
type Palette = (typeof PALETTES)[number]

/* ---------- hash and PRNG: 32-bit integer maths only, so Hermes, JSC and V8 agree ---------- */

/** FNV-1a over UTF-16 code units, then a murmur3 finaliser. */
export function hash32(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i)
    h = Math.imul(h ^ (unit & 0xff), 0x01000193)
    h = Math.imul(h ^ (unit >>> 8), 0x01000193)
  }
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

/** mulberry32. Returns integers in [0, n). */
export function prng(seed: number): (n: number) => number {
  let a = seed >>> 0
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) % n
  }
}

function deal(size: number, next: (n: number) => number): number[] {
  const cards = Array.from({ length: size }, (_, i) => i)
  for (let i = size - 1; i > 0; i--) {
    const j = next(i + 1), held = cards[i]!
    cards[i] = cards[j]!
    cards[j] = held
  }
  return cards
}

/* ---------- identity ---------- */

/** One role, one key. A second session of the same role is "builder#2": same colour, its own face. */
export const agentKey = (role: string, slot = 1): string => {
  const base = role.trim().toLowerCase()
  return slot > 1 ? `${base}#${slot}` : base
}

export const detailFor = (size: number): AvatarDetail => (size <= 20 ? "mini" : size <= 30 ? "chip" : size < 60 ? "card" : "hero")

export function avatarTraits(repoSeed: string, key: string): AvatarTraits {
  const role = key.split("#")[0]!, builtIn = (CAST_ROLES as readonly string[]).indexOf(role)
  const cast = prng(hash32(`${repoSeed}:cast`))
  const colours = deal(PALETTES.length, cast), heads = deal(HEADS.length, cast), looks = deal(EYES.length, cast)
  const next = prng(hash32(`${repoSeed}:${key}`))
  // Draw order is part of the format: append new traits at the end.
  const topper = next(TOPPERS.length), mouth = next(MOUTHS.length), mark = next(MARKS.length)
  const collar = next(COLLARS.length), pattern = next(PATTERNS.length)
  let head = next(HEADS.length), eyes = next(EYES.length)
  if (builtIn < 0) {
    // Custom roles share the four colours no built-in role ever gets. Slots of one role share its colour.
    const spare = hash32(`${repoSeed}:${role}`) % (PALETTES.length - CAST_ROLES.length)
    return { palette: colours[CAST_ROLES.length + spare]!, head, eyes, topper, mouth, mark, collar, pattern }
  }
  const dealtHead = heads[builtIn]!, dealtEyes = looks[builtIn]!
  if (key === role) { head = dealtHead; eyes = dealtEyes }
  else if (head === dealtHead) head = (head + 1) % HEADS.length // builder#2 never wears builder's head
  return { palette: colours[builtIn]!, head, eyes, topper, mouth, mark, collar, pattern }
}

/* ---------- parts ---------- */

const el = (tag: AvatarNode["tag"], props: AvatarProps): AvatarNode => ({ tag, props })
const circle = (cx: number, cy: number, r: number, fill: string): AvatarNode => el("circle", { cx, cy, r, fill })
const rect = (x: number, y: number, width: number, height: number, rx: number, fill: string): AvatarNode => el("rect", { x, y, width, height, rx, fill })
const path = (d: string, fill: string): AvatarNode => el("path", { d, fill })
const stroke = (d: string, color: string, strokeWidth: number): AvatarNode => el("path", { d, fill: "none", stroke: color, strokeWidth, strokeLinecap: "round", strokeLinejoin: "round" })
/** A shape with its own colour as outline: rounded corners without arc maths. */
const soft = (d: string, fill: string): AvatarNode => el("path", { d, fill, stroke: fill, strokeWidth: 5, strokeLinejoin: "round" })

/** top: where a topper sits. eye: eye line. gap: half the distance between the eyes. */
type Head = { name: string; top: number; eye: number; gap: number; draw: (fill: string) => AvatarNode }
const HEADS: Head[] = [
  { name: "round", top: 13, eye: 25, gap: 5.5, draw: (f) => circle(24, 26, 13, f) },
  { name: "block", top: 14, eye: 25, gap: 6, draw: (f) => rect(11, 14, 26, 25, 5, f) },
  { name: "wide", top: 16, eye: 25, gap: 7.5, draw: (f) => rect(7, 16, 34, 21, 9, f) },
  { name: "tall", top: 11, eye: 23, gap: 4.5, draw: (f) => rect(13.5, 11, 21, 29, 10, f) },
  { name: "dome", top: 13, eye: 26, gap: 5.5, draw: (f) => path("M10.5 37V26.5a13.5 13.5 0 0 1 27 0V37a2 2 0 0 1-2 2h-23a2 2 0 0 1-2-2z", f) },
  { name: "hex", top: 12, eye: 25.5, gap: 6, draw: (f) => soft("M17.5 14.5h13l6.5 11-6.5 11h-13l-6.5-11z", f) },
  { name: "bell", top: 14, eye: 26, gap: 5.5, draw: (f) => soft("M18.5 16.5h11l6 20h-23z", f) },
  { name: "bucket", top: 14, eye: 23.5, gap: 6.5, draw: (f) => soft("M12 16.5h24l-5 20H17z", f) },
  { name: "eared", top: 16, eye: 27, gap: 6, draw: (f) => soft("M12.5 13.5l7 5h9l7-5V33l-4.5 4H17l-4.5-4z", f) },
  { name: "notched", top: 14, eye: 26, gap: 6, draw: (f) => path("M19 14h10l8 8v12l-5 5H16l-5-5V22z", f) },
]

type Part = { name: string; draw: (p: Palette, h: Head) => AvatarNode[] }
const pair = (h: Head, one: (x: number) => AvatarNode): AvatarNode[] => [one(24 - h.gap), one(24 + h.gap)]
const EYES: Part[] = [
  { name: "dots", draw: (p, h) => pair(h, (x) => circle(x, h.eye, 2.75, p.ink)) },
  { name: "tall", draw: (p, h) => pair(h, (x) => rect(x - 1.75, h.eye - 4, 3.5, 8, 1.75, p.ink)) },
  { name: "visor", draw: (p, h) => [rect(24 - h.gap - 4, h.eye - 4, h.gap * 2 + 8, 8, 4, p.ink), ...pair(h, (x) => circle(x, h.eye, 1.75, p.pop))] },
  { name: "lens", draw: (p, h) => [circle(24, h.eye - 0.5, 6, p.ink), circle(24, h.eye - 0.5, 3.5, p.pop), circle(24, h.eye - 0.5, 1.5, p.ink)] },
  { name: "sleepy", draw: (p, h) => pair(h, (x) => path(`M${x - 3.5} ${h.eye - 1}h7a3.5 3.5 0 0 1-7 0z`, p.ink)) },
  { name: "square", draw: (p, h) => pair(h, (x) => rect(x - 2.5, h.eye - 2.5, 5, 5, 1, p.ink)) },
  { name: "happy", draw: (p, h) => pair(h, (x) => stroke(`M${x - 2.5} ${h.eye + 1.5}q2.5-5 5 0`, p.ink, 2.25)) },
  { name: "goggles", draw: (p, h) => [rect(24 - h.gap, h.eye - 1, h.gap * 2, 2, 0, p.ink), ...pair(h, (x) => circle(x, h.eye, 4.25, p.ink)), ...pair(h, (x) => circle(x, h.eye, 1.75, p.face))] },
  { name: "odd", draw: (p, h) => [circle(24 - h.gap, h.eye, 4, p.ink), circle(24 - h.gap, h.eye, 1.75, p.pop), circle(24 + h.gap, h.eye, 2.25, p.ink)] },
  { name: "bar", draw: (p, h) => [rect(24 - h.gap - 3, h.eye - 2, h.gap * 2 + 6, 4, 2, p.ink)] },
]

const TOPPERS: Part[] = [
  { name: "none", draw: () => [] },
  { name: "antenna", draw: (p, h) => [rect(23, h.top - 5, 2, 7, 0, p.face), circle(24, h.top - 5.5, 2.5, p.pop)] },
  { name: "twin", draw: (p, h) => [stroke(`M20 ${h.top + 1}l-3-5M28 ${h.top + 1}l3-5`, p.face, 2), circle(17, h.top - 5, 2, p.pop), circle(31, h.top - 5, 2, p.pop)] },
  { name: "crest", draw: (p, h) => [path(`M19 ${h.top + 2}v-5q5-5 10 0v5z`, p.pop)] },
  { name: "cap", draw: (p, h) => [path(`M16 ${h.top + 3}q0-7 8-7t8 7z`, p.pop), rect(14, h.top + 2, 23, 2.5, 1.25, p.ink)] },
  { name: "sprout", draw: (p, h) => [stroke(`M24 ${h.top + 1}v-4`, p.ink, 1.75), path(`M24 ${h.top - 3}q-1-5-7-4 1 5 7 4zM24 ${h.top - 3}q1-5 7-4-1 5-7 4z`, p.pop)] },
  { name: "halo", draw: (p, h) => [el("ellipse", { cx: 24, cy: h.top - 4, rx: 7, ry: 2.25, fill: "none", stroke: p.pop, strokeWidth: 2 })] },
  { name: "band", draw: (p, h) => [rect(23, h.top - 3, 2, 5, 0, p.ink), rect(18, h.top - 4.5, 12, 3, 1.5, p.pop)] },
]

const MOUTHS: Part[] = [
  { name: "none", draw: () => [] },
  { name: "smile", draw: (p, h) => [stroke(`M20.5 ${h.eye + 6.5}q3.5 3 7 0`, p.ink, 1.75)] },
  { name: "flat", draw: (p, h) => [stroke(`M21 ${h.eye + 7.5}h6`, p.ink, 1.75)] },
  { name: "grille", draw: (p, h) => [rect(19.5, h.eye + 6, 9, 4, 1, p.ink), rect(22, h.eye + 6, 1, 4, 0, p.face), rect(25, h.eye + 6, 1, 4, 0, p.face)] },
  { name: "round", draw: (p, h) => [circle(24, h.eye + 7.75, 1.75, p.ink)] },
  { name: "smirk", draw: (p, h) => [stroke(`M21 ${h.eye + 7.5}q4 1.5 6-1.5`, p.ink, 1.75)] },
]

const MARKS: Part[] = [
  { name: "none", draw: () => [] },
  { name: "cheeks", draw: (p, h) => pair(h, (x) => circle(x + (x < 24 ? -1 : 1), h.eye + 5.75, 1.75, p.pop)) },
  { name: "forehead", draw: (p, h) => [circle(24, h.eye - 7.25, 1.5, p.tile)] },
  { name: "brows", draw: (p, h) => pair(h, (x) => rect(x - 2.5, h.eye - 7, 5, 1.5, 0.75, p.tile)) },
  { name: "freckles", draw: (p, h) => [circle(24 - h.gap - 1, h.eye + 5.5, 0.75, p.tile), circle(24 - h.gap + 1.5, h.eye + 6.5, 0.75, p.tile), circle(24 + h.gap - 1.5, h.eye + 6.5, 0.75, p.tile), circle(24 + h.gap + 1, h.eye + 5.5, 0.75, p.tile)] },
]

/** Bottom edge stays between x 13 and 35, clear of the tile's rounded corners, so nothing needs a clipPath. */
const TORSO = "M13 48q0-7 7-7h8q7 0 7 7z"
const COLLARS: Part[] = [
  { name: "plain", draw: (p) => [path(TORSO, p.ink)] },
  { name: "scarf", draw: (p) => [path(TORSO, p.ink), rect(16, 40.5, 16, 3.5, 1.75, p.pop), rect(26, 42, 3.5, 6, 0, p.pop)] },
  { name: "badge", draw: (p) => [path(TORSO, p.ink), circle(29, 45, 1.75, p.pop)] },
  { name: "bow", draw: (p) => [path(TORSO, p.ink), path("M24 43.5l-5-2.5v5zM24 43.5l5-2.5v5z", p.pop)] },
  { name: "stripe", draw: (p) => [path(TORSO, p.ink), rect(22.5, 41, 3, 7, 0, p.pop)] },
]

const PATTERNS: Part[] = [
  { name: "plain", draw: () => [] },
  { name: "dots", draw: (p) => [[8, 9], [40, 9], [4.5, 22], [43.5, 22], [7, 36], [41, 36]].map(([x, y]) => circle(x!, y!, 1.5, p.shade)) },
  { name: "sun", draw: (p) => [circle(24, 25, 20, p.shade)] },
  { name: "bands", draw: (p) => [rect(0, 20, 48, 4, 0, p.shade), rect(0, 28, 48, 4, 0, p.shade)] },
  { name: "frame", draw: (p) => [el("rect", { x: 3.5, y: 3.5, width: 41, height: 41, rx: 9.5, fill: "none", stroke: p.shade, strokeWidth: 2 })] },
]

export const PART_NAMES = { heads: HEADS.map((h) => h.name), eyes: EYES.map((h) => h.name), toppers: TOPPERS.map((h) => h.name), mouths: MOUTHS.map((h) => h.name), marks: MARKS.map((h) => h.name), collars: COLLARS.map((h) => h.name), patterns: PATTERNS.map((h) => h.name) }

/* ---------- output ---------- */

/** A flat list of primitives, ready for React DOM or react-native-svg. No ids, clipPaths, filters or fonts. */
export function avatarNodes(repoSeed: string, key: string, detail: AvatarDetail = "card"): AvatarNode[] {
  const t = avatarTraits(repoSeed, key), p = PALETTES[t.palette]!, head = HEADS[t.head]!
  const tile = rect(0, 0, 48, 48, 13, p.tile), face = [head.draw(p.face), ...EYES[t.eyes]!.draw(p, head)]
  if (detail === "mini") return [tile, { tag: "g", props: { transform: "translate(24 24) scale(1.2) translate(-24 -26)" }, children: face }]
  const topper = TOPPERS[t.topper]!.draw(p, head)
  if (detail === "chip") return [tile, ...topper, ...face]
  const low = EYES[t.eyes]!.name === "lens" ? { ...head, eye: head.eye + 1 } : head
  const full = [...topper, ...face, ...MOUTHS[t.mouth]!.draw(p, low), ...MARKS[t.mark]!.draw(p, head)]
  if (detail === "card") return [tile, ...full]
  return [tile, ...PATTERNS[t.pattern]!.draw(p, head), ...COLLARS[t.collar]!.draw(p, head), ...full]
}

const kebab = (name: string): string => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
const escape = (value: string | number): string => String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")
const print = (node: AvatarNode): string => {
  const attrs = Object.entries(node.props).map(([k, v]) => ` ${kebab(k)}="${escape(v)}"`).join("")
  return node.children ? `<${node.tag}${attrs}>${node.children.map(print).join("")}</${node.tag}>` : `<${node.tag}${attrs}/>`
}

/** The whole avatar as markup: README badges, the CLI's HTML report, tests, react-native-svg's SvgXml. */
export function avatarSvg(repoSeed: string, key: string, size: number, detail: AvatarDetail = detailFor(size)): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 48 48" aria-hidden="true">${avatarNodes(repoSeed, key, detail).map(print).join("")}</svg>`
}
