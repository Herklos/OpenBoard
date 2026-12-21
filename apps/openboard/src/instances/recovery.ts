import type { BoardLiveEvent } from "@openboard/api"

export type LiveNote = BoardLiveEvent | { type: "poll" }

export const errMsg = (error: unknown) => error instanceof Error ? error.message : "Request failed"
export const aborted = (error: unknown) =>
  Boolean(error && typeof error === "object" && (error as { kind?: string }).kind === "aborted")

/** Superseded/aborted recovery refreshes must reject so the restart banner stays up. */
export function staleRecovery(asRecovery: boolean, reason?: unknown): void {
  if (asRecovery) throw reason ?? Object.assign(new Error("aborted"), { kind: "aborted" })
}

type Job = () => Promise<unknown>
export type RecoveryJob = { id: number; stop: () => void }

const jobs = new Map<number, Job>()
const failed = new Set<number>()
const recovered = new Set<number>()
const ears = new Set<(event: LiveNote) => void>()
const ticks = new Set<() => void>()
let nextId = 1
let restarting = false
let waiting = false
let flight = 0
let seenToken = ""

export function recoveryRestarting(): boolean {
  return restarting
}

export function subscribeRecovery(fn: () => void): () => void {
  ticks.add(fn)
  return () => { ticks.delete(fn) }
}

function emit() {
  for (const fn of ticks) fn()
}

function clearIfSettled() {
  if (waiting || failed.size > 0 || !restarting) return
  restarting = false
  emit()
}

export function subscribeBoardLive(fn: (event: LiveNote) => void): () => void {
  ears.add(fn)
  return () => { ears.delete(fn) }
}

export function publishLive(event: LiveNote) {
  for (const fn of ears) fn(event)
}

export function registerRecoveryJob(job: Job): RecoveryJob {
  const id = nextId++
  jobs.set(id, job)
  return {
    id,
    stop: () => {
      jobs.delete(id)
      recovered.delete(id)
      if (failed.delete(id)) clearIfSettled()
    },
  }
}

export function noteRecoveryToken(next: string) {
  if (next === seenToken) return
  seenToken = next
  flight += 1
  waiting = false
  failed.clear()
  recovered.clear()
  restarting = false
  emit()
}

export function notifyRecovered(id: number) {
  if (jobs.has(id)) recovered.add(id)
  failed.delete(id)
  if (waiting) return
  clearIfSettled()
}

export function noteStreamReset() {
  const ticket = ++flight
  restarting = true
  waiting = true
  failed.clear()
  recovered.clear()
  emit()
  const pending = [...jobs.entries()].map(([id, job]) =>
    Promise.resolve().then(() => job()).then(() => true).catch(() => {
      if (ticket === flight && jobs.has(id) && !recovered.has(id)) failed.add(id)
      return false
    }),
  )
  void Promise.all(pending).then(() => {
    if (ticket !== flight) return
    waiting = false
    if (failed.size === 0) restarting = false
    emit()
  })
}

const shellEars = new Set<() => void>()

export function refreshShellMeta() {
  for (const fn of shellEars) fn()
}

export function subscribeShellRefresh(fn: () => void): () => void {
  shellEars.add(fn)
  return () => { shellEars.delete(fn) }
}

const writeEars = new Set<(value: boolean) => void>()
let knownWrite: boolean | null = null

export function noteShellWrite(value: boolean) {
  knownWrite = value
  for (const fn of writeEars) fn(value)
}

export function readShellWrite(): boolean | null {
  return knownWrite
}

export function subscribeShellWrite(fn: (value: boolean) => void): () => void {
  writeEars.add(fn)
  return () => { writeEars.delete(fn) }
}
