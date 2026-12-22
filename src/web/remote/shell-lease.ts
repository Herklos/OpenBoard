import { acquireShellLease } from "./pair-runtime.ts"

type LeaseEvt = { sessionID?: unknown; callID?: unknown; id?: unknown; command?: unknown; input?: { command?: unknown } }

function text(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function commandOf(e: LeaseEvt): string {
  return text(e.command) || text(e.input?.command)
}

function idKey(e: LeaseEvt): string {
  const raw = text(e.callID) || text(e.id)
  return raw ? `id:${raw}` : ""
}

function cmdKey(sessionID: string, command: string): string {
  return command ? `cmd:${sessionID}\0${command}` : ""
}

function acquireKey(e: LeaseEvt): string {
  return idKey(e) || cmdKey(text(e.sessionID), commandOf(e))
}

function releaseKeys(e: LeaseEvt): string[] {
  const command = commandOf(e)
  const sessionID = text(e.sessionID)
  return [idKey(e), cmdKey(sessionID, command), sessionID && command ? cmdKey("", command) : ""]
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
    acquire<T>(e: LeaseEvt, build: () => { protectedDirs: readonly string[]; readDeniedDirs: readonly string[]; value: T }): T {
      const held = acquireShellLease(build, parent)
      enqueue(acquireKey(e), held.release)
      return held.value
    },
    release(e: LeaseEvt): void {
      for (const key of releaseKeys(e)) if (key && drop(key)) return
    },
    releaseAll(): void {
      for (const bucket of buckets.values()) for (const release of bucket.releases) release()
      buckets.clear()
    },
  }
}
