// Append-only, hash-chained NDJSON event log. The log is the truth; everything else is a projection.
// Tamper-evident, not tamper-proof: a line holds the hash of the previous line.
import { createHash } from "node:crypto"
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, truncateSync, writeSync } from "node:fs"
import { dirname } from "node:path"
import { acquireLock, type Lock } from "./lock.ts"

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
  readonly reason: string
  constructor(line: number, reason: string) {
    super(`events log corrupt at line ${line}: ${reason}`)
    this.line = line
    this.reason = reason
  }
}

export class EventLog {
  private fd: number | undefined
  private lock: Lock | undefined
  private lastHash: string
  private nextSeq: number
  readonly path: string
  readonly events: BoardEvent[]

  private constructor(path: string, events: BoardEvent[], fd: number | undefined, lock?: Lock) {
    this.path = path
    this.events = events
    this.fd = fd
    this.lock = lock
    this.lastHash = events.length ? events[events.length - 1]!.hash : GENESIS
    this.nextSeq = events.length + 1
  }

  /** Reads the chain without touching the file. A torn LAST line (no trailing newline) is skipped; a complete line and any earlier fault throw. */
  private static scan(path: string): { events: BoardEvent[]; goodBytes: number; totalBytes: number } {
    return EventLog.parse(existsSync(path) ? readFileSync(path, "utf8") : "")
  }

  private static parse(raw: string): { events: BoardEvent[]; goodBytes: number; totalBytes: number } {
    const events: BoardEvent[] = []
    let goodBytes = 0
    const totalBytes = Buffer.byteLength(raw)
    const lines = raw.split("\n")
    if (raw.endsWith("\n")) lines.pop()
    let prev = GENESIS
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
        if (last && !raw.endsWith("\n")) break
        throw new LogCorrupt(i + 1, "hash chain broken")
      }
      events.push(e)
      prev = e.hash
      goodBytes += Buffer.byteLength(lines[i]!) + 1
    }
    return { events, goodBytes, totalBytes }
  }

  /** One read. `bytes` is the prefix `verify` accepted, so a torn tail or a later append is not included. */
  static verifiedBytes(path: string): { ok: true; events: number; tornBytes: number; bytes: Buffer } | { ok: false; line: number; reason: string } {
    const buf = existsSync(path) ? readFileSync(path) : Buffer.alloc(0)
    try {
      const { events, goodBytes, totalBytes } = EventLog.parse(buf.toString("utf8"))
      let bytes = buf.subarray(0, Math.min(goodBytes, buf.length))
      if (events.length && bytes[bytes.length - 1] !== 0x0a) bytes = Buffer.concat([bytes, Buffer.of(10)])
      return { ok: true, events: events.length, tornBytes: Math.max(0, totalBytes - goodBytes), bytes }
    } catch (e) {
      if (e instanceof LogCorrupt) return { ok: false, line: e.line, reason: e.reason }
      throw e
    }
  }

  /** Opens for writing: replays the log and drops a torn tail so the next append starts on a clean line. */
  static open(path: string): EventLog {
    const dir = dirname(path)
    mkdirSync(dir, { recursive: true })
    const lock = acquireLock(dir)
    try {
      const { events, goodBytes, totalBytes } = EventLog.scan(path)
      if (goodBytes !== totalBytes) truncateSync(path, goodBytes)
      return new EventLog(path, events, openSync(path, "a"), lock)
    } catch (e) {
      lock.release()
      throw e
    }
  }

  /** Opens for reading only: no descriptor, no truncation, append refuses. */
  static openReadOnly(path: string): EventLog {
    return new EventLog(path, EventLog.scan(path).events, undefined)
  }

  /** Chain check for `openboard verify`; never writes. tornBytes is what a crash left after the last good line. */
  static verify(path: string): { ok: true; events: number; tornBytes: number } | { ok: false; line: number; reason: string } {
    try {
      const { events, goodBytes, totalBytes } = EventLog.scan(path)
      return { ok: true, events: events.length, tornBytes: totalBytes - goodBytes }
    } catch (e) {
      if (e instanceof LogCorrupt) return { ok: false, line: e.line, reason: e.reason }
      throw e
    }
  }

  /** Durable before returning: the line is written and fsynced. */
  get writable(): boolean {
    return this.fd !== undefined
  }

  get owner(): { pid: number; start: string; id: string } | undefined {
    return this.lock?.owner
  }

  append(type: string, data: Record<string, unknown>, ts: string): BoardEvent {
    if (this.fd === undefined) throw new Error("event log opened read-only")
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
    if (this.fd !== undefined) {
      closeSync(this.fd)
      this.fd = undefined
    }
    this.lock?.release()
    this.lock = undefined
  }
}
