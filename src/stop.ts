import { spawnSync } from "node:child_process"
import { mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { formatProcessStart, processAlive, processCommand, processStart, readLock } from "./lock.ts"

type Proc = { pid: number; start: string }
type ServeRecord = Proc & { port: number; up: Proc }

const OPENBOARD = /openboard|main\.(ts|js)/
const recordFile = (boardDir: string) => join(boardDir, "state", "up-serve.json")
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function writeServeRecord(boardDir: string, serve: { pid: number; port: number }): void {
  const record: ServeRecord = {
    pid: serve.pid,
    start: processStart(serve.pid) ?? "unknown",
    port: serve.port,
    up: { pid: process.pid, start: processStart(process.pid) ?? "unknown" },
  }
  const kept = readServeRecords(boardDir).filter((r) => r.up.pid !== process.pid && verified(r))
  saveRecords(boardDir, [...kept, record])
}

export function clearServeRecord(boardDir: string): void {
  saveRecords(boardDir, readServeRecords(boardDir).filter((r) => r.up.pid !== process.pid))
}

const isProc = (p: unknown): p is Proc => !!p && typeof p === "object" && Number.isSafeInteger((p as Proc).pid) && (p as Proc).pid > 0 && typeof (p as Proc).start === "string"

function isServeRecord(r: unknown): r is ServeRecord {
  if (typeof r !== "object" || r === null) return false
  const o = r as Record<string, unknown>
  return isProc({ pid: o.pid, start: o.start }) && isProc(o.up) && typeof o.port === "number" && Number.isSafeInteger(o.port) && o.port > 0
}

function readServeRecords(boardDir: string): ServeRecord[] {
  try {
    const raw = JSON.parse(readFileSync(recordFile(boardDir), "utf8")) as unknown
    const nested = raw && typeof raw === "object" && Array.isArray((raw as { serves?: unknown }).serves) ? (raw as { serves: unknown[] }).serves : undefined
    const list = Array.isArray(raw) ? raw : nested ?? [raw]
    return list.filter(isServeRecord)
  } catch { return [] }
}

function saveRecords(boardDir: string, records: ServeRecord[]): void {
  if (records.length === 0) {
    rmSync(recordFile(boardDir), { force: true })
    return
  }
  mkdirSync(join(boardDir, "state"), { recursive: true })
  writeFileSync(recordFile(boardDir), JSON.stringify(records.length === 1 ? records[0] : { serves: records }))
}

function verified(p: Proc): boolean {
  if (!processAlive(p.pid)) return false
  const start = processStart(p.pid)
  return start !== undefined && start !== "unknown" && start === p.start
}

function signal(pid: number, sig: NodeJS.Signals, tree: boolean): void {
  if (tree) { try { process.kill(-pid, sig); return } catch { /* not a group leader */ } }
  try { process.kill(pid, sig) } catch { /* gone */ }
}

async function reapWait(pid: number): Promise<void> {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    try { process.kill(pid, 0) } catch { return }
    if (processAlive(pid)) return
    await sleep(20)
  }
}

async function terminate(pid: number, running: () => boolean, tree: boolean, ms = 5000): Promise<void> {
  signal(pid, "SIGTERM", tree)
  for (const [sig, limit] of [["SIGKILL", ms], [undefined, 2000]] as const) {
    const deadline = Date.now() + limit
    while (running() && Date.now() < deadline) await sleep(50)
    if (!running()) {
      await reapWait(pid)
      return
    }
    if (sig) signal(pid, sig, tree)
  }
  await reapWait(pid)
}

const describe = (p: Proc) => {
  const command = processCommand(p.pid)
  return `pid ${p.pid} (${command ? `${command}, ` : ""}started ${formatProcessStart(p.start)})`
}

export function holderMessage(boardDir: string): string | undefined {
  const holder = readLock(join(boardDir, "log"))
  return holder && describe(holder)
}

function parentPid(pid: number): number | undefined {
  if (process.platform === "linux") {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/)[1])
      return Number.isInteger(ppid) && ppid > 0 ? ppid : undefined
    } catch { return }
  }
  if (process.platform === "darwin") {
    const ps = spawnSync("/bin/ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8", timeout: 1000 })
    const ppid = Number(ps.stdout.trim())
    return !ps.error && ps.status === 0 && Number.isInteger(ppid) && ppid > 0 ? ppid : undefined
  }
}

function descendant(pid: number, root: number): boolean {
  const seen = new Set<number>()
  let cur = parentPid(pid)
  while (cur && cur > 1 && !seen.has(cur)) {
    if (cur === root) return true
    seen.add(cur)
    cur = parentPid(cur)
  }
  return false
}

function processArgs(pid: number): string[] | undefined {
  if (process.platform === "linux") {
    try {
      const args = readFileSync(`/proc/${pid}/cmdline`).toString("utf8").split("\0").filter(Boolean)
      return args.length ? args : undefined
    } catch { return }
  }
  const command = processCommand(pid)
  return command ? command.split(" ") : undefined
}

function processCwd(pid: number): string | undefined {
  if (process.platform === "linux") {
    try { return readlinkSync(`/proc/${pid}/cwd`) } catch { return }
  }
  if (process.platform === "darwin") {
    const ps = spawnSync("/usr/sbin/lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8", timeout: 1000 })
    if (ps.error || ps.status !== 0) return
    return ps.stdout.split("\n").find((line) => line.startsWith("n"))?.slice(1)
  }
}

function discoverUps(root: string): Proc[] {
  let real: string
  try { real = realpathSync(root) } catch { return [] }
  const pids = process.platform === "linux"
    ? readdirSync("/proc").map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : process.platform === "darwin"
      ? (spawnSync("/bin/ps", ["-ax", "-o", "pid="], { encoding: "utf8", timeout: 1000 }).stdout.match(/\d+/g) ?? []).map(Number)
      : []
  const found: Proc[] = []
  for (const pid of pids) {
    if (pid === process.pid) continue
    const cwd = processCwd(pid)
    if (!cwd) continue
    try { if (realpathSync(cwd) !== real) continue } catch { continue }
    const args = processArgs(pid)
    if (!args?.includes("up") || !OPENBOARD.test(args.join(" "))) continue
    const start = processStart(pid)
    if (!start || start === "unknown") continue
    found.push({ pid, start })
  }
  return found
}

export async function reapOrphanedServe(boardDir: string): Promise<{ pid: number; start: string } | undefined> {
  const remain: ServeRecord[] = []
  let stopped: ServeRecord | undefined
  for (const record of readServeRecords(boardDir)) {
    if (verified(record.up)) { remain.push(record); continue }
    if (!verified(record)) continue
    await terminate(record.pid, () => verified(record), true)
    if (verified(record)) remain.push(record)
    else stopped ??= record
  }
  saveRecords(boardDir, remain)
  return stopped
}

export async function stopBoard(boardDir: string, force: boolean, out: (s: string) => void, err: (s: string) => void): Promise<number> {
  const records = readServeRecords(boardDir)
  const serves = records.filter((r) => verified(r))
  const ups: Proc[] = []
  const seen = new Set<number>()
  for (const proc of [...records.filter((r) => verified(r.up)).map((r) => r.up), ...discoverUps(dirname(boardDir))]) {
    if (seen.has(proc.pid)) continue
    seen.add(proc.pid)
    ups.push(proc)
  }
  const holder = readLock(join(boardDir, "log"))
  const owned = (pid: number) => serves.some((s) => s.pid === pid || descendant(pid, s.pid)) || ups.some((u) => u.pid === pid || descendant(pid, u.pid))
  if (!holder && serves.length === 0 && ups.length === 0) {
    saveRecords(boardDir, [])
    out("nothing running")
    return 0
  }
  if (holder && !owned(holder.pid)) {
    if (!force) {
      err(`The journal is held by ${describe(holder)}; openboard up did not start it. Stop it yourself, or run openboard stop --force.`)
      return 1
    }
    if (!verified(holder)) {
      err(`The journal is held by ${describe(holder)}; its start time is not verified, so it was not signalled.`)
      return 1
    }
    const who = describe(holder)
    await terminate(holder.pid, () => verified(holder), false)
    if (verified(holder)) {
      err(`pid ${holder.pid} is still running`)
      return 1
    }
    out(`stopped ${who}`)
    return 0
  }
  for (const up of ups) if (verified(up)) await terminate(up.pid, () => verified(up), false)
  for (const serve of serves) if (verified(serve)) await terminate(serve.pid, () => verified(serve), true)
  if (holder && verified(holder)) await terminate(holder.pid, () => verified(holder), true)
  saveRecords(boardDir, readServeRecords(boardDir).filter((r) => verified(r) || verified(r.up)))
  const stoppedUp = ups.filter((u) => !verified(u))
  const stoppedServe = serves.filter((s) => !verified(s))
  if (stoppedUp.length && stoppedServe.length)
    out(`stopped openboard up (pid ${stoppedUp[0]!.pid}) and its opencode serve (pid ${stoppedServe[0]!.pid})`)
  else if (stoppedUp.length)
    out(`stopped openboard up (pid ${stoppedUp.map((u) => u.pid).join(", ")})`)
  else if (stoppedServe[0])
    out(`stopped orphaned opencode serve (pid ${stoppedServe[0].pid}, started ${formatProcessStart(stoppedServe[0].start)}, port ${stoppedServe[0].port})`)
  else {
    err("nothing stopped")
    return 1
  }
  return 0
}
