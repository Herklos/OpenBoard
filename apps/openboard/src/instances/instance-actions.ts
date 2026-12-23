import type { MutableRefObject } from "react"
import { normalizeFingerprint } from "./pairing"
import { isEndedError, verifyRemoteIdentity } from "./probe-helpers"
import { addRemoteInstance, removeRemoteInstance, saveRegistry, type InstanceRegistry } from "./registry"
import { createProbeClient, type BoardInstance, type InstanceMeta } from "./store"

type Commit = (updater: (cur: InstanceRegistry) => InstanceRegistry, persist?: Parameters<typeof saveRegistry>[3]) => InstanceRegistry

const revokeSelf = (baseUrl: string, token: string) =>
  createProbeClient(baseUrl, token).postRevokeSelf().catch(() => undefined)

const verifyId = (baseUrl: string, id: string, fingerprint?: string) =>
  verifyRemoteIdentity(baseUrl, id, normalizeFingerprint(fingerprint)).catch(() => false)

export async function pairRemoteInstance(
  registryRef: MutableRefObject<InstanceRegistry>,
  commitRegistry: Commit,
  updateInstance: (id: string, patch: Partial<BoardInstance>) => void,
  meta: InstanceMeta,
  token: string,
  force = false,
): Promise<{ ok: boolean; error?: string; warning?: string }> {
  if (!meta.id || meta.id === "local" || !token) return { ok: false, error: "Invalid instance response." }
  const cur = registryRef.current
  const existing = cur.items.find((i) => i.id === meta.id)
  const oldToken = cur.tokens[meta.id]
  if (existing) {
    const oldFp = normalizeFingerprint(existing.fingerprint), newFp = normalizeFingerprint(meta.fingerprint)
    if (oldFp && newFp && oldFp !== newFp) {
      await revokeSelf(meta.baseUrl, token)
      return { ok: false, error: "Board fingerprint does not match the saved instance." }
    }
  }
  try { commitRegistry((prev) => addRemoteInstance(prev, meta, token), { upsertId: meta.id, strictTokens: true }) }
  catch {
    await revokeSelf(meta.baseUrl, token)
    return { ok: false, error: "Could not securely store device credential." }
  }
  let warning: string | undefined
  if (existing && oldToken && oldToken !== token && !force) {
    if (!(await verifyId(existing.baseUrl, existing.id, existing.fingerprint))) {
      warning = "Paired new device, but could not verify the previous endpoint to revoke the old credential."
    } else {
      try { await createProbeClient(existing.baseUrl, oldToken).postRevokeSelf() }
      catch (err) { if (!isEndedError(err)) warning = "Paired new device, but could not revoke the previous device credential on the server." }
    }
    if (warning) updateInstance(meta.id, { error: warning })
  }
  return warning ? { ok: true, warning } : { ok: true }
}

export async function forgetRemoteInstance(
  registryRef: MutableRefObject<InstanceRegistry>,
  commitRegistry: Commit,
  id: string,
  force = false,
  expectedToken?: string,
): Promise<{ ok: boolean; error?: string; failedToken?: string }> {
  if (id === "local") return { ok: false, error: "Cannot remove local board." }
  const cur = registryRef.current
  const target = cur.items.find((i) => i.id === id)
  const tok = cur.tokens[id] ?? ""
  if (force && expectedToken !== undefined && tok !== expectedToken) {
    return { ok: false, error: "Board credential changed. Try removing again." }
  }
  if (target && !force) {
    if (!tok) {
      return { ok: false, error: "No active session credential for this board. Confirm local-only removal to forget it here.", failedToken: "" }
    }
    if (!(await verifyId(target.baseUrl, target.id, target.fingerprint))) {
      return { ok: false, error: "Could not verify board identity before revoking device. Confirm local-only removal to forget it here.", failedToken: tok }
    }
    try { await createProbeClient(target.baseUrl, tok).postRevokeSelf() }
    catch (error) { if (!isEndedError(error)) return { ok: false, error: "Could not revoke device on server. Retry or remove locally.", failedToken: tok } }
  }
  commitRegistry((prev) => removeRemoteInstance(prev, id, expectedToken ?? tok), { removeId: id })
  return { ok: true }
}
