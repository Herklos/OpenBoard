import type { BoardLiveEvent } from "@openboard/api"
import { ApiError } from "@openboard/api"

export type LiveNote = BoardLiveEvent | { type: "poll" }

type Job = () => Promise<unknown>
const jobs = new Set<Job>()
const ears = new Set<(event: LiveNote) => void>()
const ticks = new Set<() => void>()
let restarting = false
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
  restarting = false
  emit()
}

function terminal(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false
  return error.status === 401 || error.status === 403 || error.kind === "unauthorized" || error.kind === "forbidden" || error.kind === "expired" || error.kind === "revoked"
}

export function notifyRecovered() {
  if (!restarting) return
  restarting = false
  emit()
}

export function noteStreamReset() {
  const ticket = ++flight
  restarting = true
  emit()
  void Promise.all([...jobs].map((job) => job())).then(() => {
    if (ticket !== flight) return
    restarting = false
    emit()
  }).catch((error: unknown) => {
    if (ticket !== flight) return
    if (terminal(error)) {
      restarting = false
      emit()
    }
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
