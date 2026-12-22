import { acquireShellLease } from "./pair-runtime.ts"

type LeaseStart = { sessionID?: unknown; callID?: unknown; id?: unknown; command?: unknown }
type LeaseEnd = { sessionID?: unknown; id?: unknown; input?: { command?: unknown } }

function text(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function commandOf(e: LeaseStart & LeaseEnd, done: boolean): string {
  const command = done ? e.input?.command : e.command
  return typeof command === "string" ? command : ""
}

/** Per-invocation key: call id, else a command fallback that cannot collide with an id. */
function leaseKey(e: LeaseStart & LeaseEnd, done: boolean): string {
  const raw = done ? e.id : (e.callID ?? e.id)
  if (typeof raw === "string" && raw) return raw
  const command = commandOf(e, done)
  return command ? `cmd:${text(e.sessionID)}\0${command}` : ""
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
      enqueue(leaseKey(e, false), held.release)
      return held.value
    },
    release(e: LeaseEnd): void {
      const key = leaseKey(e, true)
      const queue = key ? queues.get(key) : undefined
      queue?.shift()?.()
      if (queue && queue.length === 0) queues.delete(key)
    },
    releaseAll(): void {
      for (const queue of queues.values()) for (const release of queue) release()
      queues.clear()
    },
  }
}
