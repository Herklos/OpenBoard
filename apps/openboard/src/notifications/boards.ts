import { readInstanceCredential } from "../instances/registry.ts"
import { verifyRemoteIdentity } from "../instances/probe-helpers.ts"
import { showsData, type BoardInstance } from "../instances/store.ts"
import type { NotificationPollBoard } from "./poller.ts"

export type VerifiedNotificationBoard = {
  board: NotificationPollBoard
  token: string
}

type VerifyIdentity = (baseUrl: string, id: string, fingerprint: string, signal?: AbortSignal) => Promise<boolean>

async function verifyOne(
  item: BoardInstance,
  signal: AbortSignal | undefined,
  verify: VerifyIdentity,
): Promise<VerifiedNotificationBoard | null | "retry"> {
  if (item.kind !== "remote" || !showsData(item.status)) return null
  const cred = readInstanceCredential(item.id)
  if (!cred?.token || (cred.baseUrl && item.baseUrl && cred.baseUrl !== item.baseUrl)) return null
  let ok = false
  try {
    ok = await verify(item.baseUrl, item.id, cred.fingerprint || item.fingerprint || "", signal)
  } catch {
    ok = false
  }
  if (signal?.aborted) return null
  if (!ok) return "retry"
  return {
    board: { id: item.id, name: item.name, status: item.status, baseUrl: item.baseUrl },
    token: cred.token,
  }
}

export async function collectVerifiedBoards(
  instances: BoardInstance[],
  signal?: AbortSignal,
  verify: VerifyIdentity = verifyRemoteIdentity,
): Promise<VerifiedNotificationBoard[]> {
  const ready: VerifiedNotificationBoard[] = []
  for (const item of instances) {
    if (signal?.aborted) return ready
    const row = await verifyOne(item, signal, verify)
    if (row && row !== "retry") ready.push(row)
  }
  return ready
}

export function watchVerifiedBoards(
  instances: BoardInstance[],
  signal: AbortSignal,
  onReady: (rows: VerifiedNotificationBoard[]) => void,
  options?: { intervalMs?: number; verify?: VerifyIdentity },
): void {
  const verify = options?.verify ?? verifyRemoteIdentity
  const intervalMs = options?.intervalMs ?? 15_000
  const ready = new Map<string, VerifiedNotificationBoard>()
  let pending = instances.slice()
  let timer: ReturnType<typeof setInterval> | null = null
  let running = false
  const publish = () => { if (!signal.aborted) onReady([...ready.values()]) }
  const attempt = async () => {
    if (running || signal.aborted) return
    running = true
    const batch = pending.slice()
    const again: BoardInstance[] = []
    for (const item of batch) {
      if (signal.aborted) break
      const row = await verifyOne(item, signal, verify)
      if (signal?.aborted) break
      if (row === "retry") again.push(item)
      else if (row) ready.set(item.id, row)
    }
    running = false
    pending = again
    publish()
    if (signal.aborted || pending.length === 0) {
      if (timer) clearInterval(timer)
      timer = null
      return
    }
    if (!timer) timer = setInterval(() => { void attempt() }, intervalMs)
  }
  signal.addEventListener("abort", () => { if (timer) clearInterval(timer) }, { once: true })
  void attempt()
}
