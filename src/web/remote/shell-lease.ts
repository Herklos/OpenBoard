import { acquireShellLease } from "./pair-runtime.ts"

type LeaseStart = { sessionID?: unknown; callID?: unknown; id?: unknown; command?: unknown }
type LeaseEnd = { sessionID?: unknown; id?: unknown; input?: { command?: unknown } }

function text(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function acquireKey(e: LeaseStart): string {
  const raw = text(e.callID) || text(e.id)
  if (raw) return `id:${raw}`
  const command = text(e.command)
  return command ? `cmd:${text(e.sessionID)}\0${command}` : ""
}

function releaseKeys(e: LeaseEnd): string[] {
  const command = text(e.input?.command)
  const sessionID = text(e.sessionID)
  return [
    text(e.id) ? `id:${text(e.id)}` : "",
    command && sessionID ? `cmd:${sessionID}\0${command}` : "",
    command ? `cmd:\0${command}` : "",
  ]
}

type LeaseBucket = { active: number; releases: Array<() => void> }

export function createShellLeaseTracker(parent?: string) {
  const buckets = new Map<string, LeaseBucket>()
  const enqueue = (key: string, release: () => void) => {
    if (!key) return
    const bucket = buckets.get(key)
    if (bucket) { bucket.active++; bucket.releases.push(release) }
    else buckets.set(key, { active: 1, releases: [release] })
  }
  const drop = (key: string): boolean => {
    const bucket = buckets.get(key)
    if (!bucket?.active) return false
    if (!key.startsWith("cmd:")) {
      bucket.releases.shift()?.()
      if (--bucket.active <= 0) buckets.delete(key)
      return true
    }
    if (--bucket.active > 0) return true
    for (const release of bucket.releases) release()
    buckets.delete(key)
    return true
  }
  return {
    acquire<T>(e: LeaseStart, build: () => { protectedDirs: readonly string[]; readDeniedDirs: readonly string[]; value: T }): T {
      const held = acquireShellLease(build, parent)
      enqueue(acquireKey(e), held.release)
      return held.value
    },
    release(e: LeaseEnd): void {
      for (const key of releaseKeys(e)) if (key && drop(key)) return
    },
    releaseAll(): void {
      for (const bucket of buckets.values()) for (const release of bucket.releases) release()
      buckets.clear()
    },
  }
}
