import assert from "node:assert/strict"
import { test } from "node:test"
import { agentKey, avatarNodes, avatarSvg, avatarTraits, CAST_ROLES, detailFor, hash32, PALETTES, type AvatarNode } from "../../../apps/openboard/src/team/avatar.ts"

const SEED = "v1-9f3c2a7be410d86f"
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
const contrast = (a: string, b: string) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi! + 0.05) / (lo! + 0.05) }
const seeds = Array.from({ length: 2000 }, (_, i) => `v1-${hash32(`s${i}`).toString(16).padStart(8, "0")}${hash32(`t${i}`).toString(16).padStart(8, "0")}`)

test("golden: v1 output never changes", () => {
  assert.equal(hash32("v1-9f3c2a7be410d86f:builder"), 4188554664)
  assert.deepEqual(avatarTraits(SEED, "builder"), { palette: 4, head: 0, eyes: 0, topper: 0, mouth: 5, mark: 0, collar: 4, pattern: 4 })
  assert.equal(hash32([...CAST_ROLES, "docs", "builder#2"].flatMap((key) => [18, 26, 40, 72].map((size) => avatarSvg(SEED, key, size))).join("")), 1360658644)
})
test("same seed and agent give the same bytes; another seed or agent does not", () => {
  assert.equal(avatarSvg(SEED, "qa", 40), avatarSvg(SEED, "qa", 40))
  assert.notEqual(avatarSvg(SEED, "qa", 40), avatarSvg("v1-1b77e0c4a92f5d38", "qa", 40))
})
test("built-in roles never share a colour, a head or eyes, in any repo", () => {
  for (const seed of seeds) {
    const team = CAST_ROLES.map((role) => avatarTraits(seed, role))
    for (const part of ["palette", "head", "eyes"] as const) assert.equal(new Set(team.map((t) => t[part])).size, CAST_ROLES.length)
  }
})
test("custom roles never take a built-in colour; slots keep the role colour and change head", () => {
  for (const seed of seeds.slice(0, 500)) {
    const taken = new Set(CAST_ROLES.map((role) => avatarTraits(seed, role).palette))
    assert.ok(!taken.has(avatarTraits(seed, "docs").palette))
    assert.equal(avatarTraits(seed, "docs#2").palette, avatarTraits(seed, "docs").palette)
    const one = avatarTraits(seed, "builder"), two = avatarTraits(seed, agentKey("Builder", 2))
    assert.equal(one.palette, two.palette)
    assert.notEqual(one.head, two.head)
  }
})
test("repos get distinct casts", () => {
  assert.equal(new Set(seeds.map((seed) => CAST_ROLES.map((role) => avatarSvg(seed, role, 40)).join(""))).size, seeds.length)
})
test("every colour is readable on both themes", () => {
  for (const p of PALETTES) {
    for (const surface of ["#151b23", "#0d1117", "#ffffff", "#f6f7f9"]) assert.ok(contrast(p.tile, surface) >= 3, `${p.name} on ${surface}`)
    assert.ok(contrast(p.tile, p.face) >= 3, `${p.name} face`)
    assert.ok(contrast(p.ink, p.face) >= 7, `${p.name} ink`)
  }
})
test("markup is portable: known tags only, no ids, finite short numbers", () => {
  const walk = (node: AvatarNode): void => {
    assert.ok(["path", "rect", "circle", "ellipse", "g"].includes(node.tag))
    for (const [key, value] of Object.entries(node.props)) {
      assert.ok(!["id", "className", "style", "clipPath", "filter"].includes(key))
      if (typeof value === "number") assert.ok(Number.isFinite(value) && String(value).length <= 6, `${key} ${value}`)
    }
    node.children?.forEach(walk)
  }
  for (const seed of seeds.slice(0, 200)) for (const role of [...CAST_ROLES, "docs"]) avatarNodes(seed, role, "hero").forEach(walk)
  for (const seed of seeds.slice(0, 200)) assert.ok(!/NaN|undefined/.test(avatarSvg(seed, "docs", 72)))
})
test("detail follows size", () => {
  assert.deepEqual([18, 20, 24, 28, 36, 44, 64, 80].map(detailFor), ["mini", "mini", "chip", "chip", "card", "card", "hero", "hero"])
})
