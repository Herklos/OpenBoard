import { closeSync, ftruncateSync, openSync, readSync, statSync } from "node:fs"
import { HOLD_BACK } from "./types.ts"
import { coverSecrets, logBlock, openHold } from "./redact.ts"

export type TranscriptAttach = {
  owns(id: string): boolean
  adopt?(parent: string, child: string): void
  show(): readonly string[]
  now?: () => Date
  roots?: (id: string) => Array<string | undefined>
}

export type MsgRole = "assistant" | "other"
export type PartKind = "text" | "reasoning" | "unknown"

export type OpenPart = {
  kind: PartKind
  message?: string
  role?: MsgRole | "pending"
  raw: string
  out: string
  bytes: number
  emitted: number
  mark: number
  clipped: boolean
  deltas: boolean
  over: boolean
  ended: boolean
  gate: boolean
  gates: { text: boolean; reasoning: boolean }
  ms?: number
  started: boolean
}

export function holdAt(raw: string, ended: boolean, clipped: boolean, rootList: Array<string | undefined>): number {
  if (!raw || ended || clipped) return raw.length
  let at = raw.length
  const secret = openHold(raw)
  if (secret) at = Math.min(at, raw.length - secret.length)
  if (raw.length > HOLD_BACK) at = Math.min(at, raw.length - HOLD_BACK)
  at = coverSecrets(raw, at)
  const full = logBlock(raw, 1 << 20, [], rootList).text
  for (let hop = 0; hop < 6 && at > 0; hop++) {
    const safe = logBlock(raw.slice(0, at), 1 << 20, [], rootList).text
    if (full.startsWith(safe)) return at
    const prev = Math.max(raw.lastIndexOf(" ", at - 1), raw.lastIndexOf("\n", at - 1), raw.lastIndexOf("\t", at - 1))
    if (prev < 0) return 0
    at = prev + 1
  }
  return at
}

export function msgRole(value: unknown): MsgRole | undefined {
  if (value === "assistant") return "assistant"
  if (typeof value === "string" && value) return "other"
}

export function repairTail(path: string): void {
  let size = 0
  try { size = statSync(path).size } catch { return }
  if (!size) return
  const fd = openSync(path, "r+")
  try {
    const last = Buffer.alloc(1)
    readSync(fd, last, 0, 1, size - 1)
    if (last[0] === 0x0a) return
    const window = Math.min(size, 256 * 1024)
    const buf = Buffer.alloc(window)
    readSync(fd, buf, 0, window, size - window)
    const cut = buf.lastIndexOf(0x0a)
    ftruncateSync(fd, cut < 0 ? 0 : size - window + cut + 1)
  } finally { closeSync(fd) }
}
