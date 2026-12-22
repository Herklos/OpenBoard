import { statSync } from "node:fs"
import { join } from "node:path"
import { readPrivateFile, withPrivateStateDir } from "./state.ts"

type Hit = { ino: number; mtimeMs: number; size: number; epoch: number }
const hits = new Map<string, Hit>()
export let rateEpochReads = 0
export function resetRateEpochReads(): void { rateEpochReads = 0 }

function epochOf(raw: string | undefined): number {
  if (!raw) return 0
  try {
    const parsed = JSON.parse(raw) as { pairing?: { rate_epoch?: unknown } }
    const epoch = parsed.pairing?.rate_epoch
    return typeof epoch === "number" && Number.isFinite(epoch) ? epoch : 0
  } catch { return 0 }
}

export function cachedRateEpoch(root: string | undefined, stateDir: string | undefined, mem: number): number {
  if (!root) return mem
  let file = ""
  try { file = withPrivateStateDir(root, { stateDir }, (ctx) => join(ctx.dir, `${ctx.key}.devices.json`)) }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0; throw error }
  let st: ReturnType<typeof statSync>
  try { st = statSync(file) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") { hits.delete(file); return 0 }
    throw error
  }
  const hit = hits.get(file)
  if (hit && hit.ino === st.ino && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.epoch
  rateEpochReads++
  let epoch = 0
  try { epoch = withPrivateStateDir(root, { stateDir }, (ctx) => epochOf(readPrivateFile(join(ctx.dir, `${ctx.key}.devices.json`)))) }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0; throw error }
  hits.set(file, { ino: st.ino, mtimeMs: st.mtimeMs, size: st.size, epoch })
  return epoch
}
