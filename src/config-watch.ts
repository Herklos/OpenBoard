import { createHash } from "node:crypto"
import { lstatSync, readdirSync, readFileSync, realpathSync, watch, type FSWatcher } from "node:fs"
import { basename, dirname, isAbsolute, join, relative } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { loadConfig, type Config } from "./config.ts"
import { logText } from "./tail.ts"

type WatchOptions = {
  debounceMs?: number
  agentsDir?: string
  ignoreRemoteError?: boolean
  beforeLoad?: () => void
  onConfig: (config: Config, changed: string[], recovered: boolean) => void
  onError?: (error: string) => void
  onFailed?: () => void
  onAgents?: (files: string[], modelChanges: string[]) => void
  initialFailure?: string
}

function linkedConfigDir(boardDir: string): string | undefined {
  try {
    const path = join(boardDir, "config.yaml")
    if (!lstatSync(path).isSymbolicLink()) return
    const dir = dirname(realpathSync(path))
    const rel = relative(boardDir, dir)
    if (rel !== "" && (rel.startsWith("..") || isAbsolute(rel))) return dir
  } catch { return }
}

function filesIn(dir: string, suffix: string): string[] {
  try { return readdirSync(dir).filter((name) => name.endsWith(suffix)) }
  catch { return [] }
}

function modelLine(path: string): string {
  try {
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(path, "utf8"))
    const found = front && /^model:[ \t]*(.*)$/m.exec(front[1])
    return found ? found[1].trim() : ""
  } catch { return "" }
}

function domainDelta(before: Config["domains"], after: Config["domains"]): string {
  const prev = new Set(Object.keys(before))
  const next = new Set(Object.keys(after))
  const added = [...next].filter((name) => !prev.has(name)).sort()
  const removed = [...prev].filter((name) => !next.has(name)).sort()
  if (!added.length && !removed.length) return "domains"
  return `domains ${[...added.map((name) => `+${name}`), ...removed.map((name) => `-${name}`)].join(" ")}`
}

function fileStamp(path: string): { stamp?: string; body?: string | null } {
  try {
    const buf = readFileSync(path)
    return { stamp: `f:${createHash("sha256").update(buf).digest("hex")}`, body: buf.toString("utf8") }
  } catch (error) {
    try {
      const st = lstatSync(path, { bigint: true })
      return { stamp: `u:${st.ino}:${st.ctimeNs}:${st.mtimeNs}`, body: null }
    } catch (inner) {
      const code = (inner as NodeJS.ErrnoException).code
      if (code === "ENOENT") return {}
      return { stamp: `err:${code ?? (error as NodeJS.ErrnoException).code ?? ""}`, body: null }
    }
  }
}

function hashes(paths: string[]): Map<string, string> {
  const result = new Map<string, string>()
  for (const path of paths) {
    const { stamp } = fileStamp(path)
    if (stamp !== undefined) result.set(path, stamp)
  }
  return result
}

function watchDirs(dirs: string[], debounceMs: number, onBatch: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let closed = false
  const watchers = new Map<string, FSWatcher>()
  const schedule = () => {
    if (closed) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      for (const dir of dirs) attach(dir)
      onBatch()
    }, debounceMs)
    timer.unref()
  }
  const attach = (dir: string) => {
    if (watchers.has(dir)) return
    try {
      const watcher = watch(dir, { persistent: false }, schedule)
      watchers.set(dir, watcher)
      watcher.on("close", () => { if (watchers.get(dir) === watcher) watchers.delete(dir) })
      watcher.on("error", () => watcher.close())
    } catch {}
  }
  for (const dir of dirs) attach(dir)
  return {
    schedule,
    close() {
      closed = true
      clearTimeout(timer)
      for (const watcher of watchers.values()) watcher.close()
    },
  }
}

export function watchConfig(boardDir: string, initial: Config, options: WatchOptions) {
  const workflows = join(boardDir, "workflows")
  const domains = join(boardDir, "domains")
  const yamlPaths = (dir: string) => filesIn(dir, ".yaml").map((name) => join(dir, name))
  let config = initial
  let previous: Map<string, string> | undefined
  let failure = options.initialFailure ?? (initial.runner.error ? logText(initial.runner.error) : undefined)
  const debounceMs = options.debounceMs ?? 300

  const reload = () => {
    const cfgPath = join(boardDir, "config.yaml")
    const cfg = fileStamp(cfgPath)
    const next = hashes([...yamlPaths(workflows), ...yamlPaths(domains)])
    if (cfg.stamp !== undefined) next.set(cfgPath, cfg.stamp)
    if (failure === undefined && isDeepStrictEqual(next, previous)) return
    previous = next
    let loaded: Config
    try {
      options.beforeLoad?.()
      loaded = loadConfig(boardDir, { ...(options.ignoreRemoteError ? { onRemoteError: () => {} } : {}), configText: cfg.body })
      if (loaded.runner.error) throw new Error(loaded.runner.error)
    } catch (error) {
      previous = undefined
      const message = logText(error instanceof Error ? error.message : String(error))
      options.onFailed?.()
      if (message !== failure) {
        failure = message
        options.onError?.(message)
      }
      return
    }
    const recovered = failure !== undefined
    failure = undefined
    const changed = (Object.keys(loaded) as (keyof Config)[])
      .filter((key) => !isDeepStrictEqual(config[key], loaded[key]))
      .map((key) => key === "leaseMinutes" ? "lease_minutes" : key === "lockRetrySeconds" ? "server" : key === "domains" ? domainDelta(config.domains, loaded.domains) : key)
    if (!changed.length && !recovered) return
    config = loaded
    options.onConfig(loaded, changed, recovered)
  }
  const linked = linkedConfigDir(boardDir)
  const settings = watchDirs([boardDir, workflows, domains, ...(linked ? [linked] : [])], debounceMs, reload)
  settings.schedule()
  const { agentsDir } = options
  let agentsWatch: ReturnType<typeof watchDirs> | undefined
  if (agentsDir) {
    const agentPaths = () => filesIn(agentsDir, ".md").map((name) => join(agentsDir, name))
    const agentHashes = () => hashes(agentPaths())
    let agents = agentHashes()
    let modelLines = new Map(agentPaths().map((path) => [path, modelLine(path)]))
    agentsWatch = watchDirs([dirname(agentsDir), agentsDir], debounceMs, () => {
      const next = agentHashes()
      const changed = [...new Set([...agents.keys(), ...next.keys()])]
        .filter((path) => agents.get(path) !== next.get(path))
      const nextModels = new Map(agentPaths().map((path) => [path, modelLine(path)]))
      const modelChanges = [...new Set([...modelLines.keys(), ...nextModels.keys()])]
        .filter((path) => (modelLines.get(path) ?? "") !== (nextModels.get(path) ?? ""))
        .map((path) => basename(path).replace(/\.md$/, ""))
        .sort()
      agents = next
      modelLines = nextModels
      if (changed.length) options.onAgents?.(changed.map((path) => basename(path)).sort(), modelChanges)
    })
  }
  return {
    reload,
    close() {
      settings.close()
      agentsWatch?.close()
    },
  }
}
