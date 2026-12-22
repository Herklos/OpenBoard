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

export function createShellLeaseTracker(parent?: string) {
  const queues = new Map<string, Array<() => void>>()
  const enqueue = (key: string, release: () => void) => {
    if (!key) return
    const queue = queues.get(key)
    if (queue) queue.push(release)
    else queues.set(key, [release])
  }
  return {
    acquire<T>(e: LeaseStart, build: () => { protectedDirs: readonly string[]; readDeniedDirs: readonly string[]; value: T }): T {
      const held = acquireShellLease(build, parent)
      enqueue(acquireKey(e), held.release)
      return held.value
    },
    release(e: LeaseEnd): void {
      for (const key of releaseKeys(e)) {
        const queue = key ? queues.get(key) : undefined
        if (!queue?.length) continue
        queue.shift()?.()
        if (queue.length === 0) queues.delete(key)
        return
      }
    },
    releaseAll(): void {
      for (const queue of queues.values()) for (const release of queue) release()
      queues.clear()
    },
  }
}
