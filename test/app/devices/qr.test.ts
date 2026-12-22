import assert from "node:assert/strict"
import { test } from "node:test"
import { encodeQr, qrToSvgPath } from "../../../apps/openboard/src/settings/devices/qr.ts"

function assertFinder(modules: boolean[][], row: number, col: number) {
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 7; c++) {
      const expected = r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)
      assert.equal(modules[row + r]?.[col + c], expected, `finder(${row},${col}) at (${r},${c})`)
    }
  }
}

function assertAlignment(modules: boolean[][], row: number, col: number) {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const expected = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
      assert.equal(modules[row + dr]?.[col + dc], expected, `align(${row},${col}) at (${dr},${dc})`)
    }
  }
}

test("encodeQr builds valid QR matrices for short strings and full pairing links", () => {
  const shortQr = encodeQr("HELLO")
  assert.equal(shortQr.size, 21)
  assertFinder(shortQr.modules, 0, 0)
  assertFinder(shortQr.modules, 0, shortQr.size - 7)
  assertFinder(shortQr.modules, shortQr.size - 7, 0)
  assert.equal(shortQr.modules[6]?.[8], true)
  assert.equal(shortQr.modules[6]?.[9], false)

  const link = `openboard://pair?h=mac-mini.tailnet.ts.net%3A4711&c=7KQM-4F2X&fp=${"a".repeat(64)}`
  const pairQr = encodeQr(link)
  assert.equal(pairQr.size, 41)
  assertFinder(pairQr.modules, 0, 0)
  assertFinder(pairQr.modules, 0, pairQr.size - 7)
  assertFinder(pairQr.modules, pairQr.size - 7, 0)

  const v7Link = `openboard://pair?host=very-long-machine-name.tailnet-abcdef.ts.net%3A4711&c=7KQM-4F2X&fp=${"b".repeat(64)}`
  const v7Qr = encodeQr(v7Link)
  assert.equal(v7Qr.size, 45)
  assertFinder(v7Qr.modules, 0, 0)
  assertAlignment(v7Qr.modules, 6, 22)
  assertAlignment(v7Qr.modules, 22, 6)

  const v8Link = `openboard://pair?h=very-long-hostname-for-version-eight.tailnet.ts.net%3A4711&c=7KQM-4F2X&fp=${"c".repeat(64)}`
  const v8Qr = encodeQr(v8Link)
  assert.equal(v8Qr.size, 49)
  assertFinder(v8Qr.modules, 0, 0)
  assertAlignment(v8Qr.modules, 6, 24)
  assertAlignment(v8Qr.modules, 24, 6)

  const path = qrToSvgPath(pairQr, 4)
  assert.ok(path.startsWith("M"))
  assert.equal(path, qrToSvgPath(encodeQr(link), 4))
})
