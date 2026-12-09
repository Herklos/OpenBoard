// The `openboard` command: init, and read-only views of the board (list, show, verify, doctor). It never writes the journal.
import { execFileSync } from "node:child_process"
import { accessSync, constants, existsSync, readFileSync, realpathSync, watch } from "node:fs"
import { basename, delimiter, dirname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { loadConfig } from "./config.ts"
import { runnerAvailability } from "./runner.ts"
import { projectionFacts, statusData, statusText } from "./status.ts"
import { formatEvent } from "./tail.ts"
import { checkDomainFiles, domainCommand } from "./domain.ts"
import { EventLog } from "./events.ts"
import { readLock } from "./lock.ts"
import { InitError, checkInstall, init, installClient, PLUGIN_PATH } from "./install.ts"
import { sandboxUsable, opencodeDirs } from "./sandbox.ts"
import { compareProjections, writeProjections } from "./projections.ts"
import { Board, stepLabel, type BoardRecord, type HistoryEntry } from "./store.ts"
import { familyOfAgent } from "./plugin.ts"
import { parse } from "yaml"

declare const OPENBOARD_VERSION: string
const version = typeof OPENBOARD_VERSION === "string" ? OPENBOARD_VERSION : "dev"
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url))

const HELP = `openboard ${version}

  openboard init [dir] [--force]            install the plugin, agents, skills and .board/ templates (default: .)
  openboard init --clients --client-config <dir>  install the TUI plugin in an existing client config directory
  openboard domain                          manage domain templates
  openboard domain list                     list domains and installation status
  openboard domain show <name>              show a domain and its files
  openboard domain install <name> [--force]  install a domain
  openboard domain remove <name>            remove an installed domain
  openboard list [--needs-you] [--status s] records, one per line
  openboard show <id>                       one record in full
  openboard status                          runner and server status, read-only
  openboard tail [-n N] [--once]            follow the journal; --once prints and exits
  openboard rebuild                         regenerate projections and the snapshot
  openboard export <dir>                    export readable projections
  openboard verify                          check the journal's hash chain and projections
  openboard doctor                          check the install, the sandbox and the journal

list, show, rebuild, export, verify and doctor never write .board/log/.
`

const phaseOf = (r: BoardRecord) => (r.run.leaseExpired ? `${r.run.phase} (lease expired)` : r.run.phase)
const projectError = "No OpenBoard project here: .board/config.yaml is missing. Run `openboard init` first."

export async function run(argv: string[], cwd: string, out: (s: string) => void = (s) => process.stdout.write(s + "\n"), err: (s: string) => void = (s) => process.stderr.write(s + "\n")): Promise<number> {
  const [cmd, ...rest] = argv
  const flag = (n: string) => rest.includes(n)
  const value = (n: string) => (rest.includes(n) ? rest[rest.indexOf(n) + 1] : undefined)
  const root = cwd
  const boardDir = join(root, ".board")
  const configPath = join(boardDir, "config.yaml")
  const logDir = join(boardDir, "log")
  const logPath = join(logDir, "events.ndjson")
  try {
    switch (cmd) {
      case undefined: case "help": case "--help": case "-h":
        out(HELP)
        return 0
      case "domain":
        return domainCommand(rest, root, here("../templates"), out)
      case "init": {
        if (flag("--clients")) {
          const dir = value("--client-config")
          if (!dir || dir.startsWith("--")) throw new InitError("usage", "--clients requires --client-config <dir>.")
          const target = resolve(root, dir)
          const path = installClient(target, here("../dist/tui.js"))
          const configDir = dirname(dirname(path))
          const line = `"plugins": [${JSON.stringify(dirname(path))}]`
          out(path)
          out(`Client config dir is the folder that contains cli.json. Default: ${opencodeDirs(process.env)[0]} (override with an absolute XDG_CONFIG_HOME/opencode). This run used ${configDir}.`)
          out(`Add to ${join(configDir, "cli.json")}: ${line}`)
          out("OpenBoard does not edit that file. After you add the line, start opencode and run /board in the TUI; board_list answering means the client loaded the plugin.")
          return 0
        }
        const target = resolve(root, rest.find((a) => !a.startsWith("--")) ?? ".")
        const existed = existsSync(target)
        const r = init(target, { templates: here("../templates"), plugin: here("../dist/plugin.js"), version, force: flag("--force") })
        if (!existed) out(`created ${target}`)
        const written = r.created.length + r.domains.code.created.length
        out(`openboard ${version}: ${written} created (${r.created.length} files, ${r.domains.code.created.length} domain files), ${r.updated.length} updated, ${r.unchanged.length} unchanged, ${r.skipped.length} left alone (.gitignore ${r.gitignore}).`)
        for (const s of r.skipped) out(`  left alone  ${s.path}: ${s.reason}`)
        out(`
Next:
  - Set the model of each agent in .opencode/agents/*.md; builder and reviewer must be different model families.
  - Start opencode in this directory.${r.skipped.some((s) => s.path === PLUGIN_PATH) ? "" : ` The plugin is ${PLUGIN_PATH}.`} .opencode/ and .board/ are read-only for agent shells.
  - Tier 3 needs bubblewrap (bwrap) on Linux or sandbox-exec on macOS. Without a usable sandbox, claims and agent shell commands are refused. Check with \`openboard doctor\`.`)
        return 0
      }
      case "status": {
        if (!existsSync(configPath)) throw new InitError("no_project", projectError)
        const board = Board.openReadOnly(logPath, loadConfig(boardDir))
        try {
          const holder = readLock(logDir)
          const cfg = board.config.runner
          const sandbox = process.env.OPENBOARD_UNSAFE_NO_SANDBOX === "1" ? "off" : sandboxUsable() ? "on" : "unavailable"
          const gate = runnerAvailability(cfg, process.env, sandbox, existsSync(join(boardDir, "runner.stop")))
          const facts = projectionFacts(board)
          facts.now = new Date()
          facts.stopFile = existsSync(join(boardDir, "runner.stop"))
          facts.runner = gate.refused ? { state: "refused", why: gate.why } : { state: gate.runner, why: gate.why }
          facts.server = holder
            ? { mode: "reader", holder: { pid: holder.pid, since: holder.start } }
            : { mode: "none" }
          out(statusText(statusData(board, facts)))
          return 0
        } finally { board.close() }
      }
      case "tail": {
        if (!existsSync(configPath)) throw new InitError("no_project", projectError)
        const known = new Set(["-n", "--once"])
        for (const a of rest) if (a.startsWith("-") && !known.has(a)) throw new InitError("usage", `Unknown flag ${a}.\n\n${HELP}`)
        const nRaw = value("-n")
        if (rest.includes("-n") && (!nRaw || !/^\d+$/.test(nRaw))) throw new InitError("usage", `Usage: openboard tail [-n N] [--once]\n\n${HELP}`)
        const limit = nRaw === undefined ? undefined : Number(nRaw)
        const once = flag("--once")
        const paint = (line: string) => process.stdout.isTTY ? `\x1b[2m${line.slice(0, 8)}\x1b[0m${line.slice(8)}` : line
        const read = () => EventLog.openReadOnly(logPath).events
        const emit = (events: ReturnType<typeof read>) => {
          const slice = limit === undefined ? events : events.slice(-limit)
          for (const event of slice) out(paint(formatEvent(event)))
          return events.length
        }
        let seen = emit(read())
        if (once) return 0
        return await new Promise((resolve) => {
          let closed = false
          const watcher = watch(logPath, () => {
            const events = read()
            for (const event of events.slice(seen)) out(paint(formatEvent(event)))
            seen = events.length
          })
          const stop = () => { if (closed) return; closed = true; watcher.close(); resolve(0) }
          process.once("SIGINT", stop)
        })
      }
      case "list": case "show": {
        if (!existsSync(configPath)) throw new InitError("no_project", projectError)
        const board = Board.openReadOnly(logPath, loadConfig(boardDir))
        try {
          board.sweep()
          if (cmd === "list") {
            const known = new Set(["--needs-you", "--status"])
            for (const a of rest) if (a.startsWith("-") && !known.has(a)) throw new InitError("usage", `Unknown flag ${a}.\n\n${HELP}`)
            const status = value("--status")
            if (rest.includes("--status") && (!status || status.startsWith("-") || !["open", "approved", "done", "held", "failed"].includes(status)))
              throw new InitError("usage", `Unknown status ${status ?? ""}.\n\n${HELP}`)
            for (const r of board.list({ needsYou: flag("--needs-you"), status })) {
              const step = r.run.phase === "done" ? "done" : (stepLabel(r.flow[r.run.pos]) ?? "")
              out(`${r.id.padEnd(6)} ${r.kind.padEnd(10)} ${r.status.padEnd(9)} ${phaseOf(r).padEnd(18)} ${step.padEnd(22)} ${r.title}`)
            }
            if (flag("--needs-you")) for (const { role, failures, ts } of board.suspendedRoles())
              out(`runner:${role}  suspended after ${failures} failures (${ts}) — resume with board_runner_resume`)
            return 0
          }
          const id = rest[0]
          if (!id) throw new InitError("usage", "Usage: openboard show <id>")
          let r: BoardRecord
          try { r = board.get(id) } catch (e) {
            const x = e as { code?: string; message: string; next?: string }
            if (x.code === "not_found") throw new InitError("not_found", `${x.message} Use \`openboard list\`.`)
            throw e
          }
          const step = r.run.phase === "done" || r.run.pos >= r.flow.length ? "done" : `${r.run.pos + 1}/${r.flow.length}`
          out(`${r.id}  ${r.title}\nkind: ${r.kind}   status: ${r.status}   phase: ${phaseOf(r)}   workflow: ${r.workflow}   step: ${step}`)
          if (r.cites.length) out(`cites: ${r.cites.join(", ")}`)
          const dependencies = r.links.filter((link) => link.type === "depends_on").map((link) => link.target)
          if (dependencies.length) out(`depends on: ${dependencies.join(", ")}`)
          for (const { type, target } of r.links) if (type !== "depends_on") out(`${type}: ${target}`)
          if (r.tags.length) out(`tags: ${r.tags.join(", ")}`)
          if (r.run.lease) out(`lease: ${r.run.lease.role} (${r.run.lease.model}) until ${r.run.lease.expiresAt}`)
          if (r.run.reason) out(`reason: ${r.run.reason}`)
          if (r.run.pending?.summary) out(`waiting for you: ${r.run.pending.summary}`)
          if (r.run.last) out(`last submission: ${r.run.last.role} (${r.run.last.model})${r.run.last.commit ? ` commit ${r.run.last.commit}` : ""}${r.run.last.summary ? `\n  ${r.run.last.summary}` : ""}`)
          if (r.body) out(`\n${r.body}`)
          const hist = board.history(id)
          const verdicts = hist.entries.filter((e) => e.event === "accepted" || e.event === "rejected")
          const last = verdicts.at(-1)
          if (last) out(`last verify: ${last.event === "accepted" ? "accept" : "reject"} by ${last.by?.role ?? "unknown"}${last.reason ? ` — ${last.reason}` : ""}`)
          if (hist.entries.length) {
            out("history:")
            for (const e of hist.entries) out(`  ${historyText(e)}`)
          }
          return 0
        } finally {
          board.close()
        }
      }
      case "rebuild": case "export": {
        if (!existsSync(configPath)) throw new InitError("no_project", projectError)
        const rebuild = cmd === "rebuild"
        if (!rebuild && !rest[0]) throw new InitError("usage", "Usage: openboard export <dir>")
        const dir = rebuild ? boardDir : resolve(root, rest[0]!)
        const journal = realDestination(resolve(logDir))
        for (const path of [dir, join(dir, "records"), ...(rebuild ? [join(dir, "state")] : [])]) {
          const destination = realDestination(resolve(path))
          if (destination === journal || destination.startsWith(journal + sep))
            throw new InitError("usage", "Projection destinations must be outside .board/log.")
        }
        const board = Board.openReadOnly(logPath, loadConfig(boardDir), undefined, false)
        const count = writeProjections(dir, board, { prune: rebuild, snapshot: rebuild })
        out(rebuild ? `rebuilt ${count} records, BOARD.md and the snapshot (seq ${board.events.length})` : `exported ${count} records and BOARD.md`)
        return 0
      }
      case "verify": {
        if (!existsSync(configPath)) throw new InitError("no_project", projectError)
        const writer = readLock(logDir)
        if (writer) out(`writer: pid ${writer.pid} holds the journal (live)`)
        const v = EventLog.verify(logPath)
        if (!v.ok) { err(`journal BROKEN at line ${v.line}: ${v.reason}`); return 1 }
        out(`journal ok: ${v.events} events, hash chain intact`)
        if (v.tornBytes) out(`warning: the last line is torn (${v.tornBytes} bytes, a crash during a write). The server drops it at its next start; nothing was changed here.`)
        if (existsSync(configPath)) {
          const board = Board.openReadOnly(logPath, loadConfig(boardDir), undefined, false)
          const problems = compareProjections(boardDir, board)
          if (problems.length) {
            for (const { path, problem } of problems) out(`projection ${path}: ${problem} (run openboard rebuild)`)
            return 1
          }
          out("projections ok")
        }
        return 0
      }
      case "doctor":
        return await doctor(root, out)
      default:
        err(`Unknown command ${cmd}.\n\n${HELP}`)
        return 1
    }
  } catch (e) {
    const x = e as { message: string; code?: string; next?: string }
    err(`${x.message}${x.next ? ` ${x.next}` : ""}`)
    return 1
  }
}

function historyText(e: HistoryEntry): string {
  const name = e.event === "filed" ? "filed" : e.event === "claimed" ? "claim" : e.event === "submitted" ? "submit" : e.event === "accepted" || e.event === "rejected" ? "verify" : e.event === "approved" ? "decision" : e.event
  return `${e.ts} ${name}${e.by?.role ? ` ${e.by.role}` : ""}${e.reason ? ` ${e.reason}` : ""}`
}

function realDestination(path: string): string {
  if (existsSync(path)) return realpathSync(path)
  return join(realDestination(dirname(path)), basename(path))
}

function onPath(name: string, env: NodeJS.ProcessEnv): string | undefined {
  for (const d of (env.PATH ?? "").split(delimiter)) {
    try { accessSync(join(d, name), constants.X_OK); return join(d, name) } catch {}
  }
}

async function doctor(root: string, out: (s: string) => void): Promise<number> {
  let failed = 0
  const line = (level: "ok" | "warn" | "FAIL", name: string, detail: string) => {
    if (level === "FAIL") failed++
    out(`${level.padEnd(4)}  ${name}: ${detail}`)
  }
  const [maj = 0, min = 0] = process.versions.node.split(".").map(Number)
  maj > 22 || (maj === 22 && min >= 18) ? line("ok", "node", `v${process.versions.node}`) : line("FAIL", "node", `v${process.versions.node}, OpenBoard needs >= 22.18`)

  if (process.env.OPENBOARD_UNSAFE_NO_SANDBOX === "1") line("warn", "sandbox", "disabled by OPENBOARD_UNSAFE_NO_SANDBOX=1; agent shells run unconfined")
  else if (process.platform === "linux") {
    if (sandboxUsable()) line("ok", "sandbox", "bubblewrap (bwrap) works")
    else line("FAIL", "sandbox", "bubblewrap (bwrap) is missing or not usable; claims and agent shell commands would be refused")
  } else if (process.platform === "darwin") {
    if (sandboxUsable()) line("ok", "sandbox", "macOS Seatbelt (sandbox-exec) works")
    else line("FAIL", "sandbox", "sandbox-exec is not usable")
  } else line("FAIL", "sandbox", `${process.platform}: no sandbox is built`)

  try {
    const runner = loadConfig(join(root, ".board")).runner
    if (runner.error) line("warn", "runner", `invalid: ${runner.error}`)
    else if (process.env.OPENBOARD_RUNNER === "0") line("warn", "runner", "disabled by OPENBOARD_RUNNER=0")
    else if (!runner.enabled) line("ok", "runner", "disabled (default)")
    else line("ok", "runner", `enabled by config (limits: ${runner.max_concurrent} concurrent, ${runner.max_per_role} per role, ${runner.max_sessions_per_day} per UTC day, ${runner.max_steps_per_session} steps per session, ${runner.idle_stop_seconds}s idle). OPENBOARD_RUNNER=1 is ignored; OPENBOARD_RUNNER=0 stops it`)
  } catch (e) { line("warn", "runner", `invalid: ${e instanceof Error ? e.message : String(e)}`) }

  const ocDirs = opencodeDirs(process.env)
  const missingOc = ocDirs.filter((d) => !existsSync(d))
  if (missingOc.length === ocDirs.length) line("ok", "protected", `${missingOc.join(", ")} created at first start`)
  else for (const d of missingOc) line("warn", "protected", `${d} does not exist yet; opencode creates it on first start and the plugin then protects it`)

  const oc = onPath("opencode", process.env)
  if (!oc) line("warn", "opencode", "not found on PATH")
  else {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("OPENCODE_")))
    try { line("ok", "opencode", execFileSync(oc, ["--version"], { timeout: 5000, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n")[0]!) }
    catch { line("warn", "opencode", "found, but `--version` did not answer") }
  }

  const files = checkInstall(root)
  if (!files) line("FAIL", "install", "no .board/install.json here; run `openboard init`")
  else {
    const expectedEdit = (path: string) => path === ".board/config.yaml" || path.startsWith(".opencode/agents/")
    const issues = files.filter((f) => f.state !== "ok" && !(f.state === "modified" && expectedEdit(f.path)))
    for (const f of issues) {
      const critical = f.state === "missing" || f.path === PLUGIN_PATH
      line(critical ? "FAIL" : "warn", "install", `${f.path} is ${f.state}${f.state === "modified" && !critical ? " (yours; kept on upgrade)" : ""}`)
    }
    if (issues.length === 0) line("ok", "install", `${files.length} files match install.json`)
  }

  const domains = checkDomainFiles(root)
  if (domains.status === "invalid") line("warn", "domains", "installed.json is unreadable or invalid")
  else if (domains.status === "checked") {
    // One path listed by two domains is one file. A worse state wins.
    const rank = { ok: 0, modified: 1, missing: 2 } as const
    const unique = new Map<string, (typeof domains.files)[number]>()
    for (const f of domains.files) {
      const prev = unique.get(f.path)
      if (!prev || rank[f.state] > rank[prev.state]) unique.set(f.path, f)
    }
    const files = [...unique.values()]
    for (const f of files) {
      if (f.state === "missing") line("FAIL", "domains", `${f.path} is missing`)
      else if (f.state === "modified") line("warn", "domains", `${f.path} is modified (yours; kept on upgrade)`)
    }
    if (files.every((f) => f.state === "ok")) line("ok", "domains", `${files.length} files match installed.json`)
  }

  const logDir = join(root, ".board", "log")
  const writer = readLock(logDir)
  if (writer) line("warn", "lock", `held by live pid ${writer.pid}`)
  else line("ok", "lock", "free")
  const v = EventLog.verify(join(logDir, "events.ndjson"))
  if (!v.ok) line("FAIL", "journal", `hash chain broken at line ${v.line}. See docs/OPERATING.md (journal corrompu).`)
  else line(v.tornBytes ? "warn" : "ok", "journal", `${v.events} events${v.tornBytes ? `, last line torn (${v.tornBytes} bytes); dropped at the next server start` : ", hash chain intact"}`)

  try {
    const { failures, healthy, last } = JSON.parse(readFileSync(join(root, ".board", "state", "status.json"), "utf8"))
    if (failures > 0) {
      if (healthy) line("ok", "projections", `${failures} past write failure(s), now healthy`)
      else line("warn", "projections", `${failures} write failure(s), last: ${last?.error}; the next commit regenerates them, or run openboard rebuild`)
    }
  } catch {}

  for (const d of [".board", ".opencode"]) existsSync(join(root, d)) ? line("ok", "protected", `${d} exists`) : line("FAIL", "protected", `${d} is missing`)
  try {
    const cfg = loadConfig(join(root, ".board"))
    const pairs = Object.entries(cfg.roles).filter(([, role]) => role.independent_of)
    if (pairs.length === 0) line("ok", "families", "no independent_of pair")
    for (const [role, spec] of pairs) {
      const other = spec.independent_of!
      const modelOf = async (agent: string) => {
        const file = join(root, ".opencode/agents", `${agent}.md`)
        if (!existsSync(file)) return undefined
        const front = /^---\n([\s\S]*?)\n---/.exec(readFileSync(file, "utf8"))
        const model = front ? parse(front[1]).model : undefined
        if (typeof model !== "string" || !model.includes("/")) return undefined
        const [providerID, ...rest] = model.split("/")
        return { providerID, id: rest.join("/") }
      }
      const [a, b] = await Promise.all([
        familyOfAgent(role, cfg.families, modelOf),
        familyOfAgent(other, cfg.families, modelOf),
      ])
      if (!a || !b) line("warn", "families", `${role} and ${other}: an agent has no model`)
      else if (a.startsWith("unknown:") || b.startsWith("unknown:")) line("warn", "families", `${role}=${a} ${other}=${b}`)
      else if (a === b) line("warn", "families", `${role} and ${other} are both ${a}; same_family is refused at verify, and the lease lasts lease_minutes until then`)
      else line("ok", "families", `${role}=${a} ${other}=${b}`)
    }
  } catch (e) { line("warn", "families", e instanceof Error ? e.message : String(e)) }
  return failed ? 1 : 0
}
