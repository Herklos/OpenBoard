import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { Config } from "./config.ts"
import { acquireLock, holderAdvice, lockedMessage, processCommand, processStart, readLock, type Lock } from "./lock.ts"
import { Board, BoardError } from "./store.ts"

export type Timer = { clear(): void }
export type Timers = { delay(ms: number, fn: () => void): Timer }

export function systemTimers(): Timers {
  return {
    delay(ms, fn) {
      const handle = setTimeout(fn, ms)
      handle.unref?.()
      return { clear() { clearTimeout(handle) } }
    },
  }
}

export function boundPrevious(owner: { pid: number; start: string } | undefined): { pid: number; start: string } | undefined {
  if (!owner || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 || typeof owner.start !== "string") return
  const start = owner.start.replace(/[\u0000-\u001F\u007F]/g, "").slice(0, 80)
  if (!start) return
  return { pid: owner.pid, start }
}

export type WriterInfo = { takeover: boolean; previous?: { pid: number; start: string } }

export type PresenceOptions = {
  logPath: string
  config: Config
  now?: () => Date
  timers?: Timers
  random?: () => number
  eager: boolean
  sweepMs?: number
  readerStatePath?: string
  onWriter: (board: Board, info: WriterInfo) => Promise<void> | void
  onDemote: (board: Board, write: boolean) => Promise<void> | void
  onSweep?: (board: Board) => Promise<void> | void
  ready?: (presence: Presence) => void
}

export class Presence {
  mode: "reader" | "writer" = "reader"
  board: Board
  since?: Date
  tookOverFrom?: number
  lastTry?: string
  nextTry?: string
  private readonly now: () => Date
  private readonly timers: Timers
  private readonly random: () => number
  private readonly sweepMs: number
  private want: boolean
  private closed = false
  private chain: Promise<unknown> = Promise.resolve()
  private retry?: Timer
  private sweep?: Timer
  private seen?: { pid: number; start: string }
  private failure?: BoardError
  private demoting = false
  private writerStamp?: { pid: number; start: string }

  private readonly opts: PresenceOptions
  private constructor(opts: PresenceOptions) {
    this.opts = opts
    this.now = opts.now ?? (() => new Date())
    this.timers = opts.timers ?? systemTimers()
    this.random = opts.random ?? Math.random
    this.sweepMs = opts.sweepMs ?? 30_000
    this.want = opts.eager
    this.board = Board.openReadOnly(opts.logPath, opts.config, this.now)
  }

  static async open(opts: PresenceOptions): Promise<Presence> {
    const presence = new Presence(opts)
    opts.ready?.(presence)
    if (presence.want) await presence.promote()
    return presence
  }

  reconfigure(config: Config): void {
    this.opts.config = config
    this.board.reconfigure(config)
  }

  get retrySeconds(): number { return this.opts.config.lockRetrySeconds }

  async claim(): Promise<void> {
    if (this.closed) throw new BoardError("closed", "the server is closed")
    this.want = true
    const dir = dirname(this.opts.logPath)
    if (this.demoting || (this.mode === "writer" && readLock(dir)?.id !== this.board.lockOwner?.id)) {
      if (this.mode === "writer" && !this.demoting) void this.exclusive(() => this.lose())
      throw this.lockedNow()
    }
    if (this.mode !== "writer") await this.promote()
    if (this.mode !== "writer") {
      throw this.failure ?? new BoardError(
        "board_locked",
        "The journal lock is busy",
        `${holderAdvice(undefined)} Reads (openboard list, show, stats, verify, status, tail) do not need the lock.`,
      )
    }
  }

  private lockedNow(): BoardError {
    const owner = readLock(dirname(this.opts.logPath))
    const command = owner ? processCommand(owner.pid) : undefined
    return new BoardError(
      "board_locked",
      lockedMessage(owner, command, this.retrySeconds),
      `${holderAdvice(command)} Reads (openboard list, show, stats, verify, status, tail) do not need the lock.`,
    )
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn)
    this.chain = run.then(() => {}, () => {})
    return run
  }

  private promote(): Promise<void> {
    return this.exclusive(() => this.become())
  }

  private async become(): Promise<void> {
    if (this.closed || !this.want || this.mode === "writer") return
    const dir = dirname(this.opts.logPath)
    const held = readLock(dir)
    let opened: Board
    try {
      opened = Board.open(this.opts.logPath, this.opts.config, this.now)
    } catch (e) {
      if (!(e instanceof BoardError) || e.code !== "board_locked") throw e
      if (held) this.seen = { pid: held.pid, start: held.start }
      this.failure = e
      this.arm()
      return
    }
    if (this.closed) {
      opened.close()
      return
    }
    const previous = boundPrevious(held ? { pid: held.pid, start: held.start } : this.seen)
    const info: WriterInfo = { takeover: previous !== undefined, previous }
    const reading = this.board
    this.board = opened
    this.mode = "writer"
    this.since = this.now()
    this.tookOverFrom = previous?.pid
    this.retry?.clear()
    this.retry = undefined
    this.dropReaderFile()
    try {
      await this.opts.onWriter(opened, info)
    } catch (e) {
      opened.close()
      this.mode = "reader"
      this.tookOverFrom = undefined
      reading.reconfigure(this.opts.config)
      this.board = reading
      if (this.closed) return
      throw e
    }
    if (this.closed) {
      opened.close()
      this.mode = "reader"
      this.board = reading
      return
    }
    this.writeWriterFile(opened.lockOwner)
    reading.close()
    this.armSweep()
  }

  private kick(): void {
    const due = this.nextTry ? Date.parse(this.nextTry) : 0
    const left = due - this.now().getTime()
    if (left > 0) {
      this.retry = this.timers.delay(left, () => this.kick())
      return
    }
    void this.promote()
  }

  private arm(): void {
    if (this.closed || !this.want || this.mode === "writer") return
    this.retry?.clear()
    const wait = this.retrySeconds * 1000 + Math.floor(this.random() * 1000)
    const now = this.now()
    this.lastTry = now.toISOString()
    this.nextTry = new Date(now.getTime() + wait).toISOString()
    this.writeReaderFile()
    this.retry = this.timers.delay(wait, () => this.kick())
  }

  private armSweep(): void {
    this.sweep?.clear()
    this.sweep = this.timers.delay(this.sweepMs, () => { void this.onSweep() })
  }

  private onSweep(): Promise<void> {
    return this.exclusive(async () => {
      if (this.closed || this.mode !== "writer") return
      const owner = this.board.lockOwner
      const live = readLock(dirname(this.opts.logPath))
      if (!owner || live?.id !== owner.id) {
        await this.lose()
        return
      }
      await this.opts.onSweep?.(this.board)
      if (this.mode === "writer" && !this.closed) this.armSweep()
    })
  }

  private async lose(): Promise<void> {
    if (this.mode !== "writer" || this.demoting) return
    this.demoting = true
    this.dropWriterFile()
    try {
      const board = this.board
      const dir = dirname(this.opts.logPath)
      const live = readLock(dir)
      // Gone or dead `.lock`: append only after acquireLock. `now()` is the point a test can plant another holder.
      let held: Lock | undefined
      let write = false
      let stamp: Date | undefined
      if (live === undefined && board.writable) {
        stamp = this.now()
        try {
          held = acquireLock(dir)
          write = true
        } catch { /* another process became the holder */ }
      }
      try {
        await this.opts.onDemote(board, write)
        if (write && board.writable) {
          try {
            const owner = board.lockOwner
            const command = owner ? processCommand(owner.pid) : undefined
            const now = stamp ?? this.now()
            const last = this.lastTry ?? now.toISOString()
            const next = this.nextTry ?? new Date(now.getTime() + this.retrySeconds * 1000).toISOString()
            board.note("server_demoted", {
              pid: process.pid,
              ...(owner ? { holder: { pid: owner.pid, start: owner.start, ...(command ? { command } : {}) } } : {}),
              retry_seconds: this.retrySeconds,
              last_try: last,
              next_try: next,
            })
          } catch { /* lost the journal while stopping */ }
        }
      } finally { held?.release() }
      this.sweep?.clear()
      board.close()
      this.mode = "reader"
      this.tookOverFrom = undefined
      this.board = Board.openReadOnly(this.opts.logPath, this.opts.config, this.now)
      if (!this.closed && this.want) this.arm()
    } finally { this.demoting = false }
  }

  /** Test hook: run one sweep turn. */
  sweepNow(): Promise<void> { return this.onSweep() }

  async close(): Promise<void> {
    this.closed = true
    this.want = false
    this.retry?.clear()
    this.sweep?.clear()
    const finish = this.chain.then(() => {}, () => {})
    try { this.board.close() } catch { /* already closed */ }
    await finish
    try { this.board.close() } catch { /* already closed */ }
    this.dropReaderFile()
    this.dropWriterFile()
  }

  private writerPath(): string | undefined {
    const path = this.opts.readerStatePath
    return path ? join(dirname(path), "writer.json") : undefined
  }

  private writeWriterFile(owner: { pid: number; start: string } | undefined): void {
    const path = this.writerPath()
    if (!path || !owner) return
    try {
      mkdirSync(dirname(path), { recursive: true })
      const stamp = { pid: owner.pid, start: owner.start }
      writeFileSync(path, JSON.stringify(stamp) + "\n")
      this.writerStamp = stamp
    } catch { /* writer.json only helps `openboard answer` find the writer */ }
  }

  private dropWriterFile(): void {
    const stamp = this.writerStamp
    const path = this.writerPath()
    if (!stamp || !path) return
    try {
      const body = JSON.parse(readFileSync(path, "utf8")) as { pid?: number; start?: string }
      if (body.pid !== stamp.pid || body.start !== stamp.start) return
      unlinkSync(path)
    } catch { /* absent or replaced */ }
  }

  private writeReaderFile(): void {
    const path = this.opts.readerStatePath
    if (!path) return
    const holder = this.seen
    mkdirSync(dirname(path), { recursive: true })
    const start = processStart(process.pid)
    writeFileSync(path, JSON.stringify({
      seconds: this.retrySeconds,
      last: this.lastTry,
      next: this.nextTry,
      pid: process.pid,
      ...(start ? { start } : {}),
      ...(holder ? { holder } : {}),
    }) + "\n")
  }

  private dropReaderFile(): void {
    const path = this.opts.readerStatePath
    if (!path) return
    try { unlinkSync(path) } catch { /* absent */ }
  }
}
