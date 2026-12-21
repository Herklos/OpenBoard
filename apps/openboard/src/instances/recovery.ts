import type { BoardLiveEvent } from "@openboard/api"

export type LiveNote = BoardLiveEvent | { type: "poll" }

export const errMsg = (error: unknown) => error instanceof Error ? error.message : "Request failed"
export const aborted = (error: unknown) =>
  Boolean(error && typeof error === "object" && (error as { kind?: string }).kind === "aborted")

type Job = () => Promise<unknown>
const jobs = new Set<Job>()
const ears = new Set<(event: LiveNote) => void>()
const ticks = new Set<() => void>()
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

export function subscribeBoardLive(fn: (event: LiveNote) => void): () => void {
  ears.add(fn)
  return () => { ears.delete(fn) }
}

export function publishLive(event: LiveNote) {
  for (const fn of ears) fn(event)
}

export function registerRecoveryJob(job: Job): () => void {
  jobs.add(job)
  return () => { jobs.delete(job) }
}

export function noteRecoveryToken(next: string) {
  if (next === seenToken) return
  seenToken = next
  flight += 1
  waiting = false
  restarting = false
  emit()
}

export function notifyRecovered() {
  if (!restarting || waiting) return
  restarting = false
  emit()
}

export function noteStreamReset() {
  const ticket = ++flight
  restarting = true
  waiting = true
  emit()
  const pending = [...jobs].map((job) => Promise.resolve().then(() => job()).then(() => true).catch(() => false))
  void Promise.all(pending).then((oks) => {
    if (ticket !== flight) return
    waiting = false
    if (oks.every(Boolean)) restarting = false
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
