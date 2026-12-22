import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DEV_ENTRY, PLUGIN_PATH, devPluginEntry, pluginDrift, sha } from "../../install.ts"
import { processAlive, processStart, readLock } from "../../lock.ts"
import { owned } from "./instance.ts"
import { passwdHome } from "./pair-runtime.ts"

const OUTDATED = "Sandbox plugin is outdated; run 'openboard init' and restart opencode before enabling pairing."
const OLDER = "Running opencode uses an older sandbox plugin; restart opencode before enabling pairing."
const OTHER = "Another running opencode process uses an older sandbox plugin; restart all opencode instances before enabling pairing."

export type PluginSandboxMarker = { version: 1; pid: number; start: string; pairing_guard: true; plugin_sha: string }

let exitHooked = false

function privateDir(dir: string, create: boolean): string | undefined {
  const check = () => {
    const st = lstatSync(dir)
    if (st.isSymbolicLink() || !st.isDirectory() || !owned(st.uid)) return undefined
    if ((st.mode & 0o077) !== 0) {
      if (!create) return undefined
      chmodSync(dir, 0o700)
      const again = lstatSync(dir)
      if (again.isSymbolicLink() || !again.isDirectory() || !owned(again.uid) || (again.mode & 0o077) !== 0) return undefined
    }
    return dir
  }
  try { return check() } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !create) return undefined
  }
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
    return check()
  } catch { return undefined }
}

function pluginsDir(create: boolean): string | undefined {
  const home = passwdHome()
  if (!home) return undefined
  const root = join(home, ".local", "state", "openboard")
  if (!privateDir(root, create) || !privateDir(join(root, "registry"), create)) return undefined
  return privateDir(join(root, "registry", "plugins"), create)
}

function parseMarker(file: string): PluginSandboxMarker | undefined {
  try {
    const st = lstatSync(file)
    if (st.isSymbolicLink() || !st.isFile() || !owned(st.uid) || (st.mode & 0o077) !== 0) return
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<PluginSandboxMarker>
    if (parsed.version !== 1 || parsed.pairing_guard !== true || typeof parsed.pid !== "number" || typeof parsed.start !== "string" || typeof parsed.plugin_sha !== "string") return
    return parsed as PluginSandboxMarker
  } catch { return }
}

function pruneDeadMarkers(): void {
  const dir = pluginsDir(false)
  if (!dir) return
  let names: string[] = []
  try { names = readdirSync(dir) } catch { return }
  for (const name of names) {
    const match = /^(\d+)\.json$/.exec(name)
    if (!match) continue
    const pid = Number(match[1])
    if (!processAlive(pid)) {
      try { unlinkSync(join(dir, name)) } catch { /* gone */ }
    }
  }
}

function writeUserMarker(marker: PluginSandboxMarker): void {
  const dir = pluginsDir(true)
  if (!dir) throw new Error("Refusing to record the sandbox plugin marker.")
  pruneDeadMarkers()
  const file = join(dir, `${marker.pid}.json`)
  const tmp = join(dir, `.${marker.pid}.tmp`)
  writeFileSync(tmp, JSON.stringify(marker) + "\n", { mode: 0o600 })
  renameSync(tmp, file)
  if (!exitHooked) {
    exitHooked = true
    process.on("exit", () => { try { unlinkSync(file) } catch { /* gone */ } })
  }
}

export function writePluginSandbox(root: string): void {
  const logDir = join(root, ".board", "log")
  mkdirSync(logDir, { recursive: true, mode: 0o700 })
  let pluginSha = ""
  const installed = join(root, PLUGIN_PATH)
  const source = existsSync(installed) || !devPluginEntry(root) ? installed : join(root, DEV_ENTRY)
  try { pluginSha = sha(readFileSync(source)) } catch { /* the plugin file is recorded empty until it exists */ }
  const marker: PluginSandboxMarker = { version: 1, pid: process.pid, start: processStart(process.pid) ?? "unknown", pairing_guard: true, plugin_sha: pluginSha }
  const tmp = join(logDir, `.plugin-sandbox.${process.pid}.tmp`)
  writeFileSync(tmp, JSON.stringify(marker) + "\n", { mode: 0o600 })
  renameSync(tmp, join(logDir, "plugin-sandbox.json"))
  writeUserMarker(marker)
}

function readMarker(boardDir: string): PluginSandboxMarker | undefined {
  return parseMarker(join(boardDir, "log", "plugin-sandbox.json"))
}

function baseName(value: string): string {
  const slash = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\"))
  return slash === -1 ? value : value.slice(slash + 1)
}

export function listSameUserOpencodePids(): number[] | null {
  const uid = process.getuid?.()
  if (uid === undefined) return []
  let text = ""
  try { text = execFileSync("ps", ["-u", String(uid), "-o", "pid=,comm=,args="], { encoding: "utf8", timeout: 1000 }) }
  catch { return null }
  const pids: number[] = []
  for (const line of text.split("\n")) {
    const parts = line.trim().split(/\s+/)
    const pid = Number(parts[0])
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue
    const comm = baseName(parts[1] ?? "")
    const wrapped = (comm === "node" || comm === "bun" || comm === "env") && baseName(parts[3] ?? "") === "opencode"
    if (comm === "opencode" || baseName(parts[2] ?? "") === "opencode" || wrapped) pids.push(pid)
  }
  return pids
}

function guardedPeer(pid: number): boolean {
  const dir = pluginsDir(false)
  if (!dir) return false
  const marker = parseMarker(join(dir, `${pid}.json`))
  if (!marker || marker.pid !== pid || marker.pairing_guard !== true) return false
  const start = processStart(pid)
  return Boolean(start && marker.start === start)
}

export function pairingSandboxError(root: string, boardDir: string, opts: { version?: string; plugin?: Buffer; spawnedPid?: number; listOpencodePids?: () => number[] | null }): string | undefined {
  let pluginSha: string | undefined
  if (opts.plugin) {
    const installed = join(root, PLUGIN_PATH)
    const dev = !existsSync(installed) && devPluginEntry(root)
    if (opts.version !== undefined && pluginDrift(root, { version: opts.version, plugin: opts.plugin })) return OUTDATED
    try {
      pluginSha = sha(readFileSync(dev ? join(root, DEV_ENTRY) : installed))
      if (!dev && pluginSha !== sha(opts.plugin)) return OUTDATED
    } catch { return OUTDATED }
  }
  pruneDeadMarkers()
  const pids = (opts.listOpencodePids ?? listSameUserOpencodePids)()
  if (pids === null) return OTHER
  for (const pid of pids) {
    if (pid === process.pid) continue
    if (!guardedPeer(pid)) return OTHER
  }
  const holder = readLock(join(boardDir, "log"))
  if (!holder) return
  const marker = readMarker(boardDir)
  if (!marker || marker.pid !== holder.pid || marker.start !== holder.start || (pluginSha !== undefined && marker.plugin_sha !== pluginSha)) return OLDER
}
