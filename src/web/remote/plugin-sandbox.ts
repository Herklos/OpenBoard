import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { PLUGIN_PATH, pluginDrift, sha } from "../../install.ts"
import { processStart, readLock } from "../../lock.ts"

const OUTDATED = "Sandbox plugin is outdated; run 'openboard init' and restart opencode before enabling pairing."
const OLDER = "Running opencode uses an older sandbox plugin; restart opencode before enabling pairing."

export type PluginSandboxMarker = { version: 1; pid: number; start: string; pairing_guard: true; plugin_sha: string }

export function writePluginSandbox(root: string): void {
  const logDir = join(root, ".board", "log")
  mkdirSync(logDir, { recursive: true, mode: 0o700 })
  let pluginSha = ""
  try { pluginSha = sha(readFileSync(join(root, PLUGIN_PATH))) } catch { /* the installed plugin is recorded empty until it exists */ }
  const marker: PluginSandboxMarker = { version: 1, pid: process.pid, start: processStart(process.pid) ?? "unknown", pairing_guard: true, plugin_sha: pluginSha }
  const tmp = join(logDir, `.plugin-sandbox.${process.pid}.tmp`)
  writeFileSync(tmp, JSON.stringify(marker) + "\n", { mode: 0o600 })
  renameSync(tmp, join(logDir, "plugin-sandbox.json"))
}

function readMarker(boardDir: string): PluginSandboxMarker | undefined {
  const file = join(boardDir, "log", "plugin-sandbox.json")
  try {
    const st = lstatSync(file)
    if (st.isSymbolicLink() || !st.isFile()) return
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<PluginSandboxMarker>
    if (parsed.version !== 1 || parsed.pairing_guard !== true || typeof parsed.pid !== "number" || typeof parsed.start !== "string" || typeof parsed.plugin_sha !== "string") return
    return parsed as PluginSandboxMarker
  } catch { return }
}

export function pairingSandboxError(root: string, boardDir: string, opts: { version?: string; plugin?: Buffer; spawnedPid?: number }): string | undefined {
  let pluginSha: string | undefined
  if (opts.plugin) {
    pluginSha = sha(opts.plugin)
    if (opts.version !== undefined && pluginDrift(root, { version: opts.version, plugin: opts.plugin })) return OUTDATED
    try {
      if (sha(readFileSync(join(root, PLUGIN_PATH))) !== pluginSha) return OUTDATED
    } catch { return OUTDATED }
  }
  const holder = readLock(join(boardDir, "log"))
  if (!holder) return
  if (opts.plugin && opts.spawnedPid === holder.pid) return
  const marker = readMarker(boardDir)
  if (!marker || marker.pid !== holder.pid || marker.start !== holder.start || (pluginSha !== undefined && marker.plugin_sha !== pluginSha)) return OLDER
}
