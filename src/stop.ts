import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { formatProcessStart, processCommand, processStart, readLock } from "./lock.ts"

type Proc = { pid: number; start: string }
type ServeRecord = Proc & { port: number; up: Proc }

const OPENCODE = /opencode/
const OPENBOARD = /openboard/
const recordFile = (boardDir: string) => join(boardDir, "state", "up-serve.json")
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function writeServeRecord(boardDir: string, serve: { pid: number; port: number }): void {
  const record: ServeRecord = {
    pid: serve.pid,
    start: processStart(serve.pid) ?? "unknown",
    port: serve.port,
    up: { pid: process.pid, start: processStart(process.pid) ?? "unknown" },
  }
  mkdirSync(join(boardDir, "state"), { recursive: true })
  writeFileSync(recordFile(boardDir), JSON.stringify(record))
}

export const clearServeRecord = (boardDir: string): void => rmSync(recordFile(boardDir), { force: true })

const isProc = (p: unknown): p is Proc => !!p && Number.isSafeInteger((p as Proc).pid) && (p as Proc).pid > 0 && typeof (p as Proc).start === "string"

function readServeRecord(boardDir: string): ServeRecord | undefined {
  try {
    const r = JSON.parse(readFileSync(recordFile(boardDir), "utf8"))
    if (isProc(r) && isProc(r.up)) return r
  } catch { /* none or unreadable */ }
}

/** The pid is alive with the recorded start. An unknown start (macOS sandbox) is accepted only when the command looks right. */
function same(p: Proc, kind: RegExp): boolean {
  try { process.kill(p.pid, 0) } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EPERM") return false }
  const start = processStart(p.pid)
  if (start === undefined) return false
  if (start === p.start) return true
  return (start === "unknown" || p.start === "unknown") && kind.test(processCommand(p.pid) ?? "")
}

function signal(pid: number, sig: NodeJS.Signals, tree: boolean): void {
  if (tree) { try { process.kill(-pid, sig); return } catch { /* not a group leader */ } }
  try { process.kill(pid, sig) } catch { /* gone */ }
}

async function terminate(pid: number, running: () => boolean, tree: boolean, ms = 5000): Promise<void> {
  signal(pid, "SIGTERM", tree)
  for (const [sig, limit] of [["SIGKILL", ms], [undefined, 2000]] as const) {
    const deadline = Date.now() + limit
    while (running() && Date.now() < deadline) await sleep(50)
    if (!running()) return
    if (sig) signal(pid, sig, tree)
  }
}

const describe = (p: Proc) => {
  const command = processCommand(p.pid)
  return `pid ${p.pid} (${command ? `${command}, ` : ""}started ${formatProcessStart(p.start)})`
}

export function holderMessage(boardDir: string): string | undefined {
  const holder = readLock(join(boardDir, "log"))
  return holder && describe(holder)
}

export async function reapOrphanedServe(boardDir: string): Promise<{ pid: number; start: string } | undefined> {
  const record = readServeRecord(boardDir)
  if (!record || same(record.up, OPENBOARD)) return
  clearServeRecord(boardDir)
  if (!same(record, OPENCODE)) return
  await terminate(record.pid, () => same(record, OPENCODE), true)
  return record
}

export async function stopBoard(boardDir: string, force: boolean, out: (s: string) => void, err: (s: string) => void): Promise<number> {
  const logDir = join(boardDir, "log")
  const holder = readLock(logDir)
  const record = readServeRecord(boardDir)
  const serve = record && same(record, OPENCODE) ? record : undefined
  if (!holder && !serve) {
    clearServeRecord(boardDir)
    out("nothing running")
    return 0
  }
  if (holder && holder.pid !== serve?.pid) {
    if (!force) {
      err(`The journal is held by ${describe(holder)}; openboard up did not start it. Stop it yourself, or run openboard stop --force.`)
      return 1
    }
    const who = describe(holder)
    await terminate(holder.pid, () => readLock(logDir)?.id === holder.id, false)
    out(`stopped ${who}`)
    return 0
  }
  const up = record && same(record.up, OPENBOARD) ? record.up : undefined
  if (up) await terminate(up.pid, () => same(up, OPENBOARD), false)
  const orphan = serve && same(serve, OPENCODE) ? serve : undefined
  if (orphan) await terminate(orphan.pid, () => same(orphan, OPENCODE), true)
  clearServeRecord(boardDir)
  out(up
    ? `stopped openboard up (pid ${up.pid}) and its opencode serve (pid ${serve!.pid})`
    : `stopped orphaned opencode serve (pid ${serve!.pid}, started ${formatProcessStart(serve!.start)}, port ${record!.port})`)
  return 0
}
