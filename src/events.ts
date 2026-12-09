// Append-only, hash-chained NDJSON event log. The log is the truth; everything else is a projection.
// Tamper-evident, not tamper-proof: a line holds the hash of the previous line.
import { createHash } from "node:crypto"
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, truncateSync, writeSync } from "node:fs"
import { dirname } from "node:path"

export type BoardEvent = {
  seq: number
  ts: string
  type: string
  data: Record<string, unknown>
  prev: string
  hash: string
}

const GENESIS = "0".repeat(64)

export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`
  }
  return JSON.stringify(v)
}

export function hashEvent(e: Omit<BoardEvent, "hash">): string {
  return createHash("sha256").update(canonical(e)).digest("hex")
}

export class LogCorrupt extends Error {
  readonly line: number
  constructor(line: number, reason: string) {
    super(`events log corrupt at line ${line}: ${reason}`)
    this.line = line
  }
}

export class EventLog {
  private fd: number
  private lastHash: string
  private nextSeq: number
  readonly path: string
  readonly events: BoardEvent[]

  private constructor(path: string, events: BoardEvent[], fd: number) {
    this.path = path
    this.events = events
    this.fd = fd
    this.lastHash = events.length ? events[events.length - 1]!.hash : GENESIS
    this.nextSeq = events.length + 1
  }

  /** Reads and verifies the chain. A torn or invalid LAST line (crash mid-write) is dropped; any earlier fault throws. */
  static open(path: string): EventLog {
    mkdirSync(dirname(path), { recursive: true })
    const events: BoardEvent[] = []
    if (existsSync(path)) {
      const raw = readFileSync(path, "utf8")
      const lines = raw.split("\n")
      const endsClean = raw.endsWith("\n")
      if (endsClean) lines.pop()
      let prev = GENESIS
      let goodBytes = 0
      for (let i = 0; i < lines.length; i++) {
        const last = i === lines.length - 1
        let e: BoardEvent | undefined
        try {
          e = JSON.parse(lines[i]!) as BoardEvent
        } catch {
          if (last) break
          throw new LogCorrupt(i + 1, "not JSON")
        }
        const { hash, ...rest } = e
        const ok = e.prev === prev && e.seq === i + 1 && hashEvent(rest) === hash
        if (!ok) {
          if (last) break
          throw new LogCorrupt(i + 1, "hash chain broken")
        }
        events.push(e)
        prev = e.hash
        goodBytes += Buffer.byteLength(lines[i]!) + 1
      }
      // Drop the torn tail so the next append starts on a clean line.
      if (goodBytes !== Buffer.byteLength(raw)) truncateSync(path, goodBytes)
    }
    return new EventLog(path, events, openSync(path, "a"))
  }

  /** Durable before returning: the line is written and fsynced. */
  append(type: string, data: Record<string, unknown>, ts: string): BoardEvent {
    const base = { seq: this.nextSeq, ts, type, data, prev: this.lastHash }
    const e: BoardEvent = { ...base, hash: hashEvent(base) }
    writeSync(this.fd, `${JSON.stringify(e)}\n`)
    fsyncSync(this.fd)
    this.events.push(e)
    this.lastHash = e.hash
    this.nextSeq++
    return e
  }

  close() {
    closeSync(this.fd)
  }
}
