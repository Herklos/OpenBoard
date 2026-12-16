import { spawnSync } from "node:child_process"
import { mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { formatProcessStart, processAlive, processCommand, processStart, readLock } from "./lock.ts"
import { boardRoot } from "./root.ts"

type Proc = { pid: number; start: string }
type ServeRecord = Proc & { port: number; up: Proc }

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

function signal(pid: number, sig: NodeJS.Signals, tree: boolean, expect?: Proc): void {
  if (expect && !verified(expect)) return
  if (tree) { try { process.kill(-pid, sig); return } catch { /* not a group leader */ } }
  if (expect && !verified(expect)) return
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

async function terminate(proc: Proc, tree: boolean, ms = 5000): Promise<void> {
  const running = () => verified(proc)
  signal(proc.pid, "SIGTERM", tree, proc)
  for (const [sig, limit] of [["SIGKILL", ms], [undefined, 2000]] as const) {
    const deadline = Date.now() + limit
    while (running() && Date.now() < deadline) await sleep(50)
    if (!running()) {
      await reapWait(proc.pid)
      return
    }
    if (sig) signal(proc.pid, sig, tree, proc)
  }
  await reapWait(proc.pid)
}

const describe = (p: Proc) => {
  const command = processCommand(p.pid)
  return `pid ${p.pid} (${command ? `${command}, ` : ""}started ${formatProcessStart(p.start)})`
}

export function holderMessage(boardDir: string): string | undefined {
  const holder = readLock(join(boardDir, "log"))
  return holder && describe(holder)
}

function opencodeArg(command: string | undefined): boolean {
  if (!command) return false
  return command.split(/\s+/).some((word) => {
    const base = word.slice(word.lastIndexOf("/") + 1)
    return base === "opencode" || base.startsWith("opencode.")
  })
}

function serviceStopHint(env: NodeJS.ProcessEnv): string | undefined {
  const bin = env.OPENBOARD_OPENCODE_BIN || "opencode"
  try {
    const result = spawnSync(bin, ["--help"], { encoding: "utf8", timeout: 2000, env })
    if (result.error) return "stop the opencode service"
    const help = `${result.stdout ?? ""}\n${result.stderr ?? ""}`
    return /service stop/.test(help) ? "run `opencode service stop`" : undefined
  } catch { return "stop the opencode service" }
}

export function foreignOpencodeHold(boardDir: string, holder: { pid: number; start: string }, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const command = processCommand(holder.pid)
  if (!opencodeArg(command)) return
  if (readServeRecords(boardDir).some((record) => record.pid === holder.pid || descendant(holder.pid, record.pid))) return
  const who = `pid ${holder.pid} (${command ? `${command}, ` : ""}started ${formatProcessStart(holder.start)})`
  const hint = serviceStopHint(env)
  const fix = hint ? `openboard stop --force stops it, or ${hint}` : "openboard stop --force stops it"
  return `The journal is held by ${who}. ${fix}.`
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
  if (process.platform !== "linux") return
  try {
    const args = readFileSync(`/proc/${pid}/cmdline`).toString("utf8").split("\0").filter(Boolean)
    return args.length ? args : undefined
  } catch { return }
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

function isOpenboardUp(args: string[]): boolean {
  const upAt = args.indexOf("up")
  if (upAt <= 0) return false
  return args.slice(0, upAt).some((arg) => {
    if (arg.startsWith("-")) return false
    const base = arg.slice(arg.lastIndexOf("/") + 1)
    return base === "openboard" || arg.endsWith("/src/main.ts") || arg.endsWith("/dist/main.js") || arg.endsWith("/dist/cli.js")
  })
}

export function upCandidatePids(ps: string): number[] {
  const pids: number[] = []
  for (const line of ps.split("\n")) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line)
    if (!match) continue
    if (isOpenboardUp(match[2]!.split(" "))) pids.push(Number(match[1]))
  }
  return pids
}

function onBoard(cwd: string, real: string): boolean {
  try { if (realpathSync(cwd) === real) return true } catch { return false }
  try { return realpathSync(boardRoot(cwd)) === real } catch { return false }
}

function discoverUps(root: string): Proc[] {
  let real: string
  try { real = realpathSync(root) } catch { return [] }
  const pids = process.platform === "linux"
    ? readdirSync("/proc").map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : process.platform === "darwin"
      ? upCandidatePids(spawnSync("/bin/ps", ["-ax", "-o", "pid=,command="], { encoding: "utf8", timeout: 1000 }).stdout ?? "")
      : []
  const found: Proc[] = []
  for (const pid of pids) {
    if (pid === process.pid) continue
    if (process.platform !== "darwin") {
      const args = processArgs(pid)
      if (!args || !isOpenboardUp(args)) continue
    }
    const cwd = processCwd(pid)
    if (!cwd || !onBoard(cwd, real)) continue
    const start = processStart(pid)
    if (!start || start === "unknown") continue
    found.push({ pid, start })
  }
  return found
}

function sameRecord(a: ServeRecord, b: ServeRecord): boolean {
  return a.pid === b.pid && a.start === b.start && a.port === b.port && a.up.pid === b.up.pid && a.up.start === b.up.start
}

export async function reapOrphanedServe(boardDir: string): Promise<{ pid: number; start: string } | undefined> {
  const original = readServeRecords(boardDir)
  const stopped: ServeRecord[] = []
  const drop: ServeRecord[] = []
  for (const record of original) {
    if (verified(record.up)) continue
    if (!verified(record)) { drop.push(record); continue }
    const holder = readLock(join(boardDir, "log"))
    const childHeld = holder && holder.pid !== record.pid && descendant(holder.pid, record.pid) ? holder : undefined
    await terminate(record, true)
    if (childHeld && verified(childHeld)) await terminate(childHeld, true)
    if (verified(record) || (childHeld && verified(childHeld))) continue
    stopped.push(record)
  }
  const remove = [...stopped, ...drop]
  if (remove.length) {
    const current = readServeRecords(boardDir)
    saveRecords(boardDir, current.filter((r) => !remove.some((s) => sameRecord(s, r))))
  }
  return stopped[0]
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
  const foreign = !!(holder && !owned(holder.pid))
  for (const up of ups) if (verified(up)) await terminate(up, false)
  for (const serve of serves) if (verified(serve)) await terminate(serve, true)
  let holderLine: string | undefined
  if (foreign && holder) {
    if (!force) {
      reportStopped(ups, serves, undefined, out)
      err(`The journal is held by ${describe(holder)}; openboard up did not start it. Stop it yourself, or run openboard stop --force.`)
      saveRecords(boardDir, readServeRecords(boardDir).filter((r) => verified(r) || verified(r.up)))
      return 1
    }
    if (!verified(holder)) {
      reportStopped(ups, serves, undefined, out)
      err(`The journal is held by ${describe(holder)}; its start time is not verified, so it was not signalled.`)
      saveRecords(boardDir, readServeRecords(boardDir).filter((r) => verified(r) || verified(r.up)))
      return 1
    }
    const who = describe(holder)
    await terminate(holder, false)
    if (verified(holder)) {
      reportStopped(ups, serves, undefined, out)
      err(`pid ${holder.pid} is still running`)
      saveRecords(boardDir, readServeRecords(boardDir).filter((r) => verified(r) || verified(r.up)))
      return 1
    }
    holderLine = `stopped ${who}`
  } else if (holder && verified(holder)) await terminate(holder, true)
  saveRecords(boardDir, readServeRecords(boardDir).filter((r) => verified(r) || verified(r.up)))
  if (!reportStopped(ups, serves, holderLine, out)) {
    err("nothing stopped")
    return 1
  }
  return 0
}

function reportStopped(ups: Proc[], serves: ServeRecord[], holderLine: string | undefined, out: (s: string) => void): boolean {
  const stoppedUp = ups.filter((u) => !verified(u))
  const stoppedServe = serves.filter((s) => !verified(s))
  const lines: string[] = []
  if (stoppedUp.length && stoppedServe.length)
    lines.push(`stopped openboard up (pid ${stoppedUp[0]!.pid}) and its opencode serve (pid ${stoppedServe[0]!.pid})`)
  else if (stoppedUp.length)
    lines.push(`stopped openboard up (pid ${stoppedUp.map((u) => u.pid).join(", ")})`)
  else if (stoppedServe[0])
    lines.push(`stopped orphaned opencode serve (pid ${stoppedServe[0].pid}, started ${formatProcessStart(stoppedServe[0].start)}, port ${stoppedServe[0].port})`)
  if (holderLine) lines.push(holderLine)
  for (const line of lines) out(line)
  return lines.length > 0
}
