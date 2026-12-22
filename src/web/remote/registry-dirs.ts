import { lstatSync, readdirSync, readFileSync } from "node:fs"
import { userInfo } from "node:os"
import { isAbsolute, join } from "node:path"
import { owned } from "./instance.ts"

export type RegistryReadOpts = { strict?: boolean; parent?: string }

function passwdHome(): string | undefined {
  try { const home = userInfo().homedir; return isAbsolute(home) ? home : undefined } catch { return undefined }
}

function dirKind(dir: string): "enoent" | "ok" | "bad" {
  try {
    const st = lstatSync(dir)
    return st.isSymbolicLink() || !st.isDirectory() || !owned(st.uid) || (st.mode & 0o077) !== 0 ? "bad" : "ok"
  } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? "enoent" : "bad" }
}

function refuseRegistry(): never {
  throw new Error("Refusing to launch shell: state directory registry cannot be loaded safely.")
}

function reject(opts: RegistryReadOpts | undefined, kind: "enoent" | "ok" | "bad"): boolean {
  if (kind === "ok") return false
  if (kind === "bad" && opts?.strict) refuseRegistry()
  return true
}

export function readRegisteredStateDirs(opts?: RegistryReadOpts): string[] {
  let base = opts?.parent
  if (!base) {
    const home = passwdHome()
    if (!home) { if (opts?.strict) refuseRegistry(); return [] }
    const root = join(home, ".local", "state", "openboard")
    for (const dir of [root, join(root, "registry")]) if (reject(opts, dirKind(dir))) return []
    base = join(root, "registry")
  } else if (reject(opts, dirKind(base))) return []
  const regDir = join(base, "dirs")
  if (reject(opts, dirKind(regDir))) return []
  let names: string[]
  try { names = readdirSync(regDir) } catch (error) {
    if (opts?.strict && (error as NodeJS.ErrnoException).code !== "ENOENT") refuseRegistry()
    return []
  }
  const out: string[] = []
  for (const name of names) {
    if (!name.endsWith(".txt")) continue
    const entry = join(regDir, name)
    let dir = ""
    try {
      const fst = lstatSync(entry)
      if (fst.isSymbolicLink() || !fst.isFile() || !owned(fst.uid)) { if (opts?.strict) refuseRegistry(); continue }
      const raw = readFileSync(entry, "utf8")
      dir = ""
      try { const parsed = JSON.parse(raw) as { dir?: unknown }; if (typeof parsed?.dir === "string") dir = parsed.dir } catch { dir = "" }
      if (!dir) dir = raw.replace(/\r?\n$/, "")
      if (!dir || !isAbsolute(dir)) continue
      const dst = lstatSync(dir)
      if (!dst.isSymbolicLink() && dst.isDirectory() && owned(dst.uid)) out.push(dir)
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === "ENOENT"
      if (missing && dir && isAbsolute(dir)) out.push(dir)
      else if (opts?.strict && !missing) refuseRegistry()
    }
  }
  return out
}
