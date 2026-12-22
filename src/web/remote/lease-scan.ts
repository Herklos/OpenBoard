import { lstatSync, readdirSync, readFileSync, unlinkSync } from "node:fs"
import { join } from "node:path"
import { processAlive, processStart, sameProcessStart } from "../../lock.ts"
import { owned } from "./instance.ts"

const FAIL = "Refusing to enable pairing: shell lease registry is unavailable."
type ShellLease = { pid: number; start: string; protected: string[]; readDenied: string[] }

export function scanShellLeases(dir: string): ShellLease[] {
  let names: string[]
  try { names = readdirSync(dir) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
    throw new Error(FAIL)
  }
  const out: ShellLease[] = []
  for (const name of names) {
    if (!name.endsWith(".json")) continue
    const file = join(dir, name)
    let st: ReturnType<typeof lstatSync>
    try { st = lstatSync(file) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue
      throw new Error(FAIL)
    }
    if (st.isSymbolicLink() || !st.isFile() || !owned(st.uid)) throw new Error(FAIL)
    let raw: string
    try { raw = readFileSync(file, "utf8") } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue
      throw new Error(FAIL)
    }
    let row: Partial<ShellLease>
    try { row = JSON.parse(raw) as Partial<ShellLease> } catch { throw new Error(FAIL) }
    const pid = row.pid
    const shaped = typeof pid === "number" && typeof row.start === "string" && Array.isArray(row.protected) && Array.isArray(row.readDenied)
      && row.protected.every((item) => typeof item === "string") && row.readDenied.every((item) => typeof item === "string")
    if (!shaped || pid === undefined) throw new Error(FAIL)
    const start = processStart(pid)
    if (!start || !processAlive(pid) || !sameProcessStart(start, row.start as string)) {
      try { unlinkSync(file) } catch { /* gone */ }
      continue
    }
    out.push({ pid, start: row.start as string, protected: row.protected as string[], readDenied: row.readDenied as string[] })
  }
  return out
}
