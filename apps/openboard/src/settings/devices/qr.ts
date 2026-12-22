export type QrMatrix = { size: number; modules: boolean[][] }

type VersionSpec = { v: number; ec: number; blocks: [number, number][]; align: number[] }

const SPECS: VersionSpec[] = [
  { v: 1, ec: 7, blocks: [[1, 19]], align: [] },
  { v: 2, ec: 10, blocks: [[1, 34]], align: [6, 18] },
  { v: 3, ec: 15, blocks: [[1, 55]], align: [6, 22] },
  { v: 4, ec: 20, blocks: [[1, 80]], align: [6, 26] },
  { v: 5, ec: 26, blocks: [[1, 108]], align: [6, 30] },
  { v: 6, ec: 18, blocks: [[2, 68]], align: [6, 34] },
  { v: 7, ec: 20, blocks: [[2, 78]], align: [6, 22, 38] },
  { v: 8, ec: 24, blocks: [[2, 97]], align: [6, 24, 42] },
  { v: 9, ec: 30, blocks: [[2, 116]], align: [6, 26, 46] },
  { v: 10, ec: 18, blocks: [[2, 68], [2, 69]], align: [6, 28, 50] },
]

function gfMul(a: number, b: number): number {
  let out = 0
  for (let i = 7; i >= 0; i--) {
    out = (out << 1) ^ ((out >>> 7) * 0x11d)
    if ((b >>> i) & 1) out ^= a
  }
  return out
}

function rsGenerator(degree: number): number[] {
  const poly = new Array<number>(degree).fill(0)
  poly[degree - 1] = 1
  let root = 1
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      poly[j] = gfMul(poly[j]!, root)
      if (j + 1 < degree) poly[j] = poly[j]! ^ poly[j + 1]!
    }
    root = gfMul(root, 2)
  }
  return poly
}

function rsRemainder(data: number[], gen: number[]): number[] {
  const rem = new Array<number>(gen.length).fill(0)
  for (const byte of data) {
    const factor = byte ^ rem.shift()!
    rem.push(0)
    for (let i = 0; i < gen.length; i++) rem[i] = rem[i]! ^ gfMul(gen[i]!, factor)
  }
  return rem
}

function bch(value: number, bits: number, poly: number): number {
  let rem = value << bits
  const top = 1 << bits
  for (let i = 15; i >= 0; i--) {
    if ((rem >>> (i + bits)) & 1) rem ^= poly << i
  }
  return ((value << bits) | (rem & (top - 1))) >>> 0
}

function pushBits(out: number[], value: number, count: number) {
  for (let i = count - 1; i >= 0; i--) out.push((value >>> i) & 1)
}

function encodeCodewords(bytes: Uint8Array, spec: VersionSpec): number[] {
  const totalData = spec.blocks.reduce((sum, [n, k]) => sum + n * k, 0)
  const bits: number[] = []
  pushBits(bits, 0b0100, 4)
  pushBits(bits, bytes.length, spec.v <= 9 ? 8 : 16)
  for (const b of bytes) pushBits(bits, b, 8)
  const capacity = totalData * 8
  pushBits(bits, 0, Math.min(4, capacity - bits.length))
  while (bits.length % 8 !== 0) bits.push(0)
  const data: number[] = []
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j]!
    data.push(v)
  }
  for (let pad = 0; data.length < totalData; pad++) data.push(pad % 2 === 0 ? 0xec : 0x11)

  const gen = rsGenerator(spec.ec)
  const dataBlocks: number[][] = []
  const eccBlocks: number[][] = []
  let offset = 0
  for (const [count, size] of spec.blocks) {
    for (let i = 0; i < count; i++) {
      const slice = data.slice(offset, offset + size)
      offset += size
      dataBlocks.push(slice)
      eccBlocks.push(rsRemainder(slice, gen))
    }
  }
  const maxData = Math.max(...dataBlocks.map((b) => b.length))
  const out: number[] = []
  for (let i = 0; i < maxData; i++) for (const b of dataBlocks) if (i < b.length) out.push(b[i]!)
  for (let i = 0; i < spec.ec; i++) for (const b of eccBlocks) out.push(b[i]!)
  return out
}

function drawFinder(grid: boolean[][], locked: boolean[][], row: number, col: number) {
  const n = grid.length
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = row + dr
      const c = col + dc
      if (r < 0 || c < 0 || r >= n || c >= n) continue
      const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
      const dark = inBox && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4))
      grid[r]![c] = dark
      locked[r]![c] = true
    }
  }
}

function drawAlignment(grid: boolean[][], locked: boolean[][], row: number, col: number) {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      grid[row + dr]![col + dc] = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
      locked[row + dr]![col + dc] = true
    }
  }
}

function drawFormat(grid: boolean[][], locked: boolean[][], mask: number) {
  const n = grid.length
  const bits = (bch((0b01 << 3) | mask, 10, 0x537) ^ 0x5412) >>> 0
  const bit = (i: number) => Boolean((bits >>> i) & 1)
  for (let i = 0; i <= 5; i++) { grid[8]![i] = bit(14 - i); locked[8]![i] = true }
  grid[8]![7] = bit(8); locked[8]![7] = true
  grid[8]![8] = bit(7); locked[8]![8] = true
  grid[7]![8] = bit(6); locked[7]![8] = true
  for (let i = 9; i < 15; i++) { grid[14 - i]![8] = bit(14 - i); locked[14 - i]![8] = true }
  for (let i = 0; i < 8; i++) { grid[8]![n - 1 - i] = bit(i); locked[8]![n - 1 - i] = true }
  for (let i = 8; i < 15; i++) { grid[n - 15 + i]![8] = bit(i); locked[n - 15 + i]![8] = true }
  grid[n - 8]![8] = true; locked[n - 8]![8] = true
}

function drawVersion(grid: boolean[][], locked: boolean[][], version: number) {
  if (version < 7) return
  const n = grid.length
  const bits = bch(version, 12, 0x1f25)
  for (let i = 0; i < 18; i++) {
    const dark = Boolean((bits >>> i) & 1)
    const a = Math.floor(i / 3)
    const b = n - 11 + (i % 3)
    grid[a]![b] = dark; locked[a]![b] = true
    grid[b]![a] = dark; locked[b]![a] = true
  }
}

function maskBit(mask: number, r: number, c: number): boolean {
  if (mask === 0) return (r + c) % 2 === 0
  if (mask === 1) return r % 2 === 0
  if (mask === 2) return c % 3 === 0
  if (mask === 3) return (r + c) % 3 === 0
  if (mask === 4) return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
  if (mask === 5) return ((r * c) % 2) + ((r * c) % 3) === 0
  if (mask === 6) return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
  return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
}

function penalty(grid: boolean[][]): number {
  const n = grid.length
  let score = 0
  for (let r = 0; r < n; r++) {
    let runH = 1
    let runV = 1
    for (let c = 1; c < n; c++) {
      if (grid[r]![c] === grid[r]![c - 1]) runH++
      else { if (runH >= 5) score += runH - 2; runH = 1 }
      if (grid[c]![r] === grid[c - 1]![r]) runV++
      else { if (runV >= 5) score += runV - 2; runV = 1 }
    }
    if (runH >= 5) score += runH - 2
    if (runV >= 5) score += runV - 2
  }
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r]![c]
      if (v === grid[r]![c + 1] && v === grid[r + 1]![c] && v === grid[r + 1]![c + 1]) score += 3
    }
  }
  return score
}

export function encodeQr(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text)
  const spec = SPECS.find((s) => {
    const cap = s.blocks.reduce((sum, [n, k]) => sum + n * k, 0) * 8
    return 4 + (s.v <= 9 ? 8 : 16) + bytes.length * 8 <= cap
  })
  if (!spec) throw new Error("QR payload too long")

  const size = spec.v * 4 + 17
  const base = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))
  const locked = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))

  drawFinder(base, locked, 0, 0)
  drawFinder(base, locked, 0, size - 7)
  drawFinder(base, locked, size - 7, 0)
  for (let i = 8; i < size - 8; i++) {
    base[6]![i] = i % 2 === 0; locked[6]![i] = true
    base[i]![6] = i % 2 === 0; locked[i]![6] = true
  }
  for (const r of spec.align) {
    for (const c of spec.align) {
      if ((r < 7 && c < 7) || (r < 7 && c > size - 8) || (r > size - 8 && c < 7)) continue
      drawAlignment(base, locked, r, c)
    }
  }
  drawFormat(base, locked, 0)
  drawVersion(base, locked, spec.v)

  const codewords = encodeCodewords(bytes, spec)
  let bitIndex = 0
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert++) {
      const r = ((right + 1) & 2) === 0 ? size - 1 - vert : vert
      for (let j = 0; j < 2; j++) {
        const c = right - j
        if (locked[r]![c]) continue
        const byte = codewords[bitIndex >>> 3] ?? 0
        base[r]![c] = Boolean((byte >>> (7 - (bitIndex & 7))) & 1)
        bitIndex++
      }
    }
  }

  let best = base
  let bestScore = Infinity
  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.map((row, r) => row.map((v, c) => (locked[r]![c] ? v : v !== maskBit(mask, r, c))))
    drawFormat(candidate, locked, mask)
    const s = penalty(candidate)
    if (s < bestScore) { bestScore = s; best = candidate }
  }
  return { size, modules: best }
}

export function qrToSvgPath(qr: QrMatrix, quiet = 4): string {
  const parts: string[] = []
  for (let r = 0; r < qr.size; r++) {
    const row = qr.modules[r]!
    for (let c = 0; c < qr.size; c++) {
      if (row[c]) parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`)
    }
  }
  return parts.join("")
}
