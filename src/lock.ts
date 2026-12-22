import { spawnSync } from "node:child_process"
import { localTime } from "./clock.ts"
import { clip } from "./text.ts"
import { createHash, randomBytes } from "node:crypto"
import { closeSync, fstatSync, linkSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { performance } from "node:perf_hooks"

type Owner = { pid: number; start: string; id: string }
export type Lock = { owner: Owner; release(): void }

const OPENCODE_HOLDER = /(^|[/\s])opencode(\s|$)/

export function holderAdvice(command: string | undefined): string {
  if (command !== undefined && OPENCODE_HOLDER.test(command))
    return "Check that pid first, leave it running, and use openboard file, approve, reject or requeue (the writing server applies them). Stop it only if it is stuck, then start opencode again."
  return "Stop that process, then start opencode again."
}

/** Names the holder and the retry. `next` stays the read-only hint. */
export function lockedMessage(owner: { pid: number; start: string } | undefined, command: string | undefined, retrySeconds: number): string {
  const started = owner ? formatProcessStart(owner.start) : undefined
  const who = owner ? `pid ${owner.pid} (${command ? `${command}, ` : ""}started ${started})` : "another process"
  return `read-only: the journal is held by ${who}; the runner can only run there. ${holderAdvice(command)} This server retries every ${retrySeconds} s and takes over when the holder exits.`
}

export class LockHeld extends Error {
  readonly code = "board_locked"
  readonly owner?: Owner
  constructor(owner?: Owner) {
    super(owner ? `pid ${owner.pid} holds the journal` : "The journal lock is busy")
    this.owner = owner
  }
}

const isError = (e: unknown, code: string) => (e as NodeJS.ErrnoException).code === code
const read = (file: string): string | undefined => {
  try { return readFileSync(file, "utf8") }
  catch (e) { if (!isError(e, "ENOENT")) throw e }
}

/** Command line of a pid, truncated, with control characters removed. Data, not a command to run. */
export function processCommand(pid: number): string | undefined {
  let raw: string | undefined
  if (process.platform === "linux") raw = read(`/proc/${pid}/cmdline`)?.replace(/\0/g, " ").trim()
  else if (process.platform === "darwin") {
    const ps = spawnSync("/bin/ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 1000 })
    if (!ps.error && ps.status === 0) raw = ps.stdout.trim()
  }
  if (!raw) return
  const clean = raw.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim()
  if (!clean) return
  return clean.length > 200 ? clip(clean, 200) : clean
}

/** A short start time for a lock message. `processStart` stays the identity value. */
/**
 * A short start time for a lock message. Linux stores clock ticks in the lock; the display converts them
 * with btime from `/proc/stat` and `CLK_TCK`. The value compared for identity stays the raw field.
 * `procStat` and `clk` are for tests that inject a fake `/proc`.
 */
export function formatProcessStart(start: string, procStat?: string, clk = 100): string {
  if (/^\d+$/.test(start)) {
    const stat = procStat ?? (process.platform === "linux" ? read("/proc/stat") : undefined)
    const btime = stat ? Number(/^btime (\d+)/m.exec(stat)?.[1]) : NaN
    if (Number.isFinite(btime) && btime > 0 && clk > 0) {
      const d = new Date((btime + Number(start) / clk) * 1000)
      if (!Number.isNaN(d.getTime())) return localTime(d.toISOString())
    }
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(start)) return localTime(start)
  const parsed = parsePsLstart(start)
  if (parsed) return localTime(parsed.toISOString())
  const clock = /\b(\d{2}:\d{2}):\d{2}\b/.exec(start)
  return clock ? `${clock[1]} UTC` : start.slice(0, 40)
}

const PS_MONTHS: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 }

/** True when two start strings name the same process start. Format and timezone spellings of one instant match. */
export function sameProcessStart(a: string, b: string): boolean {
  if (a === "unknown" || b === "unknown") return a === b
  if (a === b) return true
  const left = startInstant(a)
  const right = startInstant(b)
  return left !== undefined && right !== undefined && left === right
}

/** Milliseconds for a lock or journal start. Linux clock ticks use btime, the same way the status line does. */
export function processStartMs(start: string, procStat?: string, clk = 100): number | undefined {
  if (/^\d+$/.test(start)) {
    const stat = procStat ?? (process.platform === "linux" ? read("/proc/stat") : undefined)
    const btime = stat ? Number(/^btime (\d+)/m.exec(stat)?.[1]) : NaN
    if (Number.isFinite(btime) && btime > 0 && clk > 0) return (btime + Number(start) / clk) * 1000
    return
  }
  return startInstant(start)
}

function startInstant(start: string): number | undefined {
  const ps = parsePsLstart(start)
  if (ps) return ps.getTime()
  if (/^\d{4}-\d{2}-\d{2}T/.test(start)) {
    const parsed = Date.parse(start)
    return Number.isNaN(parsed) ? undefined : parsed
  }
}

export function parsePsLstart(line: string): Date | undefined {
  const match = /^(?:[A-Za-z]{3}\s+)?([A-Za-z]{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})$/.exec(line.trim())
  if (!match) return
  const month = PS_MONTHS[match[1]!]
  if (month === undefined) return
  const year = Number(match[6])
  const day = Number(match[2])
  const date = new Date(year, month, day, Number(match[3]), Number(match[4]), Number(match[5]))
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return
  return date
}

/** `"unknown"` when the macOS sandbox denies `/bin/ps`. That matches only another `"unknown"`. */
export function processStart(pid: number): string | undefined {
  if (process.platform === "linux") {
    const stat = read(`/proc/${pid}/stat`)
    return stat?.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/)[19]
  }
  if (process.platform === "darwin") {
    const env: NodeJS.ProcessEnv = { LC_ALL: "C" }
    if (process.env.TZ !== undefined) env.TZ = process.env.TZ
    const ps = spawnSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 1000, env })
    if (ps.error) {
      if (isError(ps.error, "EPERM")) return "unknown"
      throw ps.error
    }
    return ps.status === 0 ? ps.stdout.trim() || undefined : undefined
  }
}

export function processAlive(pid: number): boolean {
  if (process.platform === "linux") {
    const stat = read(`/proc/${pid}/stat`)
    if (!stat) return false
    const state = stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/)[0]
    if (state === "Z") return false
  } else {
    const ps = spawnSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8", timeout: 1000 })
    if (ps.status === 0 && ps.stdout.trim().startsWith("Z")) return false
  }
  try { process.kill(pid, 0); return true }
  catch (e) { return isError(e, "EPERM") }
}

function live(content: string | undefined): Owner | undefined {
  if (!content) return
  let owner: Owner
  try { owner = JSON.parse(content) } catch { return }
  if (!owner || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 || !owner.start || typeof owner.start !== "string" || typeof owner.id !== "string") return
  if (!processAlive(owner.pid)) return
  const start = processStart(owner.pid)
  if (start && sameProcessStart(start, owner.start)) return owner
}

export function readLock(dir: string): Owner | undefined {
  return live(read(join(dir, ".lock")))
}

export function writerOwns(boardDir: string, owner: { pid: number; start: string }): boolean {
  let parsed: unknown
  try { parsed = JSON.parse(readFileSync(join(boardDir, "state", "writer.json"), "utf8")) } catch { return false }
  if (!parsed || typeof parsed !== "object") return false
  const row = parsed as { pid?: unknown; start?: unknown }
  return row.pid === owner.pid && row.start === owner.start
}

const digest = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16)
const sleeper = new Int32Array(new SharedArrayBuffer(4))

export function acquireLock(dir: string, now: () => number = () => performance.now(), filename = ".lock"): Lock {
  const file = join(dir, filename)
  const start = processStart(process.pid) ?? "unknown"
  const owner = { pid: process.pid, start, id: randomBytes(16).toString("hex") }
  const candidate = `${file}.${owner.id}`
  const content = JSON.stringify(owner)
  let released = false
  const lock = {
    owner,
    release() {
      if (released) return
      if (read(file) === content) {
        writeFileSync(candidate, "", { flag: "wx" })
        renameSync(candidate, file)
      }
      released = true
    },
  }

  // Publish fully written owner records. A wx-opened empty file would be indistinguishable from a free lock.
  const link = (target: string) => {
    try { linkSync(candidate, target); return true }
    catch (e) { if (!isError(e, "EEXIST")) throw e; return false }
  }
  const deadline = now() + 2000
  let last: Owner | undefined
  writeFileSync(candidate, content, { flag: "wx" })
  let published = false
  try {
    // A stalled clock can be past the budget before the first check. Still try once: a free lock must be taken.
    let outer = true
    retry: while (outer || now() < deadline) {
      outer = false
      if (link(file)) return lock
      const fd = openSync(file, "r")
      try {
        const previous = readFileSync(fd, "utf8")
        const held = live(previous)
        if (held) throw new LockHeld(held)
        // Keep this inode open and scope the take file to it: a later free lock has the same bytes but a new inode.
        const { dev, ino } = fstatSync(fd, { bigint: true })
        const take = `${file}.take-${digest(previous)}-${dev}-${ino}`
        let slot = take
        let inner = true
        while (inner || now() < deadline) {
          inner = false
          if (link(slot)) {
            try {
              const current = statSync(file, { bigint: true })
              if (current.dev !== dev || current.ino !== ino || read(file) !== previous) continue retry
              renameSync(candidate, file)
              published = true
              return lock
            } finally { unlinkSync(slot) }
          }
          const attempt = read(slot)
          if (attempt === undefined) continue retry
          last = live(attempt)
          if (last) {
            Atomics.wait(sleeper, 0, 0, 8)
            continue retry
          }
          // Keep the abandoned slot so a delayed reaper cannot move a successor's live claim.
          slot = `${take}-${digest(slot + "\0" + attempt)}`
        }
      } finally { closeSync(fd) }
    }
    throw new LockHeld(last)
  } finally { if (!published) unlinkSync(candidate) }
}
