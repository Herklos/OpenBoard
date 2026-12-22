import { readInstanceCredential } from "../instances/registry.ts"
import { verifyRemoteIdentity } from "../instances/probe-helpers.ts"
import { showsData, type BoardInstance } from "../instances/store.ts"
import type { NotificationPollBoard } from "./poller.ts"

export type VerifiedNotificationBoard = {
  board: NotificationPollBoard
  token: string
}

type VerifyIdentity = (baseUrl: string, id: string, fingerprint: string, signal?: AbortSignal) => Promise<boolean>

export async function collectVerifiedBoards(
  instances: BoardInstance[],
  signal?: AbortSignal,
  verify: VerifyIdentity = verifyRemoteIdentity,
): Promise<VerifiedNotificationBoard[]> {
  const ready: VerifiedNotificationBoard[] = []
  for (const item of instances) {
    if (signal?.aborted) return ready
    if (item.kind !== "remote" || !showsData(item.status)) continue
    const cred = readInstanceCredential(item.id)
    if (!cred?.token || (cred.baseUrl && item.baseUrl && cred.baseUrl !== item.baseUrl)) continue
    let ok = false
    try {
      ok = await verify(item.baseUrl, item.id, cred.fingerprint || item.fingerprint || "", signal)
    } catch {
      ok = false
    }
    if (signal?.aborted) return ready
    if (!ok) continue
    ready.push({
      board: { id: item.id, name: item.name, status: item.status, baseUrl: item.baseUrl },
      token: cred.token,
    })
  }
  return ready
}
