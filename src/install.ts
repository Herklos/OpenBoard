// `openboard init`: copies the plugin bundle and the templates into a project. Nothing here imports opencode.
import { createHash, randomBytes } from "node:crypto"
import { closeSync, constants, existsSync, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync, writeSync } from "node:fs"
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path"
import { parse } from "yaml"
import { planDomain } from "./domain.ts"
import { boardRoot, isLinkedWorktree } from "./root.ts"

export const LOG_FORMAT = 1
export const PLUGIN_PATH = ".opencode/plugins/openboard.js"
export const DEV_ENTRY = ".opencode/plugins/board.ts"

export function devPluginEntry(root: string): boolean {
  const file = join(root, DEV_ENTRY)
  let text: string
  try { text = readFileSync(file, "utf8") } catch { return false }
  const local = resolve(root, "src/plugin.ts")
  for (const match of text.matchAll(/from\s+["'](\.[^"']+)["']/g))
    if (resolve(dirname(file), match[1]) === local) return true
  return false
}

export function devPluginWarning(version: string): string {
  return `plugin loads from this checkout's src/plugin.ts (dev entry), not the installed openboard ${version}`
}
const INSTALL = ".board/install.json"
export type CommitFlags = { journal?: boolean; attachments?: boolean }

export const ignoreLines = (flags: CommitFlags = {}) => [
  ".board/state/", ".board/records/", ".board/BOARD.md",
  ...(flags.journal ? [".board/log/*.tmp"] : [".board/log/"]),
  ".board/runner.stop",
  ...(flags.journal ? [".board/log/.lock"] : []),
  ".board/inbox/", ".board/chat/",
  ...(flags.attachments ? [".board/attachments/.tmp/"] : [".board/attachments/"]),
  ".board/cache/",
  ".board/.domain-*/", ".board/**/*.bak-*", ".gitignore.bak-*",
]

/** `journal.commit` and `attachments.commit` in .board/config.yaml. Both default to local. */
export function commitFlags(root: string): { journal: boolean; attachments: boolean } {
  try {
    const raw = parse(readFileSync(join(root, ".board", "config.yaml"), "utf8"))
    return { journal: raw?.journal?.commit === true, attachments: raw?.attachments?.commit === true }
  } catch { return { journal: false, attachments: false } }
}

/** `journal.commit: true` in .board/config.yaml keeps the journal in git. The default keeps it local. */
export function journalCommit(root: string): boolean {
  return commitFlags(root).journal
}

export const RUNTIME_DIRS = [".board/inbox", ".board/state"]

export function missingIgnoreLines(text: string, flags: CommitFlags = {}): string[] {
  const have = text.split("\n").map((line) => line.trim())
  return ignoreLines(flags).filter((line) => !have.includes(line) && !have.includes(line.replace(/\/$/, "")) && !have.includes(line.replace(/\/?$/, "/")))
}

const covers = (have: string, line: string) => have === line || have === line.replace(/\/$/, "") || have === line.replace(/\/?$/, "/")

/** Ignore text after this install. With `journal.commit`, the directory rule is dropped so `events.ndjson` can be added. */
export function gitignoreText(text: string, flags: CommitFlags = {}): string {
  const drop = new Set<string>()
  if (flags.journal) for (const line of [".board/log/", ".board/log", "/.board/log/", "/.board/log"]) drop.add(line)
  if (flags.attachments) for (const line of [".board/attachments/", ".board/attachments", "/.board/attachments/"]) drop.add(line)
  const lines = text.length ? text.split("\n") : []
  if (lines.at(-1) === "") lines.pop()
  const kept = lines.filter((line) => !drop.has(line.trim()))
  for (const line of ignoreLines(flags))
    if (!kept.some((have) => covers(have.trim(), line))) kept.push(line)
  if (!flags.journal) {
    const bare = (line: string) => line.trim().replace(/^\//, "")
    const ignoresDir = (line: string) => !line.trim().startsWith("!") && covers(bare(line), ".board/log/")
    const unignores = (line: string) => {
      const trimmed = line.trim()
      if (!trimmed.startsWith("!")) return false
      const body = trimmed.slice(1).replace(/^\//, "")
      return body === ".board/log" || body === ".board/log/" || body.startsWith(".board/log/")
    }
    let lastIgnore = -1
    let lastUnignore = -1
    kept.forEach((line, i) => {
      if (ignoresDir(line)) lastIgnore = i
      if (unignores(line)) lastUnignore = i
    })
    if (lastUnignore > lastIgnore) kept.push(".board/log/")
  }
  return kept.length ? kept.join("\n") + "\n" : ""
}

export class InitError extends Error {
  readonly code: string
  readonly next?: string
  constructor(code: string, message: string, next?: string) {
    super(message)
    this.code = code
    this.next = next
  }
}

/** Refuse before writing when `dir` is a linked worktree of another checkout. */
export function assertNotLinkedWorktree(dir: string): void {
  const requested = resolve(dir)
  if (!isLinkedWorktree(requested)) return
  const rooted = boardRoot(requested)
  const realRequested = realpathSync(requested)
  const realRoot = existsSync(rooted) ? realpathSync(rooted) : rooted
  if (realRequested === realRoot) return
  throw new InitError("linked_worktree", `${realRequested} is a linked git worktree of ${realRoot}. init did not write anything.`, `Run openboard init in ${realRoot}, or in a separate clone.`)
}

export function planBackup(root: string, path: string, version: string | undefined, data: string | Buffer): Plan[number] {
  const bak = `${path}.bak-${version && /^[\w.+-]+$/.test(version) ? version : "unknown"}`
  if (lstatSync(join(root, bak), { throwIfNoEntry: false })) throw new InitError("backup_exists", `${bak} already exists. Move it away so ${path} can be backed up before it changes.`)
  return { path: bak, data }
}

export type Write = (path: string, data: string | Buffer) => void
export type InitOptions = { templates: string; plugin: string; version: string; force?: boolean; write?: Write; migrateDomains?: boolean; preservedConfig?: string }
export type DomainReport = {
  created: string[]
  updated: string[]
  unchanged: string[]
  skipped: { path: string; reason: string }[]
  sharedUnchanged: { path: string; domain: string }[]
}
export type InitReport = DomainReport & { gitignore: "created" | "appended" | "unchanged"; domains: { engineering: DomainReport; general?: DomainReport } }
export type Plan = { path: string; data?: string | Buffer; directory?: true }[]
type Installed = { version: string; logFormat: number; files: Record<string, string> }

export const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex")

/** Temp file in the same directory, fsync, rename, fsync of the directory: the target is whole or absent. */
export function writeAtomic(path: string, data: string | Buffer) {
  const dir = dirname(path), dirStat = lstatSync(dir)
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) throw new Error(`refusing unsafe parent dir: ${dir}`)
  const realDir = realpathSync(dir), anchored = join(realDir, basename(path))
  const existing = lstatSync(anchored, { throwIfNoEntry: false })
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) throw new Error(`refusing to replace non-regular file: ${anchored}`)
  const tmp = `${anchored}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`
  const fd = openSync(tmp, "wx", existing ? (existing.mode & 0o7777) : 0o666)
  try {
    if (existing) fchmodSync(fd, existing.mode & 0o7777)
    if (typeof data === "string") writeSync(fd, data); else writeSync(fd, data)
    fsyncSync(fd)
  } catch (e) { closeSync(fd); rmSync(tmp, { force: true }); throw e }
  closeSync(fd)
  const curDir = lstatSync(dir), check = lstatSync(anchored, { throwIfNoEntry: false })
  if (curDir.isSymbolicLink() || realpathSync(dir) !== realDir || (check && (check.isSymbolicLink() || !check.isFile()))) {
    rmSync(tmp, { force: true })
    throw new Error(`target changed during write: ${path}`)
  }
  try { renameSync(tmp, anchored) } catch (e) { rmSync(tmp, { force: true }); throw e }
  const d = openSync(realDir, "r")
  try { fsyncSync(d) } finally { closeSync(d) }
}

function templateFiles(templates: string): Record<string, Buffer> {
  const out: Record<string, Buffer> = {}
  for (const [dir, dest] of [["opencode", ".opencode"], ["board", ".board"]] as const) {
    const base = join(templates, dir)
    for (const e of readdirSync(base, { recursive: true, withFileTypes: true }))
      if (e.isFile()) out[`${dest}/${join(e.parentPath, e.name).slice(base.length + 1)}`] = readFileSync(join(e.parentPath, e.name))
  }
  return out
}

export function readInstall(dir: string): Installed | undefined {
  const p = join(dir, INSTALL)
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as Installed) : undefined
}

export type TuiPluginDetail = "installed" | "not installed" | "bundle version/hash differs from the package"

/** Read-only. Names an installed desktop bundle by its SHA-256 prefix. Never claims the app ran. */
export function desktopPluginStatus(installedBundle: string): string {
  if (!existsSync(installedBundle)) return "not installed"
  return `installed, bundle ${sha(readFileSync(installedBundle)).slice(0, 12)}`
}

/** Read-only. Compares the client copy with the package bundle by SHA-256. */
export function tuiPluginStatus(packageBundle: string, installedBundle: string): TuiPluginDetail {
  if (!existsSync(installedBundle)) return "not installed"
  if (!existsSync(packageBundle) || sha(readFileSync(packageBundle)) !== sha(readFileSync(installedBundle)))
    return "bundle version/hash differs from the package"
  return "installed"
}

/** Fish command for the client install. Project init does not run it. */
export function fishClientInit(env: NodeJS.ProcessEnv): string {
  const xdg = env.XDG_CONFIG_HOME
  const dir = xdg && isAbsolute(xdg) ? '"$XDG_CONFIG_HOME/opencode"' : '"$HOME/.config/opencode"'
  return `openboard init --clients --client-config ${dir}`
}

export function installClient(target: string, bundle: string): string {
  if (!existsSync(target) || !statSync(target).isDirectory()) throw new InitError("no_such_dir", `${target} is not an existing directory.`)
  const path = join(realpathSync(target), "openboard", "tui.js")
  const data = readFileSync(bundle)
  if (!existsSync(path) || !readFileSync(path).equals(data)) {
    mkdirSync(dirname(path), { recursive: true })
    writeAtomic(path, data)
  }
  return path
}

export function planInit(target: string, o: InitOptions): { plan: Plan; report: InitReport } {
  const dir = realpathSync(boardRoot(resolve(target)))
  if (dir.split(sep).includes("node_modules")) throw new InitError("inside_node_modules", "Refusing to install inside node_modules.")
  const prev = readInstall(dir)
  if (prev && prev.logFormat !== LOG_FORMAT && existsSync(join(dir, ".board/log/events.ndjson")))
    throw new InitError("log_format", `The journal here is format ${prev.logFormat}, this OpenBoard writes format ${LOG_FORMAT}. Migrate or use a matching OpenBoard.`)

  const wanted = templateFiles(o.templates)
  const configPath = ".board/config.yaml"
  const matchesConfigTemplate = o.preservedConfig !== undefined && wanted[configPath]?.toString("utf8") === o.preservedConfig
  if (o.preservedConfig !== undefined) delete wanted[configPath]
  const devEntry = existsSync(join(dir, DEV_ENTRY))
  if (!devEntry) wanted[PLUGIN_PATH] = readFileSync(o.plugin)
  const { plan, files, report } = planFiles(dir, wanted, prev?.files, o.force)
  if (matchesConfigTemplate) files[configPath] = sha(o.preservedConfig!)
  if (devEntry) report.skipped.unshift({ path: PLUGIN_PATH, reason: `${DEV_ENTRY} is this checkout's own plugin entry` })
  const domain = planDomain(dir, "engineering", o, plan, files)
  const general = o.migrateDomains ? undefined : planDomain(dir, "general", o, [...plan, ...domain.plan], files)
  const r: InitReport = { ...report, gitignore: "unchanged", domains: { engineering: domain.report, ...(general ? { general: general.report } : {}) } }
  r.skipped.push(...domain.report.skipped, ...(general?.report.skipped ?? []))
  const record = JSON.stringify({ version: o.version, logFormat: LOG_FORMAT, files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))) }, null, 2) + "\n"
  if (!prev || record !== readFileSync(join(dir, INSTALL), "utf8")) plan.push({ path: INSTALL, data: record })

  const ig = join(dir, ".gitignore")
  const ignoreStat = lstatSync(ig, { throwIfNoEntry: false })
  if (!ignoreStat || ignoreStat.isFile()) {
    const old = ignoreStat ? readFileSync(ig, "utf8") : ""
    const next = gitignoreText(old, commitFlags(dir))
    if (next !== old) {
      plan.push({ path: ".gitignore", data: next })
      r.gitignore = ignoreStat ? "appended" : "created"
    }
  }

  for (const path of RUNTIME_DIRS)
    if (!lstatSync(join(dir, path), { throwIfNoEntry: false })) plan.push({ path, directory: true })
  return { plan: [...plan, ...domain.plan, ...(general?.plan ?? [])], report: r }
}

export function init(target: string, o: InitOptions): InitReport {
  assertNotLinkedWorktree(target)
  const rooted = boardRoot(resolve(target))
  if (existsSync(rooted) && !statSync(rooted).isDirectory()) throw new InitError("not_a_directory", `${rooted} exists and is not a directory.`)
  if (!existsSync(rooted)) mkdirSync(rooted, { recursive: true })
  return withConfigLock(rooted, () => { const { plan, report } = planInit(rooted, o); applyPlan(realpathSync(rooted), plan, o.write); return report })
}

export function planFiles(dir: string, wanted: Record<string, Buffer>, previous: Record<string, string> = {}, force = false,
  shared: Record<string, { name: string; hash: string }> = {}, preserveModified = false, upgradePath?: string, replaceForeign = false) {
  const files = { ...previous }
  const r: DomainReport = { created: [], updated: [], unchanged: [], skipped: [], sharedUnchanged: [] }
  const plan: Plan = []
  for (const [path, data] of Object.entries(wanted).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const full = join(dir, path)
    const want = sha(data)
    const other = shared[path]
    // A path another domain owns: differing recorded hash, then identical bytes, then a local edit.
    if (other && other.hash !== want) { r.skipped.push({ path, reason: `used by domain ${other.name}, contents differ` }); continue }
    if (!existsSync(full)) { plan.push({ path, data }); r.created.push(path); continue }
    const have = sha(readFileSync(full))
    if (other && have === want) {
      files[path] = want
      r.unchanged.push(path)
      r.sharedUnchanged.push({ path, domain: other.name })
      continue
    }
    if (other) { r.skipped.push({ path, reason: "modified since install" }); continue }
    if (preserveModified && files[path] !== undefined && files[path] !== have) {
      r.skipped.push({ path, reason: "modified since install" })
      continue
    }
    if (have === want) { files[path] = want; r.unchanged.push(path); continue }
    if (files[path] === undefined) {
      if (!replaceForeign) r.skipped.push({ path, reason: "exists and was not installed by OpenBoard; use --force to replace" })
      else { plan.push({ path, data }); r.updated.push(path) }
    }
    else if (files[path] !== have) r.skipped.push({ path, reason: "modified since install" })
    else if (!force && path !== upgradePath) r.skipped.push({ path, reason: "a newer version is available, use --force to replace" })
    else { plan.push({ path, data }); r.updated.push(path) }
  }
  for (const p of [...r.created, ...r.updated]) files[p] = sha(wanted[p]!)
  return { plan, files, report: r }
}

export function applyPlan(dir: string, plan: Plan, write: Write = writeAtomic) {
  const done: { full: string; was: Buffer | undefined }[] = []
  const madeDirs: string[] = []
  try {
    for (const { path, data, directory } of plan) {
      const full = join(dir, path)
      const parent = directory ? full : dirname(full)
      for (let d = parent; !existsSync(d); d = dirname(d)) madeDirs.push(d)
      mkdirSync(parent, { recursive: true })
      if (directory) continue
      const was = existsSync(full) ? readFileSync(full) : undefined
      done.push({ full, was })
      if (data === undefined) rmSync(full)
      else write(full, data)
    }
  } catch (e) {
    for (const { full, was } of done.reverse()) was ? writeFileSync(full, was) : rmSync(full, { force: true })
    for (const d of [...new Set(madeDirs)].sort((a, b) => b.length - a.length)) { try { rmdirSync(d) } catch {} }
    throw e
  }
}

export type InstallCheck = { path: string; state: "ok" | "missing" | "modified" }

/** Compares every installed file with the hash recorded at install. undefined: not an OpenBoard project. */
export function checkInstall(dir: string): InstallCheck[] | undefined {
  const inst = readInstall(dir)
  if (!inst) return undefined
  return Object.entries(inst.files).map(([path, h]) => {
    const full = join(dir, path)
    return { path, state: !existsSync(full) ? "missing" : sha(readFileSync(full)) === h ? "ok" : "modified" }
  })
}

export type PluginDrift = { installed: string; current: string; reason: string }

/** Compares install.json's recorded version and plugin hash with the running CLI package. undefined when in sync. */
export function pluginDrift(root: string, current: { version: string; plugin: Buffer }): PluginDrift | undefined {
  const inst = readInstall(root)
  if (!inst) return undefined
  const recorded = inst.files[PLUGIN_PATH]
  const versionDiff = inst.version !== current.version
  const hashDiff = recorded !== undefined && recorded !== sha(current.plugin)
  if (!versionDiff && !hashDiff) return undefined
  const reason = versionDiff && hashDiff ? "version and plugin hash differ"
    : versionDiff ? "version differs"
    : "plugin hash differs"
  return { installed: inst.version, current: current.version, reason }
}

const CONFIG_LOCK_STALE_MS = 1_500
const CONFIG_SLEEP = new Int32Array(new SharedArrayBuffer(4))
const heldConfigLocks = new Set<string>()
function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException)?.code !== "ESRCH" }
}
function readSafeLock(path: string): { text: string; ino: number; mtimeMs: number } | undefined {
  let rfd: number
  try { rfd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) } catch { return }
  try {
    const st = fstatSync(rfd)
    if (!st.isFile()) throw new Error(`refusing non-regular lock: ${path}`)
    return { text: readFileSync(rfd, "utf8").trim(), ino: st.ino, mtimeMs: st.mtimeMs }
  } finally { closeSync(rfd) }
}
const lockStale = (c: { text: string; mtimeMs: number }) => c.text ? !pidAlive(Number(c.text.split(":")[0])) : Date.now() - c.mtimeMs > CONFIG_LOCK_STALE_MS
const unlinkInode = (path: string, ino: number) => { try { const st = lstatSync(path); if (st.isFile() && st.ino === ino) rmSync(path, { force: true }) } catch { /* gone */ } }
export function withConfigLock<T>(root: string, fn: () => T): T {
  const boardDir = join(root, ".board")
  if (!existsSync(boardDir)) mkdirSync(boardDir, { recursive: true })
  if (lstatSync(boardDir).isSymbolicLink()) throw new Error("refusing to lock symlinked .board")
  const realBoard = realpathSync(boardDir), lockPath = join(realBoard, ".config.lock"), reapPath = join(realBoard, ".config.lock.reap")
  if (heldConfigLocks.has(lockPath)) return fn()
  const owner = `${process.pid}:${randomBytes(8).toString("hex")}`, deadline = Date.now() + 5_000
  let fd: number | undefined, myIno = 0
  while (fd === undefined) {
    try {
      fd = openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
      writeSync(fd, owner); myIno = fstatSync(fd).ino
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err
      const cur = readSafeLock(lockPath)
      if (cur && lockStale(cur)) {
        let rfd: number | undefined, reapIno = 0
        try {
          rfd = openSync(reapPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
          writeSync(rfd, owner); reapIno = fstatSync(rfd).ino
          const again = readSafeLock(lockPath)
          if (again && again.ino === cur.ino) unlinkInode(lockPath, cur.ino)
        } catch (rerr) {
          if ((rerr as NodeJS.ErrnoException)?.code === "EEXIST") {
            const curReap = readSafeLock(reapPath)
            if (curReap && lockStale(curReap)) unlinkInode(reapPath, curReap.ino)
          }
        } finally { if (rfd !== undefined) { try { closeSync(rfd) } catch {}; unlinkInode(reapPath, reapIno) } }
      }
      if (Date.now() >= deadline) throw new Error("config lock timed out")
      Atomics.wait(CONFIG_SLEEP, 0, 0, 15)
    }
  }
  heldConfigLocks.add(lockPath)
  try { return fn() }
  finally { heldConfigLocks.delete(lockPath); try { closeSync(fd) } catch {}; unlinkInode(lockPath, myIno) }
}
