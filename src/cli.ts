import { blockerText } from "../clients/shared/render.ts"
// The `openboard` command: init, read-only views (list, show, stats, verify, doctor), and inbox gestures (file, approve, reject, requeue, start, runner stop, runner resume). Gestures write `.board/inbox/`. Read-only commands never write the journal.
import { execFileSync, spawnSync } from "node:child_process"
import { accessSync, closeSync, constants, existsSync, fchmodSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs"
import { tmpdir } from "node:os"
import { createInterface } from "node:readline"
import { basename, delimiter, dirname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { isLegacyRunnerTrigger, LEGACY_RUNNER_LIMITS, loadConfig, splitsTasks } from "./config.ts"
import { contextProblems, contextVersion, readContext } from "./context.ts"
import { suggestionRows } from "./context-suggestions.ts"
import { contextDraftView } from "./context-draft.ts"
import { canonicalDomain } from "./domain-alias.ts"
import { runnerAvailability } from "./runner.ts"
import { localTime } from "./clock.ts"
import { setupStatusLine, setupView } from "./setup.ts"
import { claimBlockedSentence, projectionFacts, runnerStop, statusData, statusText } from "./status.ts"
import { readActivity } from "./activity.ts"
import { renderTail, logText } from "./tail.ts"
import { startUpLog, upLine } from "./up-log.ts"
import { availableDomains, checkDomainFiles, domainCommand, installedDomains, ownershipMap } from "./domain.ts"
import { EventLog } from "./events.ts"
import { formatProcessStart, processCommand, processStart, readLock } from "./lock.ts"
import { loginCommand } from "./login.ts"
import { foreignOpencodeHold, holderMessage, stopBoard } from "./stop.ts"
import { InitError, applyPlan, assertNotLinkedWorktree, checkInstall, desktopPluginStatus, devPluginEntry, devPluginWarning, fishClientInit, init, installClient, journalCommit, missingIgnoreLines, PLUGIN_PATH, pluginDrift, RUNTIME_DIRS, tuiPluginStatus } from "./install.ts"
import { embeddedPmRoles, planFix } from "./fix.ts"
import { readConfinementLine, readDenies, readToolAllow, sandboxReadsCheck, sandboxStatus, opencodeDirs } from "./sandbox.ts"
import { breakerLine, suspensionLine } from "./cause.ts"
import { VERIFIED_OPENCODE } from "./versions.ts"
import { compareProjections, writeProjections } from "./projections.ts"
import { parkLine } from "./status.ts"
import { repeatFromFlags, RepeatError } from "./repeat.ts"
import { Board, BoardError, selectWorkflow, stepLabel, type BoardRecord, type HistoryEntry } from "./store.ts"
import { hierarchyWarnings, parentId, relationLines, resolveRelation } from "./relations.ts"
import { formatTree } from "./rollup.ts"
import { recordUsage } from "./stats.ts"
import { bareTaskWarning } from "./guards.ts"
import { actionFrom } from "./actions.ts"
import { checkChoice, choiceOf, cleanText, clearRejected, decisionSeen, deposit, isSignalSignature, listInbox, NO_SERVER, pendingHash, summaryOf, waitForItem } from "./inbox.ts"
import { renderViews, viewsFromBoard, waitingEntry } from "./views.ts"
import { doctorBuild } from "./stamp.ts"
import { nodeOnPathDecision } from "./node-path.ts"
import { readAgentModels, referencedProviders } from "./agent-models.ts"
import { authReports, readStoredCredentials } from "./auth-check.ts"
import { credentialState, credentialWarnings, doctorOpencodeEnv, providerGuidance, readCredentialIndex, resolveAuthProviders, type CredentialIndex } from "./credentials.ts"
import { missingModels } from "./models.ts"
import { auditGit } from "./gitaudit.ts"
import { startWeb } from "./web/server.ts"
import { runUp } from "./up.ts"
import { familyOfAgent, independentFamilies } from "./plugin.ts"
import { parse } from "yaml"
import { boardRoot, gitBin, gitEnv } from "./root.ts"
import { branchView, diffUnder, opencodeLinkOk } from "./worktree.ts"
import { boardStats, formatStats, verifierRoles } from "./stats.ts"

declare const OPENBOARD_VERSION: string
const version = typeof OPENBOARD_VERSION === "string" ? OPENBOARD_VERSION : JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version as string
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url))

const STATS_USAGE = "openboard stats [--json] [--since <iso>] [--until <iso>]"

const HELP = `openboard ${version}

  openboard --version | -v | version        print openboard ${version} and exit
  openboard init [dir] [--force]            install the plugin, agents, skills and .board/ templates (default: .)
  openboard init --clients --client-config <dir>  install the TUI plugin in an existing client config directory
  openboard domain                          manage domain templates
  openboard domain list                     list domains and installation status
  openboard domain show <name>              show a domain and its files
  openboard domain install <name> [--force]  install a domain; safe to rerun
                                            Unchanged files are left alone.
                                            --force can replace only unmodified OpenBoard originals with a newer template, or files OpenBoard did not install.
                                            Modified OpenBoard-tracked files are reported as left alone, even with --force.
  openboard domain remove <name>            remove an installed domain; general is always installed
  openboard list [--needs-you] [--status s] [--tag t] [--parent <id>] [--blocked]
                                        records, one per line. --parent lists children. --blocked lists unsettled depends_on
  ${STATS_USAGE}
                                        durations, occupancy and parallelism from the journal
  openboard show <id>                       one record in full
  openboard board [view] [id] [--kind k] [--tag t] [--role r] [--json]
                                        needs, board, agents, failures, roadmap, release, activity, or record <id>
  openboard status                          runner and server status, read-only
  openboard tail [-n N] [--once] [--json] [-v] [--role r] [--card id] [--session id]
                                        follow the journal and the activity log; --once prints and exits; --json prints raw ndjson
  openboard rebuild                         regenerate projections and the snapshot
  openboard export <dir>                    export readable projections
  openboard verify                          check the journal's hash chain and projections
  openboard doctor [--fix [--dry-run]]      check the install, the sandbox and the journal
  openboard login <provider>                run opencode auth login for the provider, then resume the roles paused on it
  openboard backup <dir>                    copy the verified journal to <dir>/events-<time>.ndjson (the journal is not committed by default)
  openboard stop [--force]                  stop what holds the board: openboard up, or an opencode serve it left behind. --force also stops an opencode that up did not start
  openboard worktree list|show <id>|remove <id>|check <id>
                                        card branch, diffstat, and the merge command. check exits 1 when the branch changes .board/ or .opencode/. remove deletes the worktree only when the card is done. The journal is not written.
  openboard file --kind <k> --title "…" [--body "…" | --body-file <f>] [--domain name] [--workflow name] [--cites S-1] [--tag t] [--link type:ID] [--parent <id>] [--field key=value]... [--ref ID]... [--every <n>h|<n>d] [--until YYYY-MM-DD] [--max-runs N] [--budget <usd>/<day|week|month>] [--run-workflow <name>]
  openboard context                            print context.yaml, its version and pending suggestions
  openboard context list                       same as openboard context
  openboard context set [--pitch "…"] [--stage Idea|MVP|Live|Maintenance] [--focus "…"] [--guidance "…"] [--wait <s>]
  openboard context generate [--update] [--wait <s>]
  openboard context draft                      show the context draft, or that a scan is still generating
  openboard context save <draft> --accept f1,f2 [--edit f=value] [--wait <s>]
  openboard context discard <draft> [--wait <s>]
  openboard context approve <id> [--wait <s>]
  openboard context dismiss <id> [--wait <s>]
  openboard repeat pause|resume|run <id> [--wait <s>]
  openboard repeat set <id> [--every <n>h|<n>d] [--until YYYY-MM-DD] [--max-runs N] [--budget <usd>/<day|week|month>] [--run-workflow <name>] [--wait <s>]
  openboard link <id> <relation> <target> [--replace] [--close] [--wait <s>]
  openboard unlink <id> <relation> <target> [--wait <s>]
  openboard tree <id>                       subtree, one indented line per record
  openboard signal --source <name> --signature <text> --title <text> [--body <text>] [--wait <s>]
  openboard choose <id> <option-id> [--note "…"] [--wait <s>]
  openboard approve <id> [--note "…"] [--yes] [--wait <s>]
  openboard reject <id> --note "…" [--wait <s>]
  openboard requeue <id> [--note "…"] [--wait <s>]
  openboard cancel <id> --note "…" [--wait <s>]
  openboard start <role> [<id>] [--wait <s>]
  openboard runner stop [--wait <s>]
  openboard runner resume <role>|usage [--wait <s>]
  openboard inbox [--clear-rejected]
  openboard web [--port n] [--host addr] [--allow-lan] [--token-file path] [--read-only] [--open]
                                        board page with direct actions that only queue inbox items (loopback hosts only); --read-only serves a read-only page and is required for a non-loopback host; --open opens the printed URL in the default browser; default port 0, host 127.0.0.1
  openboard up [--port n] [--host addr] [--allow-lan] [--token-file path] [--read-only] [--opencode-port n] [--no-opencode] [--quiet | --verbose | -v]
                                        start opencode serve and the web page together; OPENBOARD_LOG=quiet|info|normal|verbose overrides .board/config.yaml observability.terminal (default normal)

file, signal, approve, reject, requeue, cancel, start, runner, repeat, link, unlink, context set, context generate, context save, context discard, context approve and context dismiss write .board/inbox/ and do not call a model. An approve or reject note is at most 2000 characters.
list, show, board, tree, stats, status, tail, rebuild, export, verify, doctor, inbox, context, context list, context draft and web never write .board/log/. In write mode web only queues .board/inbox/.
up starts opencode serve here (the server writes the journal) and web; it never writes .board/log/ itself.
doctor only reads; doctor --fix writes only the files listed in its plan.
inbox --clear-rejected deletes files in .board/inbox/rejected/ only.
`

const phaseOf = (r: BoardRecord, expiredAt?: string) => expiredAt ? `lease expired ${expiredAt}` : r.run.leaseExpired ? `${r.run.phase} lease expired (not yet recorded)` : r.run.phase

function expiredLease(board: Board, r: BoardRecord, now: Date): string | undefined {
  const live = r.run.lease
  if (live && Date.parse(live.expiresAt) <= now.getTime()) return live.expiresAt
  if (!r.run.leaseExpired) return
  for (let i = board.events.length - 1; i >= 0; i--) {
    const event = board.events[i]!
    if (event.type !== "claimed" || event.data.id !== r.id) continue
    const lease = event.data.lease as { expiresAt?: unknown } | undefined
    return typeof lease?.expiresAt === "string" ? lease.expiresAt : undefined
  }
}

const DEV_TREE_EDITS = "Edits to src/ reload the plugin and end the builder's session. Set roles.builder.isolation: worktree."

function devTreeEdits(root: string): boolean {
  if (!devPluginEntry(root)) return false
  try {
    return Object.values(loadConfig(join(root, ".board")).roles).some((role) => role.class === "executor" && role.isolation !== "worktree")
  } catch { return false }
}
const projectError = "No OpenBoard project here: .board/config.yaml is missing. Run `openboard init` first."

function warnPluginDrift(root: string, currentVersion: string, plugin: Buffer, err: (s: string) => void) {
  const drift = pluginDrift(root, { version: currentVersion, plugin })
  if (!drift) return
  err(`warning: this project's OpenBoard plugin is ${drift.installed}, the CLI is ${drift.current}. Run openboard doctor --fix, then restart openboard up.`)
}

function commandUsage(argv: string[]): string | undefined {
  if (!argv.includes("--help") && !argv.includes("-h")) return
  const words = argv.filter((arg) => arg !== "--help" && arg !== "-h" && !arg.startsWith("-"))
  if (!words.length) return
  const prefix = `openboard ${words.join(" ")}`
  const lines = HELP.split("\n")
  const hits: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const trimmed = line.trimStart()
    if (trimmed !== prefix && !trimmed.startsWith(`${prefix} `)) continue
    hits.push(line)
    const indent = line.match(/^ */)?.[0].length ?? 0
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j]!
      if (!next.trim() || next.trimStart().startsWith("openboard ")) break
      const nextIndent = next.match(/^ */)?.[0].length ?? 0
      if (nextIndent <= indent) break
      hits.push(next)
      i = j
    }
  }
  return hits.length ? hits.join("\n") : undefined
}

export async function run(argv: string[], cwd: string, out: (s: string) => void = (s) => process.stdout.write(s + "\n"), err: (s: string) => void = (s) => process.stderr.write(s + "\n"), now: () => Date = () => new Date(), signal?: AbortSignal): Promise<number> {
  const usage = commandUsage(argv)
  if (usage) {
    out(usage)
    return 0
  }
  const [cmd, ...rest] = argv
  const flag = (n: string) => rest.includes(n)
  const value = (n: string) => (rest.includes(n) ? rest[rest.indexOf(n) + 1] : undefined)
  const root = boardRoot(cwd)
  const boardDir = join(root, ".board")
  const configPath = join(boardDir, "config.yaml")
  const logDir = join(boardDir, "log")
  const logPath = join(logDir, "events.ndjson")
  try {
    switch (cmd) {
      case undefined: case "help": case "--help": case "-h":
        out(HELP)
        return 0
      case "version": case "--version": case "-v":
        out(`openboard ${version}`)
        return 0
      case "domain": {
        const sub = rest[0]
        if (sub === "install" || sub === "remove" || sub === "upgrade") assertNotLinkedWorktree(cwd)
        return domainCommand(rest, root, here("../templates"), out)
      }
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
          out("OpenBoard does not edit that file. After you add the line, start opencode. A view answer means the client loaded the plugin.")
          return 0
        }
        const arg = rest.find((a) => !a.startsWith("--"))
        assertNotLinkedWorktree(cwd)
        assertNotLinkedWorktree(resolve(cwd, arg ?? "."))
        const target = resolve(root, arg ?? ".")
        const existed = existsSync(target)
        const r = init(target, { templates: here("../templates"), plugin: here("../dist/plugin.js"), version, force: flag("--force") })
        if (!existed) out(`created ${target}`)
        const domainFiles = Object.values(r.domains).reduce((sum, domain) => sum + domain.created.length, 0)
        const written = r.created.length + domainFiles
        out(`openboard ${version}: ${written} created (${r.created.length} files, ${domainFiles} domain files), ${r.updated.length} updated, ${r.unchanged.length} unchanged, ${r.skipped.length} left alone (.gitignore ${r.gitignore}).`)
        for (const s of r.skipped) out(`  left alone  ${s.path}: ${s.reason}`)
        out(`
Next:
  - Set the model of each agent in .opencode/agents/*.md; builder and reviewer must be different model families.
  - Start opencode in this directory.${r.skipped.some((s) => s.path === PLUGIN_PATH) ? "" : ` The plugin is ${PLUGIN_PATH}.`} .opencode/ and .board/ are read-only for agent shells.
   - The TUI client is not installed in the project. opencode was not shown to load a client plugin from the project tree. Run: ${fishClientInit(process.env)}
  - Tier 3 needs bubblewrap (bwrap) on Linux or sandbox-exec on macOS. Without a usable sandbox, claims and agent shell commands are refused. Check with \`openboard doctor\`.`)
        return 0
      }
      case "status": {
        if (!existsSync(configPath)) throw new InitError("no_project", projectError)
        const board = Board.openReadOnly(logPath, loadConfig(boardDir))
        try {
          const holder = readLock(logDir)
          const cfg = board.config.runner
          const sandbox = sandboxStatus(board.config.sandbox)
          const gate = runnerAvailability(cfg, process.env, sandbox, existsSync(join(boardDir, "runner.stop")))
          const facts = projectionFacts(board)
          facts.now = new Date()
          facts.stopFile = existsSync(join(boardDir, "runner.stop"))
          const journalCommand = facts.server.command
          facts.requireConfiguredModel = cfg.require_configured_model
          facts.families = await independentFamilies(board.config.roles, board.config.families, async (agent) => {
            const file = join(root, ".opencode/agents", `${agent}.md`)
            if (!existsSync(file)) return undefined
            const front = /^---\n([\s\S]*?)\n---/.exec(readFileSync(file, "utf8"))
            const model = front ? parse(front[1]).model : undefined
            if (typeof model !== "string" || !model.includes("/")) return undefined
            const [providerID, ...rest] = model.split("/")
            return { providerID, id: rest.join("/") }
          })
          let retry: { seconds: number; last?: string; next?: string } | undefined
          if (holder) {
            try {
              const saved = JSON.parse(readFileSync(join(boardDir, "state", "reader.json"), "utf8"))
              if (saved && typeof saved === "object" && typeof saved.seconds === "number")
                retry = { seconds: saved.seconds, last: typeof saved.last === "string" ? saved.last : undefined, next: typeof saved.next === "string" ? saved.next : undefined }
            } catch { /* no reader has scheduled a retry */ }
          }
          facts.server = holder
            ? retry
              ? { mode: "reader", holder: { pid: holder.pid, since: holder.start, command: processCommand(holder.pid) ?? journalCommand }, retry }
              : { mode: "writer", pid: holder.pid, since: holder.start, command: processCommand(holder.pid) ?? journalCommand }
            : { mode: "none" }
          if (facts.stopFile)
            facts.runner = { state: "off", why: "stop file" }
          else if (facts.server.mode === "none")
            facts.runner = gate.refused ? { state: "refused", why: gate.why } : { state: gate.runner, why: gate.why }
          board.sweep()
          facts.inbox = summaryOf(boardDir, board)
          const data = statusData(board, facts)
          if (process.env.OPENBOARD_RUNNER === "1") data.runnerIgnoreNote = true
          data.setup = setupStatusLine(setupView(board))
          out(statusText(data))
          return 0
        } finally { board.close() }
      }
      case "tail": {
        if (!existsSync(configPath)) throw new InitError("no_project", projectError)
        const known = new Set(["-n", "--once", "--json", "--quiet", "--verbose", "-v", "--role", "--card", "--session"])
        for (const a of rest) if (a.startsWith("-") && !known.has(a)) throw new InitError("usage", `Unknown flag ${a}.\n\n${HELP}`)
        const nRaw = value("-n")
        if (rest.includes("-n") && (!nRaw || !/^\d+$/.test(nRaw))) throw new InitError("usage", `Usage: openboard tail [-n N] [--once]\n\n${HELP}`)
        for (const name of ["--role", "--card", "--session"]) {
          const arg = value(name)
          if (rest.includes(name) && (!arg || arg.startsWith("-"))) throw new InitError("usage", `Missing value for ${name}.\n\n${HELP}`)
        }
        if (flag("--quiet") && (flag("--verbose") || flag("-v"))) throw new InitError("usage", "--quiet and --verbose cannot be combined.\n\n" + HELP)
        const limit = nRaw === undefined ? undefined : Number(nRaw)
        const once = flag("--once")
        const envLevel = process.env.OPENBOARD_LOG
        const pinned = flag("--quiet") || flag("--verbose") || flag("-v") || envLevel === "quiet" || envLevel === "verbose" || envLevel === "info" || envLevel === "normal"
        let level: "quiet" | "normal" | "verbose" = flag("--quiet") ? "quiet" : flag("--verbose") || flag("-v") ? "verbose" : envLevel === "quiet" || envLevel === "verbose" ? envLevel : "normal"
        if (!pinned) {
          try { level = loadConfig(boardDir).observability.terminal } catch { /* keep normal */ }
        } else if (envLevel === "info" && !flag("--quiet") && !flag("--verbose") && !flag("-v")) level = "normal"
        const filter = { role: value("--role"), card: value("--card"), session: value("--session"), level, json: flag("--json"), limit, show: undefined as string[] | undefined }
        try { filter.show = loadConfig(boardDir).observability.show } catch { /* default groups */ }
        const readItems = () => {
          const events = EventLog.openReadOnly(logPath).events
          const activity = readActivity(boardDir)
          return [...events, ...activity].sort((a, b) => (Date.parse(a.ts) || 0) - (Date.parse(b.ts) || 0))
        }
        const paint = (at: Date, tag: string, message: string) => upLine(at, tag, message)
        for (const line of renderTail(readItems(), { ...filter, paint })) out(line)
        if (once) return 0
        return await new Promise((resolve) => {
          const log = startUpLog({
            root, logPath, level, pinned, out, now, secrets: [],
            filter: { role: filter.role, card: filter.card, session: filter.session },
            json: filter.json,
          })
          let closed = false
          const stop = () => {
            if (closed) return
            closed = true
            log.stop()
            process.off("SIGINT", stop)
            resolve(0)
          }
          process.once("SIGINT", stop)
          signal?.addEventListener("abort", stop, { once: true })
        })
      }
      case "stats": {
        if (!existsSync(configPath)) throw new InitError("no_project", projectError)
        const known = new Set(["--json", "--since", "--until"])
        for (const a of rest) if (a.startsWith("-") && !known.has(a)) throw new InitError("usage", `Unknown flag ${a}.\n\n${HELP}`)
        const since = value("--since")
        const until = value("--until")
        for (const [name, arg] of [["--since", since], ["--until", until]] as const) {
          if (flag(name) && (!arg || arg.startsWith("-"))) throw new InitError("usage", `Usage: ${STATS_USAGE}\n\n${HELP}`)
        }
        const events = EventLog.openReadOnly(logPath).events
        const stats = boardStats(events, { since, until, verifiers: verifierRoles(loadConfig(boardDir).roles) })
        out(flag("--json") ? JSON.stringify(stats) : formatStats(stats))
        return 0
      }
      case "tree": {
        if (!existsSync(configPath)) throw new InitError("no_project", projectError)
        const id = rest[0]
        if (!id || rest.length !== 1 || id.startsWith("-")) throw new InitError("usage", `Usage: openboard tree <id>\n\n${HELP}`)
        const board = Board.openReadOnly(logPath, loadConfig(boardDir))
        try {
          board.sweep()
          board.get(id)
          const records = board.records()
          out(formatTree(id, records, (key) => records.find((record) => record.id === key), recordUsage(board.events)))
          return 0
        } catch (e) {
          if (e instanceof BoardError && e.code === "not_found") throw new InitError("not_found", `${e.message} Use \`openboard list\`.`)
          throw e
        } finally { board.close() }
      }
      case "list": case "show": {
        if (!existsSync(configPath)) throw new InitError("no_project", projectError)
        const board = Board.openReadOnly(logPath, loadConfig(boardDir))
        try {
          board.sweep()
          if (cmd === "list") {
            const known = new Set(["--needs-you", "--status", "--tag", "--parent", "--blocked"])
            for (const a of rest) if (a.startsWith("-") && !known.has(a)) throw new InitError("usage", `Unknown flag ${a}.\n\n${HELP}`)
            const status = value("--status")
            if (rest.includes("--status") && (!status || status.startsWith("-") || !["open", "approved", "done", "held", "failed", "cancelled"].includes(status)))
              throw new InitError("usage", `Unknown status ${status ?? ""}.\n\n${HELP}`)
            const tag = value("--tag")
            if (rest.includes("--tag") && (!tag || tag.startsWith("-"))) throw new InitError("usage", `Missing value for --tag.\n\n${HELP}`)
            const parent = value("--parent")
            if (rest.includes("--parent") && (!parent || parent.startsWith("-"))) throw new InitError("usage", `Missing value for --parent.\n\n${HELP}`)
            const records = board.records()
            const get = (key: string) => records.find((record) => record.id === key)
            for (const r of board.list({ needsYou: flag("--needs-you"), status, tag })) {
              if (parent && parentId(r, get) !== parent) continue
              if (flag("--blocked") && !board.blockedBy(r.id).length) continue
              const step = r.run.phase === "done" ? "done" : (stepLabel(r.flow[r.run.pos]) ?? "")
              out(`${r.id.padEnd(6)} ${r.kind.padEnd(10)} ${r.status.padEnd(9)} ${phaseOf(r, expiredLease(board, r, now())).padEnd(18)} ${step.padEnd(22)} ${r.title}${r.repeat ? "  series" : ""}`)
              if (flag("--needs-you")) {
                const parked = parkLine(board, r)
                if (parked) out(parked)
                const structured = needsText(board, r)
                if (structured) out(structured)
              }
            }
            if (flag("--needs-you")) {
              for (const { role, failures, until, cause } of board.suspendedRoles())
                out(suspensionLine(role, failures, until, cause))
              const tripped = board.runner.breaker?.tripped
              if (tripped && tripped.day === board.utcDay()) out(breakerLine(tripped.role, tripped.count, tripped.cause))
            }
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
          const expired = expiredLease(board, r, now())
          const place = r.repeat ? "series" : `step: ${step}`
          out(`${r.id}  ${r.title}\nkind: ${r.kind}   status: ${r.status}   phase: ${phaseOf(r, expired)}   workflow: ${r.workflow}   ${place}`)
          const blocked = claimBlockedSentence(board, r, now())
          if (blocked) out(blocked)
          if (r.cites.length) out(`cites: ${r.cites.join(", ")}`)
          const viewed = viewsFromBoard(board, { now: now(), view: "record", id: r.id })
          const recordView = viewed.record
          if (recordView && typeof recordView === "object" && "series" in recordView && recordView.series && typeof recordView.series === "object") {
            const series = recordView.series as { every: string | null; until: string | null; max_runs: number | null; paused: { reason: string } | null; next_due: string | null; reason: string | null; runs: number }
            const schedule = [series.every ? `every ${series.every}` : "manual", series.until ? `until ${series.until}` : "", series.max_runs ? `max ${series.max_runs}` : ""].filter(Boolean).join(" ")
            out(`schedule: ${schedule}`)
            out(`series: ${series.runs} runs${series.next_due ? `, next ${series.next_due}` : ""}${series.paused ? `, paused: ${series.paused.reason}` : ""}${series.reason ? ` — ${series.reason}` : ""}`)
          }
          if (recordView && typeof recordView === "object") {
            for (const line of relationLines(recordView as Parameters<typeof relationLines>[0])) out(line)
          }
          if (r.tags.length) out(`tags: ${r.tags.join(", ")}`)
          if (expired) out(`lease expired ${expired}`)
          else if (r.run.lease) out(`lease: ${r.run.lease.role} (${r.run.lease.model}) until ${r.run.lease.expiresAt}`)
          if (r.run.reason) out(`reason: ${r.run.reason}`)
          const structured = needsText(board, r)
          if (structured) out(structured)
          else if (r.run.pending?.summary) out(`waiting for you: ${r.run.pending.summary}`)
          if (r.run.last) out(`last submission: ${r.run.last.role} (${r.run.last.model})${r.run.last.commit ? ` commit ${r.run.last.commit}` : ""}${r.run.last.summary ? `\n  ${r.run.last.summary}` : ""}`)
          for (const line of structuredFieldLines(r.fields)) out(line)
          if (r.body) out(`\n${r.body}`)
          const hist = board.history(id)
          const verdicts = hist.entries.filter((e) => e.event === "accepted" || e.event === "rejected" || ((e.event === "held" || e.event === "failed") && e.reason?.startsWith("loop_exhausted:")))
          const last = verdicts.at(-1)
          if (last) {
            out(`last verify: ${last.event === "accepted" ? "accept" : "reject"} by ${last.by?.role ?? "unknown"}${last.reason ? ` — ${last.reason}` : ""}`)
            const judged = hist.entries.slice(0, hist.entries.lastIndexOf(last)).reverse().find((entry) => entry.event === "submitted")
            const stored = last.evidence ?? last.summary ?? judged?.evidence ?? judged?.summary
            const evidence = stored === undefined || stored === "" ? "" : cleanText(stored)
            if (evidence) out(`  evidence: ${evidence}`)
          }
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
      case "worktree":
        return worktreeCommand(root, rest, out, err)
      case "backup": {
        if (!existsSync(configPath)) throw new InitError("no_project", projectError)
        const dest = rest[0]
        if (!dest) { err("Usage: openboard backup <dir>"); return 1 }
        if (!existsSync(logPath)) { err("no journal yet; nothing to back up"); return 1 }
        const v = EventLog.verifiedBytes(logPath)
        if (!v.ok) { err(`journal BROKEN at line ${v.line}: ${v.reason}; nothing copied.`); return 1 }
        const directory = resolve(cwd, dest)
        mkdirSync(directory, { recursive: true })
        const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(".", "")
        const mode = statSync(logPath).mode & 0o777
        let name = ""
        for (let n = 0; ; n++) {
          name = `events-${stamp}${n ? `-${n}` : ""}.ndjson`
          const finalPath = join(directory, name)
          const tmpPath = `${finalPath}.${process.pid}.tmp`
          let fd: number | undefined
          try {
            fd = openSync(tmpPath, "wx", mode)
            writeSync(fd, v.bytes)
            fchmodSync(fd, mode)
            fsyncSync(fd)
            closeSync(fd)
            fd = undefined
            linkSync(tmpPath, finalPath)
          } catch (e) {
            if (fd !== undefined) closeSync(fd)
            rmSync(tmpPath, { force: true })
            if ((e as NodeJS.ErrnoException).code === "EEXIST" && existsSync(finalPath)) continue
            throw e
          }
          rmSync(tmpPath, { force: true })
          break
        }
        out(`backed up ${v.events} events to ${join(dest, name)}`)
        return 0
      }
      case "login":
        if (!existsSync(configPath)) throw new InitError("no_project", projectError)
        return await loginCommand(boardDir, rest[0], out, err)
      case "stop":
        if (!existsSync(configPath)) throw new InitError("no_project", projectError)
        return await stopBoard(boardDir, flag("--force"), out, err)
      case "doctor": {
        if (flag("--dry-run") && !flag("--fix")) throw new InitError("usage", "`--dry-run` requires `--fix`.")
        if (flag("--fix")) {
          if (!existsSync(configPath)) throw new InitError("no_project", projectError)
          const holder = flag("--dry-run") ? undefined : holderMessage(boardDir)
          if (holder) throw new InitError("server_running", `the journal is held by ${holder}. Run \`openboard stop\` to stop it.`)
          const fix = planFix(root, { templates: here("../templates"), plugin: here("../dist/plugin.js"), version, dryRun: flag("--dry-run") })
          for (const line of fix.lines) out(line)
          if (!flag("--dry-run")) {
            applyPlan(realpathSync(root), fix.plan)
            if (fix.plan.length) out("start opencode to load the updated files")
          }
        }
        return await doctor(root, out)
      }
      case "context":
      case "file":
      case "repeat":
      case "signal":
      case "choose":
      case "approve":
      case "reject":
      case "requeue":
      case "cancel":
      case "link":
      case "unlink":
      case "start":
      case "inbox":
      case "runner":
        if (!existsSync(configPath)) throw new InitError("no_project", projectError)
        return await gesture(cmd, rest, root, boardDir, out, err)
      case "web": {
        if (!existsSync(configPath)) throw new InitError("no_project", projectError)
        const webFlags = parseWebFlags(rest, flag, value, ["--open"])
        const pluginBuf = readFileSync(here("../dist/plugin.js"))
        warnPluginDrift(root, version, pluginBuf, err)
        const started = await startWeb({
          root,
          host: webFlags.host,
          port: webFlags.port,
          allowLan: webFlags.allowLan,
          tokenFile: webFlags.tokenFile,
          write: webFlags.write,
          open: webFlags.open,
          warn: err,
          version,
          plugin: pluginBuf,
        })
        await new Promise<void>((resolveStop) => {
          const stop = () => { void started.close().then(() => resolveStop()) }
          process.once("SIGINT", stop)
          process.once("SIGTERM", stop)
          out(`OpenBoard web: ${started.url}`)
          out(started.write ? "write mode (loopback) · Ctrl+C stops" : "read-only · Ctrl+C stops")
        })
        return 0
      }
      case "up": {
        if (!existsSync(configPath)) throw new InitError("no_project", projectError)
        const webFlags = parseWebFlags(rest, flag, value, ["--opencode-port", "--no-opencode", "--quiet", "--verbose", "-v"])
        const verbose = flag("--verbose") || flag("-v")
        if (flag("--quiet") && verbose) throw new InitError("usage", "--quiet and --verbose cannot be combined.\n\n" + HELP)
        const logDefault = process.env.OPENBOARD_LOG
        const fromEnv = logDefault === "quiet" || logDefault === "verbose" || logDefault === "normal" || logDefault === "info"
        const logPinned = flag("--quiet") || verbose || fromEnv
        const logLevel = flag("--quiet") ? "quiet" : verbose ? "verbose"
          : logDefault === "quiet" || logDefault === "verbose" ? logDefault : logDefault === "info" || logDefault === "normal" ? "normal" : undefined
        const ocPortText = value("--opencode-port")
        if (rest.includes("--opencode-port") && (!ocPortText || ocPortText.startsWith("-") || !/^\d+$/.test(ocPortText)))
          throw new InitError("usage", `Missing value for --opencode-port.\n\n${HELP}`)
        const opencodePort = ocPortText === undefined ? undefined : Number(ocPortText)
        if (opencodePort !== undefined && opencodePort > 65535) throw new InitError("usage", `Port must be 0-65535.\n\n${HELP}`)
        const pluginBuf = readFileSync(here("../dist/plugin.js"))
        warnPluginDrift(root, version, pluginBuf, err)
        if (devPluginEntry(root)) out(devPluginWarning(version))
        if (devTreeEdits(root)) out(DEV_TREE_EDITS)
        return await runUp({
          root,
          logDir,
          host: webFlags.host,
          port: webFlags.port,
          allowLan: webFlags.allowLan,
          tokenFile: webFlags.tokenFile,
          write: webFlags.write,
          noOpencode: flag("--no-opencode"),
          logLevel,
          logPinned,
          opencodePort,
          out,
          err,
          warn: err,
          version,
          plugin: pluginBuf,
        })
      }
      case "board": {
        if (!existsSync(configPath)) throw new InitError("no_project", projectError)
        const known = new Set(["--kind", "--tag", "--role", "--json"])
        for (const arg of rest) if (arg.startsWith("-") && !known.has(arg)) throw new InitError("usage", `Unknown flag ${arg}.\n\n${HELP}`)
        for (const name of ["--kind", "--tag", "--role"]) {
          if (rest.includes(name) && (!value(name) || value(name)!.startsWith("-")))
            throw new InitError("usage", `Missing value for ${name}.\n\n${HELP}`)
        }
        const positional: string[] = []
        for (let i = 0; i < rest.length; i++) {
          const arg = rest[i]!
          if (arg === "--json") continue
          if (arg === "--kind" || arg === "--tag" || arg === "--role") { i++; continue }
          positional.push(arg)
        }
        const name = positional[0]
        if (positional.length > (name === "record" ? 2 : 1)) throw new InitError("usage", `Usage: openboard board [view] [id]\n\n${HELP}`)
        const board = Board.openReadOnly(logPath, loadConfig(boardDir))
        try {
          board.sweep()
          const result = viewsFromBoard(board, {
            now: new Date(),
            project: root,
            view: name,
            kind: value("--kind"),
            tag: value("--tag"),
            role: value("--role"),
            id: name === "record" ? positional[1] : undefined,
            models: readAgentModels(root, Object.keys(board.config.roles)),
            stopFile: existsSync(join(boardDir, "runner.stop")),
          })
          if (flag("--json")) out(JSON.stringify(result))
          else out(renderViews(result, process.stdout.columns && process.stdout.columns > 0 ? process.stdout.columns : 80))
          return 0
        } catch (e) {
          if (e instanceof BoardError) {
            if (e.code === "not_found") err(`${e.message} Use \`openboard list\`.`)
            else err(`${e.code}: ${e.message}${e.next ? ` ${e.next}` : ""}`)
            return 1
          }
          throw e
        } finally { board.close() }
      }
      default:
        err(`Unknown command ${cmd}.\n\n${HELP}`)
        return 1
    }
  } catch (e) {
    const x = e as { message: string; code?: string; next?: string }
    const prefix = x.code === "server_running" || x.code === "backup_exists" || x.code === "linked_worktree" || x.code === "general_required" ? `${x.code}: ` : ""
    err(`${prefix}${x.message}${x.next ? ` ${x.next}` : ""}`)
    return 1
  }
}

function historyText(e: HistoryEntry): string {
  if (e.milestone) return `${e.ts} ${e.milestone}`
  if (e.event === "requeued") return `${e.ts} requeued by owner${e.reason ? ` ${e.reason}` : ""}`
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

function gitRead(cwd: string, args: string[]): { status: number; stdout: string } {
  const run = spawnSync(gitBin(), args, { cwd, encoding: "utf8", timeout: 2000, env: gitEnv() })
  return { status: run.status ?? 1, stdout: run.stdout ?? "" }
}

function worktreeCommand(root: string, rest: string[], out: (s: string) => void, err: (s: string) => void): number {
  const sub = rest[0]
  const id = rest[1]
  if (sub !== "list" && sub !== "show" && sub !== "remove" && sub !== "check") throw new InitError("usage", "Usage: openboard worktree list|show|remove|check <id>")
  if ((sub === "show" || sub === "remove" || sub === "check") && !id) throw new InitError("usage", `Usage: openboard worktree ${sub} <id>`)
  const boardDir = join(root, ".board")
  const logPath = join(boardDir, "log", "events.ndjson")
  if (!existsSync(join(boardDir, "config.yaml"))) throw new InitError("no_project", projectError)
  const board = Board.openReadOnly(logPath, loadConfig(boardDir))
  try {
    const trees = board.worktreeList()
    if (sub === "list") {
      if (!trees.length) { out("(none)"); return 0 }
      for (const tree of trees) {
        const onDisk = existsSync(tree.path)
        const view = onDisk ? branchView(root, tree) : undefined
        out(`${tree.id} ${tree.branch} ${onDisk ? view!.head.slice(0, 12) : tree.head.slice(0, 12)} ${tree.path}`)
        out(`  ahead ${view?.ahead ?? 0} merged ${view?.merged ? "yes" : "no"}`)
        out(`  ${view?.command ?? `git merge --no-ff ${tree.branch}`}`)
        out(`  on disk: ${onDisk ? "yes" : "no"}`)
      }
      return 0
    }
    const tree = trees.find((item) => item.id === id)
    if (!tree) { err(`no worktree for ${id}`); return 1 }
    if (sub === "check") {
      if (!existsSync(tree.path)) { err(`no worktree for ${id}`); return 1 }
      const board = diffUnder(tree, ".board/")
      const opencode = diffUnder(tree, ".opencode")
      if (board === null || opencode === null) { err("worktree check: git diff failed"); return 1 }
      const files = [...board, ...opencode]
      if (!files.length) return 0
      err(files.join("\n"))
      return 1
    }
    if (sub === "show") {
      const onDisk = existsSync(tree.path)
      out(`${tree.id} ${tree.branch}`)
      out(`path: ${tree.path}`)
      out(`on disk: ${onDisk ? "yes" : "no"}`)
      if (!onDisk) {
        out(`head: ${tree.head}`)
        out(`base: ${tree.base}`)
        out("The journal is not updated from this command. The server may hold the lock.")
        return 0
      }
      const view = branchView(root, tree)
      out(`head: ${view.head}`)
      out(`base: ${tree.base}`)
      out(`ahead: ${view.ahead}`)
      out(`merged: ${view.merged ? "yes" : "no"}`)
      out(`command: ${view.command}`)
      if (view.diffstat) out(view.diffstat)
      if (view.dirtyBoard.length) out(`branch modifies .board/: ${view.dirtyBoard.join(", ")}`)
      if (view.dirtyOpencode.length) out(`branch modifies .opencode/: ${view.dirtyOpencode.join(", ")}`)
      return 0
    }
    const record = board.list().find((item) => item.id === id)
    if (!record || record.status !== "done") { err(`${id} is not done; the worktree stays`); return 1 }
    const run = spawnSync(gitBin(), ["worktree", "remove", "--force", tree.path], { cwd: root, encoding: "utf8", timeout: 8000, env: gitEnv() })
    if (run.status !== 0) { err((run.stderr || run.stdout || "git worktree remove failed").trim()); return 1 }
    out(`removed ${tree.path}`)
    return 0
  } finally { board.close() }
}

function flagValue(rest: string[], name: string): string | undefined {
  const i = rest.indexOf(name)
  return i >= 0 ? rest[i + 1] : undefined
}
function flagValues(rest: string[], name: string): string[] {
  const out: string[] = []
  for (let i = 0; i < rest.length; i++) if (rest[i] === name) out.push(rest[i + 1] ?? "")
  return out
}
function knownFlags(rest: string[], known: Set<string>) {
  for (const arg of rest) if (arg.startsWith("-") && !known.has(arg)) throw new InitError("usage", `Unknown flag ${arg}.\n\n${HELP}`)
}
function parseWebFlags(rest: string[], flag: (n: string) => boolean, value: (n: string) => string | undefined, extraKnown: string[] = []) {
  const known = new Set(["--port", "--host", "--allow-lan", "--token-file", "--write", "--read-only", ...extraKnown])
  for (const arg of rest) if (arg.startsWith("-") && !known.has(arg)) throw new InitError("usage", `Unknown flag ${arg}.\n\n${HELP}`)
  if (flag("--write") && flag("--read-only")) throw new InitError("usage", "--write and --read-only cannot be combined.\n\n" + HELP)
  for (const name of ["--port", "--host", "--token-file"]) {
    if (rest.includes(name) && (!value(name) || value(name)!.startsWith("-")))
      throw new InitError("usage", `Missing value for ${name}.\n\n${HELP}`)
  }
  const portText = value("--port")
  if (portText !== undefined && !/^\d+$/.test(portText)) throw new InitError("usage", `Port must be an integer.\n\n${HELP}`)
  const port = portText === undefined ? 0 : Number(portText)
  if (port > 65535) throw new InitError("usage", `Port must be 0-65535.\n\n${HELP}`)
  return {
    host: value("--host") ?? "127.0.0.1",
    port,
    allowLan: flag("--allow-lan"),
    tokenFile: value("--token-file"),
    write: !flag("--read-only"),
    open: flag("--open"),
  }
}
function waitSeconds(rest: string[]): number {
  if (!rest.includes("--wait")) return 10
  const raw = flagValue(rest, "--wait")
  if (!raw || !/^\d+$/.test(raw)) throw new InitError("usage", `Usage: --wait <seconds>\n\n${HELP}`)
  return Number(raw)
}
async function confirmApprove(yes: boolean, id: string, preview: string, out: (s: string) => void): Promise<boolean> {
  if (!yes && !process.stdin.isTTY) throw new InitError("usage", `approve needs --yes when there is no terminal. Run: openboard approve ${id} --yes`)
  out(preview)
  if (yes) return true
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  const answer = await new Promise<string>((resolve) => rl.question("[y/N] ", resolve))
  rl.close()
  return /^y(es)?$/i.test(answer.trim())
}
function structuredFieldLines(fields: BoardRecord["fields"]): string[] {
  const { goal, acceptance, scope, risks, evidence } = fields
  const lines: string[] = []
  const text = (value: unknown) => typeof value === "string" ? cleanText(value, value.length) : ""
  if (typeof goal === "string") lines.push(`goal: ${text(goal)}`)
  if (typeof acceptance === "string") lines.push(`acceptance: ${text(acceptance)}`)
  else if (Array.isArray(acceptance) && acceptance.length) {
    lines.push("acceptance:")
    for (const item of acceptance) if (item && typeof item.text === "string")
      lines.push(`  [${text(item.state) || "todo"}] ${text(item.id)}: ${text(item.text)}`)
  }
  if (scope && typeof scope === "object") for (const side of ["in", "out"] as const) {
    const items = (scope as Record<string, unknown>)[side]
    if (Array.isArray(items) && items.length) lines.push(`scope ${side}: ${items.map(text).join(", ")}`)
  }
  if (Array.isArray(risks) && risks.length) {
    lines.push("risks:")
    for (const risk of risks) if (risk && typeof risk.text === "string")
      lines.push(`  ${risk.level ? `[${text(risk.level)}] ` : ""}${text(risk.text)}`)
  }
  if (evidence && typeof evidence === "object") {
    const { checks, tests, files } = evidence as { checks?: unknown; tests?: Record<string, number>; files?: unknown }
    const details: string[] = []
    if (Array.isArray(checks)) for (const check of checks) if (check && typeof check.name === "string")
      details.push(`  ${text(check.name)}: ${text(check.result)}${check.summary ? ` · ${text(check.summary)}` : ""}`)
    if (tests && [tests.passed, tests.failed, tests.total].every(Number.isInteger))
      details.push(`  tests: ${tests.passed} passed, ${tests.failed} failed, ${tests.total} total`)
    if (Array.isArray(files)) details.push(`  files: ${files.length}`)
    if (details.length) lines.push("evidence:", ...details)
  }
  return lines
}

function needsText(board: Board, record: BoardRecord): string | undefined {
  const reason = record.run.pending?.reason
  if (!reason) return
  const blockers = reason.blockers ?? []
  const since = blockers.some((blocker) => typeof blocker !== "string" && !blocker.since)
    ? waitingEntry(record, board.history(record.id))?.ts : undefined
  return [
    `waiting for you: ${cleanText(reason.summary, 200)}`,
    ...blockers.slice(0, 3).map((blocker) => `  - ${cleanText(blockerText(blocker, since), 200)}`),
    ...(blockers.length > 3 ? [`  +${blockers.length - 3} more`] : []),
    ...(reason.options ?? []).map(({ id, label, recommended }) =>
      `  ${id}: ${cleanText(label, 200)}${recommended ? " (recommended)" : ""}`),
  ].join("\n")
}

function previewOf(record: BoardRecord): string {
  const step = stepLabel(record.flow[record.run.pos]) ?? ""
  const last = record.run.last
  const lines = [
    record.title,
    `step: ${step}`,
    `summary: ${cleanText(record.run.pending?.summary ?? last?.summary ?? "", Number.POSITIVE_INFINITY)}`,
  ]
  const evidence = cleanText(last?.evidence)
  if (evidence) lines.push(`evidence: ${evidence}`)
  return lines.join("\n")
}
function refuseNewerFormat(logPath: string, boardDir: string, err: (s: string) => void): boolean {
  const board = Board.openReadOnly(logPath, loadConfig(boardDir))
  try {
    const refusal = board.formatRefusal()
    if (!refusal) return false
    err(`${refusal.code}: ${refusal.message}`)
    return true
  } finally { board.close() }
}

async function gesture(cmd: string, rest: string[], root: string, boardDir: string, out: (s: string) => void, err: (s: string) => void): Promise<number> {
  const logPath = join(boardDir, "log", "events.ndjson")
  if (cmd === "context") return contextGesture(rest, boardDir, out, err)
  if (cmd === "inbox") {
    knownFlags(rest, new Set(["--clear-rejected"]))
    if (rest.includes("--clear-rejected")) {
      const n = clearRejected(boardDir)
      out(`cleared ${n} rejected`)
      return 0
    }
    const listed = listInbox(boardDir)
    out(`waiting: ${listed.waiting.join(" ") || "none"}`)
    out(`applied: ${listed.done.join(" ") || "none"}`)
    out(`rejected: ${listed.rejected.join(" ") || "none"}`)
    return 0
  }
  if (refuseNewerFormat(logPath, boardDir, err)) return 1
  if (cmd === "runner") {
    const sub = rest.find((arg) => !arg.startsWith("-"))
    knownFlags(rest, new Set(["--wait", "--note"]))
    const wait = waitSeconds(rest)
    if (sub === "stop") {
      const { name } = deposit(boardDir, "runner_stop", {})
      return finish(boardDir, name, wait, out, err)
    }
    if (sub === "resume") {
      const role = rest.filter((arg) => !arg.startsWith("-") && arg !== "resume" && arg !== flagValue(rest, "--wait") && arg !== flagValue(rest, "--note"))[0]
      if (!role) throw new InitError("usage", `Usage: openboard runner resume <role>|usage\n\n${HELP}`)
      const { name } = deposit(boardDir, "runner_resume", { role })
      return finish(boardDir, name, wait, out, err)
    }
    throw new InitError("usage", `Usage: openboard runner stop|resume <role>\n\n${HELP}`)
  }
  if (cmd === "signal") {
    const usage = () => new InitError("usage", `Usage: openboard signal --source <name> --signature <text> --title <text> [--body <text>] [--wait <s>]\n\n${HELP}`)
    const flags = new Set(["--source", "--signature", "--title", "--body", "--wait"])
    const values = new Map<string, string>()
    for (let i = 0; i < rest.length; i += 2) {
      const flag = rest[i]!
      const value = rest[i + 1]
      if (!flags.has(flag) || values.has(flag) || value === undefined) throw usage()
      values.set(flag, value)
    }
    const source = values.get("--source")
    const signature = values.get("--signature")
    const title = values.get("--title")
    const body = values.get("--body")
    if (!source?.trim() || !isSignalSignature(signature) || !title?.trim()) throw usage()
    const rawWait = values.get("--wait")
    const wait = waitSeconds(rawWait === undefined ? [] : ["--wait", rawWait])
    const { name } = deposit(boardDir, "signal", { source, signature, title, body })
    return finish(boardDir, name, wait, out, err)
  }
  if (cmd === "link" || cmd === "unlink") {
    knownFlags(rest, new Set(["--replace", "--close", "--wait"]))
    if (cmd === "unlink" && (rest.includes("--replace") || rest.includes("--close")))
      throw new InitError("usage", `Usage: openboard unlink <id> <relation> <target> [--wait <s>]\n\n${HELP}`)
    const wait = waitSeconds(rest)
    const skip = new Set<number>()
    for (let i = 0; i < rest.length; i++) if (rest[i] === "--wait") skip.add(i + 1)
    const positional = rest.filter((arg, i) => !arg.startsWith("-") && !skip.has(i))
    const [id, relation, target] = positional
    if (!id || !relation || !target || positional.length !== 3)
      throw new InitError("usage", `Usage: openboard ${cmd} <id> <relation> <target>${cmd === "link" ? " [--replace] [--close]" : ""} [--wait <s>]\n\n${HELP}`)
    const args: Record<string, unknown> = { id, relation, target }
    if (rest.includes("--replace")) args.replace = true
    if (rest.includes("--close")) args.close = true
    const { name } = deposit(boardDir, cmd, args)
    return finish(boardDir, name, wait, out, err, cmd)
  }
  const wait = waitSeconds(rest)
  if (cmd === "repeat") return repeatGesture(rest, root, boardDir, out, err)
  if (cmd === "file") {
    knownFlags(rest.filter((arg, i) => rest[i - 1] !== "--field" || !arg.includes("=")), new Set(["--kind", "--title", "--body", "--body-file", "--domain", "--workflow", "--cites", "--tag", "--link", "--parent", "--field", "--ref", "--wait", "--every", "--until", "--max-runs", "--budget", "--run-workflow"]))
    const kind = flagValue(rest, "--kind")
    const title = flagValue(rest, "--title")
    if (!kind || !title || kind.startsWith("-") || title.startsWith("-")) throw new InitError("usage", `Usage: openboard file --kind <k> --title "…"\n\n${HELP}`)
    if (rest.includes("--body") && rest.includes("--body-file")) throw new InitError("usage", "Pass --body or --body-file, not both.")
    let body = flagValue(rest, "--body")
    const bodyFile = flagValue(rest, "--body-file")
    if (bodyFile) body = readFileSync(resolve(root, bodyFile), "utf8")
    const links = flagValues(rest, "--link").filter((link) => !link.startsWith("-")).map((link) => {
      const cut = link.indexOf(":")
      if (cut <= 0) throw new InitError("usage", `Link ${link} must be type:ID.`)
      const relation = link.slice(0, cut)
      const target = link.slice(cut + 1)
      let stored: { id: string; type: string; target: string }
      try { stored = resolveRelation(relation, "NEW", target) } catch (e) {
        throw new InitError("usage", (e as Error).message)
      }
      if (stored.id !== "NEW") throw new InitError("usage", `Link ${link} is stored on the other record. File the record, then openboard link.`)
      return { type: stored.type, target: stored.target }
    })
    const parent = flagValue(rest, "--parent")
    if (rest.includes("--parent") && (!parent || parent.startsWith("-"))) throw new InitError("usage", `Missing value for --parent.\n\n${HELP}`)
    if (parent) links.push({ type: "part_of", target: parent })
    const fields = new Map<string, unknown>()
    for (const field of flagValues(rest, "--field")) {
      const cut = field.indexOf("=")
      if (cut <= 0) throw new InitError("usage", "Pass --field key=value with a non-empty key.")
      const key = field.slice(0, cut)
      if (fields.has(key)) throw new InitError("usage", `Duplicate field key ${key}.`)
      const raw = field.slice(cut + 1)
      let value: unknown = raw
      if (key !== "acceptance" && key !== "date") {
        try { value = JSON.parse(raw) } catch {}
      }
      fields.set(key, value)
    }
    const domain = flagValue(rest, "--domain")
    if (rest.includes("--domain") && (!domain || domain.startsWith("-"))) throw new InitError("usage", `Missing value for --domain.\n\n${HELP}`)
    const workflow = flagValue(rest, "--workflow")
    if (rest.includes("--workflow") && (!workflow || workflow.startsWith("-"))) throw new InitError("usage", `Missing value for --workflow.\n\n${HELP}`)
    const refs = flagValues(rest, "--ref")
    if (refs.some((ref) => !ref || ref.startsWith("--"))) throw new InitError("usage", "Pass --ref with a record id.")
    const cites = flagValues(rest, "--cites").filter((id) => id && !id.startsWith("-"))
    const repeat = repeatFlags(rest, boardDir)
    const { name } = deposit(boardDir, "file", {
      kind, title, ...(body !== undefined ? { body } : {}),
      cites,
      tags: flagValues(rest, "--tag").filter((tag) => tag && !tag.startsWith("-")),
      ...(links.length ? { links } : {}),
      ...(fields.size ? { fields: Object.fromEntries(fields) } : {}),
      ...(refs.length ? { refs } : {}),
      ...(domain ? { domain } : {}),
      ...(workflow ? { workflow } : {}),
      ...(repeat ? { repeat } : {}),
    })
    let warning = ""
    if (kind === "task" && !cites.length) {
      try {
        const flow = selectWorkflow(loadConfig(boardDir), { kind, ...(workflow ? { workflow } : {}), ...(domain ? { domain } : {}) }).flow
        warning = bareTaskWarning({ id: nextTaskId(logPath, boardDir), kind, cites, flow }) ?? ""
      } catch { /* an unknown workflow is refused when the item is applied */ }
    }
    return finish(boardDir, name, wait, out, err, cmd, warning)
  }
  if (cmd === "start") {
    knownFlags(rest, new Set(["--wait"]))
    const positional = rest.filter((arg) => !arg.startsWith("-") && arg !== flagValue(rest, "--wait"))
    const role = positional[0]
    if (!role) throw new InitError("usage", `Usage: openboard start <role> [<id>]\n\n${HELP}`)
    const { name } = deposit(boardDir, "start", { role, ...(positional[1] ? { id: positional[1] } : {}) })
    return finish(boardDir, name, wait, out, err, cmd)
  }
  knownFlags(rest, new Set(["--note", "--yes", "--wait"]))
  const positional = rest.filter((arg) => !arg.startsWith("-") && arg !== flagValue(rest, "--note") && arg !== flagValue(rest, "--wait"))
  const id = positional[0]
  if (!id) throw new InitError("usage", `Usage: openboard ${cmd} <id>\n\n${HELP}`)
  const note = flagValue(rest, "--note")
  if (cmd === "cancel" && (!note || !note.trim())) throw new InitError("usage", `cancel needs --note "why". Example: openboard cancel T-14 --note "duplicate of T-8"`)
  if (cmd === "reject" && (!note || !note.trim())) throw new InitError("usage", "reject needs --note.")
  if ((cmd === "approve" || cmd === "reject" || cmd === "cancel") && note && note.length > Board.DECISION_NOTE_MAX)
    throw new InitError("too_large", `A decision note is at most ${Board.DECISION_NOTE_MAX} characters.`, "Shorten the note.")
  if (cmd === "choose") {
    const optionId = positional[1]
    if (!optionId || positional.length !== 2) throw new InitError("usage", "Usage: openboard choose <id> <option-id> [--note …]")
    const board = Board.openReadOnly(logPath, loadConfig(boardDir))
    try {
      const record = board.get(id)
      const choice = choiceOf(record, optionId, note)
      checkChoice(record, choice.action, choice.note)
      const { name } = deposit(boardDir, choice.action, { id, note: choice.note, choice: true }, decisionSeen(record))
      return finish(boardDir, name, wait, out, err, choice.action)
    } finally { board.close() }
  }
  let seen: { phase: string; step: string; pendingHash: string } | undefined
  if (cmd === "approve" || cmd === "reject") {
    const board = Board.openReadOnly(logPath, loadConfig(boardDir))
    try {
      board.sweep()
      const record = board.get(id)
      const preview = previewOf(record)
      if (cmd === "approve" && !await confirmApprove(rest.includes("--yes"), id, preview, out)) {
        err("not approved")
        return 1
      }
      if (cmd === "reject") out(preview)
      seen = { phase: record.run.phase, step: stepLabel(record.flow[record.run.pos]) ?? "", pendingHash: pendingHash(record) }
    } finally { board.close() }
  }
  const { name } = deposit(boardDir, cmd, { id, ...(note !== undefined ? { note } : {}) }, seen)
  return finish(boardDir, name, wait, out, err, cmd)
}
function repeatValue(rest: string[], name: string): string | undefined {
  if (!rest.includes(name)) return
  const value = flagValue(rest, name)
  if (!value || value.startsWith("-")) throw new InitError("usage", `Missing value for ${name}.`, "Pass the value after the flag.")
  return value
}

function repeatFlags(rest: string[], boardDir: string) {
  const every = repeatValue(rest, "--every")
  const until = repeatValue(rest, "--until")
  const maxRuns = repeatValue(rest, "--max-runs")
  const budget = repeatValue(rest, "--budget")
  const runWorkflow = repeatValue(rest, "--run-workflow")
  if (every === undefined && until === undefined && maxRuns === undefined && budget === undefined && runWorkflow === undefined) return
  try {
    const repeat = repeatFromFlags({ every, until, maxRuns, budget, runWorkflow })
    if (repeat.run_workflow) selectWorkflow(loadConfig(boardDir), { kind: "task", workflow: repeat.run_workflow })
    return repeat
  } catch (error) {
    if (error instanceof RepeatError) throw new InitError(error.code, error.message, error.next)
    if (error instanceof BoardError) throw new InitError(error.code, error.message, error.next)
    throw error
  }
}

function contextList(boardDir: string, out: (s: string) => void) {
  const context = readContext(boardDir)
  out(`version: ${contextVersion(boardDir).version}`)
  for (const field of ["pitch", "stage", "focus", "guidance"] as const) {
    const value = context[field]
    if (value) out(`${field}: ${value}`)
  }
  const logPath = join(boardDir, "log", "events.ndjson")
  if (!existsSync(logPath)) return
  const board = Board.openReadOnly(logPath, loadConfig(boardDir))
  try {
    for (const row of suggestionRows(board.events, boardDir)) {
      const who = row.task ? `${row.role}, ${row.task.id}` : row.role
      out(`${row.id} ${row.field}: "${row.from}" -> "${row.to}" (${who}): ${row.reason}`)
    }
  } finally { board.close() }
}

function printDraft(boardDir: string, out: (s: string) => void) {
  const logPath = join(boardDir, "log", "events.ndjson")
  if (!existsSync(logPath)) { out("No context draft."); return }
  const board = Board.openReadOnly(logPath, loadConfig(boardDir))
  try {
    const draft = contextDraftView(board, boardDir)
    if (!draft) { out("No context draft."); return }
    out(`${draft.status} ${draft.id} base ${draft.baseVersion}${draft.stale ? " stale" : ""}`)
    const run = [draft.run.agent, draft.run.model].filter(Boolean).join(" ")
    if (run) out(run)
    for (const [field, row] of Object.entries(draft.fields)) {
      if (!row) continue
      out(`${field}: ${row.value}`)
    }
  } finally { board.close() }
}

async function contextGesture(rest: string[], boardDir: string, out: (s: string) => void, err: (s: string) => void): Promise<number> {
  const usage = `Usage: openboard context [list]\n       openboard context set [--pitch "…"] [--stage Idea|MVP|Live|Maintenance] [--focus "…"] [--guidance "…"] [--wait <s>]\n       openboard context generate [--update] [--wait <s>]\n       openboard context draft\n       openboard context save <draft> --accept f1,f2 [--edit f=value] [--wait <s>]\n       openboard context discard <draft> [--wait <s>]\n       openboard context approve <id> [--wait <s>]\n       openboard context dismiss <id> [--wait <s>]`
  knownFlags(rest, new Set(["--wait", "--pitch", "--stage", "--focus", "--guidance", "--update", "--accept", "--edit"]))
  const wait = rest.includes("--wait") ? waitSeconds(rest) : 10
  const skip = new Set<number>()
  for (let i = 0; i < rest.length; i++) if (["--wait", "--pitch", "--stage", "--focus", "--guidance", "--accept", "--edit"].includes(rest[i]!)) skip.add(i + 1)
  const positional = rest.filter((arg, index) => !arg.startsWith("-") && !skip.has(index))
  const sub = positional[0] ?? "list"
  if ((sub === "list" || positional.length === 0) && positional.length <= 1 && !rest.some((arg) => ["--pitch", "--stage", "--focus", "--guidance", "--update", "--accept", "--edit"].includes(arg))) {
    contextList(boardDir, out)
    return 0
  }
  if (sub === "draft" && positional.length === 1) {
    printDraft(boardDir, out)
    return 0
  }
  if (refuseNewerFormat(join(boardDir, "log", "events.ndjson"), boardDir, err)) return 1
  if (sub === "generate" && positional.length === 1) {
    const parsed = actionFrom({ action: "context_generate", mode: rest.includes("--update") ? "update" : "fill" })
    if ("error" in parsed) throw new InitError(parsed.error, parsed.message ?? "Invalid generate.", "Pass --update to refresh a filled context.")
    try {
      const { name } = deposit(boardDir, "context_generate", parsed.args)
      return finish(boardDir, name, wait, out, err, "file")
    } catch (error) {
      if (error instanceof BoardError) throw new InitError(error.code, error.message, error.next)
      throw error
    }
  }
  if (sub === "save" && positional.length === 2) {
    const draftId = positional[1]!
    const fields: Record<string, { decision: string; value?: string }> = {}
    const accept = flagValue(rest, "--accept")
    if (accept && !accept.startsWith("-")) {
      for (const field of accept.split(",").map((part) => part.trim()).filter(Boolean)) fields[field] = { decision: "accepted" }
    }
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] !== "--edit") continue
      const raw = rest[i + 1]
      if (!raw || raw.startsWith("-") || !raw.includes("=")) throw new InitError("usage", usage, "Pass --edit field=value.")
      const cut = raw.indexOf("=")
      fields[raw.slice(0, cut)] = { decision: "edited", value: raw.slice(cut + 1) }
    }
    const parsed = actionFrom({ action: "context_save", draftId, baseVersion: contextVersion(boardDir).version, fields })
    if ("error" in parsed) throw new InitError(parsed.error, parsed.message ?? "Invalid draft save.", "Accept or edit at least one field.")
    const { name } = deposit(boardDir, "context_save", parsed.args)
    return finish(boardDir, name, wait, out, err, "context-set")
  }
  if (sub === "discard" && positional.length === 2) {
    const parsed = actionFrom({ action: "context_draft_discard", id: positional[1] })
    if ("error" in parsed) throw new InitError(parsed.error, parsed.message ?? "Invalid draft.", "Pass a draft id.")
    const { name } = deposit(boardDir, "context_draft_discard", parsed.args)
    return finish(boardDir, name, wait, out, err, "context-discard")
  }
  if (sub === "set" && positional.length === 1) {
    const args: Record<string, unknown> = {}
    for (const field of ["pitch", "stage", "focus", "guidance"] as const) {
      const flagName = `--${field}`
      if (!rest.includes(flagName)) continue
      const value = flagValue(rest, flagName)
      if (value === undefined || value.startsWith("-")) throw new InitError("usage", usage)
      args[field] = value
    }
    if (!Object.keys(args).length) throw new InitError("usage", usage, "Pass at least one field.")
    const parsed = actionFrom({ action: "context_edit", baseVersion: contextVersion(boardDir).version, fields: args })
    if ("error" in parsed) throw new InitError(parsed.error, parsed.message ?? "Invalid context.", "Check the field limits.")
    const { name } = deposit(boardDir, "context_edit", parsed.args)
    return finish(boardDir, name, wait, out, err, "context-set")
  }
  if ((sub === "approve" || sub === "dismiss") && positional.length === 2) {
    const id = positional[1]!
    if (!/^sg-[0-9a-f]{8}$/.test(id)) throw new InitError("usage", usage, "Pass a suggestion id.")
    const parsed = actionFrom({ action: sub === "approve" ? "context_suggestion_approve" : "context_suggestion_dismiss", id })
    if ("error" in parsed) throw new InitError(parsed.error, parsed.message ?? "Invalid suggestion.", "Pass a suggestion id.")
    const { name } = deposit(boardDir, parsed.action, parsed.args)
    return finish(boardDir, name, wait, out, err, sub === "approve" ? "context-approve" : "context-dismiss")
  }
  throw new InitError("usage", usage)
}

async function repeatGesture(rest: string[], root: string, boardDir: string, out: (s: string) => void, err: (s: string) => void): Promise<number> {
  knownFlags(rest, new Set(["--wait", "--every", "--until", "--max-runs", "--budget", "--run-workflow"]))
  const wait = waitSeconds(rest)
  const skip = new Set<number>()
  for (let i = 0; i < rest.length; i++) if (["--wait", "--every", "--until", "--max-runs", "--budget", "--run-workflow"].includes(rest[i]!)) skip.add(i + 1)
  const positional = rest.filter((arg, index) => !arg.startsWith("-") && !skip.has(index))
  const op = positional[0]
  const id = positional[1]
  if ((op === "pause" || op === "resume" || op === "run") && id && positional.length === 2) {
    const { name } = deposit(boardDir, "repeat", { id, op })
    return finish(boardDir, name, wait, out, err, "repeat")
  }
  if (op === "set" && id && positional.length === 2) {
    const repeat = repeatFlags(rest, boardDir)
    if (!repeat) throw new InitError("usage", "Usage: openboard repeat set <id> [--every <n>h|<n>d] [--until YYYY-MM-DD] [--max-runs N] [--budget <usd>/<day|week|month>] [--run-workflow <name>]", "Pass at least one schedule flag.")
    const { name } = deposit(boardDir, "repeat", { id, op, repeat })
    return finish(boardDir, name, wait, out, err, "repeat")
  }
  throw new InitError("usage", `Usage: openboard repeat pause|resume|run <id> [--wait <s>]\n       openboard repeat set <id> [--every <n>h|<n>d] [--until YYYY-MM-DD] [--max-runs N] [--budget <usd>/<day|week|month>] [--run-workflow <name>]`)
}

const QUEUED_LINE = "queued for the server (not applied yet); openboard inbox shows it"
function linkSentence(boardDir: string, cmd: string, text: string, name: string): string {
  if (text.startsWith("queued ")) return QUEUED_LINE
  let body: { id?: unknown; type?: unknown; target?: unknown; closed?: unknown }
  try { body = JSON.parse(text) } catch { return text }
  let args: Record<string, unknown> = {}
  try {
    const saved = JSON.parse(readFileSync(join(boardDir, "inbox", "done", name), "utf8")) as { args?: Record<string, unknown> }
    if (saved.args && typeof saved.args === "object") args = saved.args
  } catch { /* the stored link is still named */ }
  const relation = typeof args.relation === "string" ? args.relation : typeof body.type === "string" ? body.type : ""
  const id = typeof args.id === "string" ? args.id : typeof body.id === "string" ? body.id : ""
  const target = typeof args.target === "string" ? args.target : typeof body.target === "string" ? body.target : ""
  if (!id || !relation || !target) return text
  let line = `${cmd === "unlink" ? "unlinked" : "linked"} ${id} ${relation} ${target}`
  if (cmd === "link" && typeof body.id === "string" && typeof body.type === "string" && typeof body.target === "string") {
    const stored = `${body.id} ${body.type} ${body.target}`
    if (`${id} ${relation} ${target}` !== stored) line += ` (stored as ${stored})`
  }
  if (typeof body.closed === "string") line += ` and cancelled ${body.closed}`
  return line
}
function contextSentence(cmd: string, text: string): string {
  if (text.startsWith("queued ")) return QUEUED_LINE
  let body: { id?: unknown; outcome?: unknown; saved?: unknown }
  try { body = JSON.parse(text) } catch { return text }
  const id = typeof body.id === "string" ? body.id : ""
  if (cmd === "context-set" && body.saved === true) return "saved context"
  if (cmd === "context-approve" && body.outcome === "approved" && id) return `approved ${id}`
  if (cmd === "context-dismiss" && body.outcome === "dismissed" && id) return `dismissed ${id}`
  if (cmd === "context-discard" && body.outcome === "discarded" && id) return `discarded ${id}`
  return text
}
function repeatSentence(boardDir: string, text: string, name: string): string {
  if (text.startsWith("queued ")) return QUEUED_LINE
  let body: { id?: unknown }
  try { body = JSON.parse(text) } catch { return text }
  let args: Record<string, unknown> = {}
  try {
    const saved = JSON.parse(readFileSync(join(boardDir, "inbox", "done", name), "utf8")) as { args?: Record<string, unknown> }
    if (saved.args && typeof saved.args === "object") args = saved.args
  } catch { /* the stored link is still named */ }
  const id = typeof body.id === "string" ? body.id : ""
  const series = typeof args.id === "string" ? args.id : ""
  if (args.op === "pause" && id) return `paused ${id}`
  if (args.op === "resume" && id) return `resumed ${id}`
  if (args.op === "set" && id) return `changed the schedule of ${id}`
  if (args.op === "run" && id && series) return `filed ${id} as the next run of ${series}`
  return text
}
function decisionText(boardDir: string, cmd: string, text: string, name = ""): string {
  if (cmd === "link" || cmd === "unlink") return linkSentence(boardDir, cmd, text, name)
  if (cmd === "repeat") return repeatSentence(boardDir, text, name)
  if (cmd === "context-set" || cmd === "context-approve" || cmd === "context-dismiss" || cmd === "context-discard") return contextSentence(cmd, text)
  if (cmd !== "approve" && cmd !== "reject" && cmd !== "requeue" && cmd !== "cancel" && cmd !== "file") return text
  if (text.startsWith("queued ")) return QUEUED_LINE
  let body: { id?: unknown; phase?: unknown; step?: unknown; already?: unknown; kind?: unknown; title?: unknown }
  try { body = JSON.parse(text) } catch { return text }
  if (body.already === true && typeof body.phase !== "string" && name) {
    const stored = storedDecision(boardDir, name)
    if (stored) body = { ...stored, ...body }
  }
  const id = typeof body.id === "string" ? body.id : ""
  if (!id) return text
  let phase = typeof body.phase === "string" ? body.phase : ""
  let step = typeof body.step === "string" ? body.step : ""
  let filed = ""
  if (cmd === "file" && typeof body.kind === "string" && typeof body.title === "string")
    filed = `${body.kind} “${logText(body.title, typeof body.title === "string" ? body.title.length : 60)}”`
  if (typeof body.phase !== "string") {
    try {
      const board = Board.openReadOnly(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
      try {
        const record = board.get(id)
        filed = `${record.kind} “${logText(record.title, record.title.length)}”`
        phase = record.run.phase
        step = record.run.phase === "done" || record.run.pos >= record.flow.length ? "done" : (stepLabel(record.flow[record.run.pos]) ?? "")
      } finally { board.close() }
    } catch { /* the id is still named */ }
  }
  const warning = typeof (body as { warning?: unknown }).warning === "string" ? `\n${(body as { warning: string }).warning}` : ""
  let filedMark = step ? ` · next ${step} (${phase})` : ""
  if (cmd === "file" && id) {
    try {
      const board = Board.openReadOnly(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
      try { if (board.get(id).repeat) filedMark = " · series" } finally { board.close() }
    } catch { /* the id is still named */ }
  }
  if (cmd === "file") return `filed ${id}${filed ? ` · ${filed}` : ""}${filedMark}${warning}`
  if (cmd === "approve") return `approved ${id} · now ${step || phase} (${phase})`
  if (cmd === "reject") return `rejected ${id} · back to ${phase}${step ? ` (${step})` : ""}`
  if (cmd === "cancel") return `cancelled ${id}`
  return step ? `requeued ${id} · ${step} (${phase})` : `requeued ${id}`
}
function storedDecision(boardDir: string, name: string): { id?: unknown; phase?: unknown; step?: unknown } | undefined {
  let itemId = ""
  try {
    const saved = JSON.parse(readFileSync(join(boardDir, "inbox", "done", name), "utf8")) as { id?: unknown }
    if (typeof saved.id === "string") itemId = saved.id
  } catch { return }
  if (!itemId) return
  const board = Board.openReadOnly(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
  try {
    const pos = new Map<string, number>()
    let applied: { id?: unknown; phase?: unknown; step?: unknown } | undefined
    let effect: { id?: unknown; phase?: unknown; step?: unknown } | undefined
    for (const event of board.events) {
      const data = event.data
      const id = typeof data.id === "string" ? data.id : undefined
      if (event.type === "filed" && id) pos.set(id, 0)
      if (id && typeof data.pos === "number") pos.set(id, data.pos)
      const result = data.result
      if (event.type === "inbox_applied" && data.item === itemId && result && typeof result === "object")
        applied = result as { id?: unknown; phase?: unknown; step?: unknown }
      if (data.item !== itemId || !id || (event.type !== "held" && event.type !== "advanced" && event.type !== "requeued")) continue
      const phase = typeof data.phase === "string" ? data.phase : event.type === "requeued" ? "queued" : ""
      if (!phase) continue
      const at = pos.get(id) ?? 0
      let step = ""
      try {
        const record = board.get(id)
        step = phase === "done" || at >= record.flow.length ? "done" : (stepLabel(record.flow[at]) ?? "")
      } catch { /* the id is still named */ }
      effect = { id, phase, step }
    }
    return applied ?? effect
  } finally { board.close() }
}
function nextTaskId(logPath: string, boardDir: string): string {
  try {
    const board = Board.openReadOnly(logPath, loadConfig(boardDir))
    try { return `T-${board.records().filter((record) => record.kind === "task").length + 1}` } finally { board.close() }
  } catch { return "T-1" }
}
async function finish(boardDir: string, name: string, wait: number, out: (s: string) => void, err: (s: string) => void, cmd = "", warning = ""): Promise<number> {
  const result = await waitForItem(boardDir, name, wait)
  const decision = cmd === "approve" || cmd === "reject" || cmd === "requeue" || cmd === "cancel"
  if (decision && result.text.startsWith("timed out waiting for ")) {
    out(QUEUED_LINE)
    return 0
  }
  const queued = result.code === 2 || result.text.startsWith("queued ")
  const suffix = queued && warning ? `\n${warning}` : ""
  if (result.code === 2) err(NO_SERVER + suffix)
  else if (result.code === 0) out(decisionText(boardDir, cmd, result.text, name) + suffix)
  else err(result.text)
  return result.code
}
function selfHostRunner(board: string): string | undefined {
  const cli = fileURLToPath(import.meta.url)
  let boardReal = resolve(board)
  let cliReal = resolve(cli)
  try { boardReal = realpathSync(board) } catch { /* the checkout path is missing */ }
  try { cliReal = realpathSync(cli) } catch { /* the CLI path is missing */ }
  if (cliReal === boardReal || cliReal.startsWith(boardReal + sep)) return cliReal
}

async function doctor(root: string, out: (s: string) => void): Promise<number> {
  let failed = 0
  const line = (level: "ok" | "warn" | "FAIL" | "info", name: string, detail: string) => {
    if (level === "FAIL") failed++
    out(`${level.padEnd(4)}  ${name}: ${detail}`)
  }
  const [maj = 0, min = 0] = process.versions.node.split(".").map(Number)
  maj > 22 || (maj === 22 && min >= 18) ? line("ok", "node", `v${process.versions.node}`) : line("FAIL", "node", `v${process.versions.node}, OpenBoard needs >= 22.18`)
  const nodePath = nodeOnPathDecision({
    path: process.env.PATH ?? "",
    execPath: process.execPath,
    envNodeOk: spawnSync("env", ["node", "--version"], { encoding: "utf8", env: process.env }).status === 0,
  })
  line(nodePath.level, "node on PATH", nodePath.detail)
  { const b = doctorBuild(here("..")); line(b.level, "build", b.detail) }
  const runnerFrom = selfHostRunner(root)
  if (runnerFrom) line("warn", "self-hosting", `runner from ${runnerFrom}`)
  if (devPluginEntry(root)) line("warn", "plugin", `.opencode/plugins/board.ts ${devPluginWarning(version)}`)
  if (devTreeEdits(root)) line("warn", "plugin", DEV_TREE_EDITS)

  let sandboxOpts: { network: "allow" | "deny"; env_allow: string[] } = { network: "allow", env_allow: [] }
  try { const loaded = loadConfig(join(root, ".board")).sandbox; sandboxOpts = { network: loaded.network, env_allow: loaded.env_allow } } catch { /* the sandbox-reads line reports a missing config */ }
  const sandboxState = sandboxStatus(sandboxOpts)
  const net = sandboxOpts.network === "deny" ? ", network denied" : ""
  if (sandboxState === "off") line("warn", "sandbox", "disabled by OPENBOARD_UNSAFE_NO_SANDBOX=1; agent shells run unconfined")
  else if (process.platform === "linux") {
    if (sandboxState === "on") line("ok", "sandbox", `bubblewrap (bwrap) works${net}`)
    else line("FAIL", "sandbox", "bubblewrap (bwrap) is missing or not usable; claims and agent shell commands would be refused")
  } else if (process.platform === "darwin") {
    if (sandboxState === "on") line("ok", "sandbox", `macOS Seatbelt (sandbox-exec) works${net}`)
    else {
      const probe = spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"], { encoding: "utf8" })
      if (`${probe.stderr ?? ""}`.includes("sandbox_apply")) line("warn", "sandbox", "already confined; nested sandbox-exec is refused")
      else line("FAIL", "sandbox", "sandbox-exec is not usable")
    }
  } else line("FAIL", "sandbox", `${process.platform}: no sandbox is built`)
  if (sandboxOpts.env_allow.includes("*")) line("warn", "sandbox env", "env_allow * keeps every variable except OPENCODE*")
  else line("ok", "sandbox env", `allowlist${sandboxOpts.env_allow.length ? ` plus ${sandboxOpts.env_allow.join(", ")}` : ""}`)
  line(sandboxState === "on" ? "ok" : "warn", "read tools", readConfinementLine(sandboxState, root, readToolAllow()))

  try {
    const cfg = loadConfig(join(root, ".board"))
    const plan = readDenies(process.env, cfg.sandbox?.deny_read ?? [], cfg.sandbox?.allow_read ?? [])
    const applied = sandboxReadsCheck(plan.active)
    if (plan.removed.length) line("warn", "sandbox reads", `allow_read removes ${plan.removed.join(", ")}`)
    else if (applied === "ok") line("ok", "sandbox reads", `${plan.active.length} credential paths hidden`)
    else if (applied === "not verified") line("warn", "sandbox reads", "not verified")
    else if (applied === "empty") line("warn", "sandbox reads", "credential read list is empty")
    else line("warn", "sandbox reads", "credential paths are missing from the generated sandbox arguments")
  } catch { line("warn", "sandbox reads", "config could not be read") }
  line("warn", "shell prompt", "an always reply is saved for the sandbox wrapper, not for the command the agent wrote, so it can allow every shell")
  if (process.platform === "darwin" && processStart(process.pid) === "unknown")
    line("warn", "lock", "process start time unavailable (ps denied); lock identity is pid only, which is weaker if a pid is reused")

  try {
    const cfg = loadConfig(join(root, ".board"))
    const runner = cfg.runner
    if (!cfg.approvals.delegate.length) line("ok", "approvals", "every gate needs the owner")
    else line("ok", "approvals", `policy (${cfg.approvals.delegate.length} kinds delegated, keep rules ${cfg.approvals.keep.length})`)
    if (runner.unknownKeys?.length)
      line("warn", "runner", `unknown keys ${logText(runner.unknownKeys.join(", "))} ignored. The runner refuses this config. Correct runner in .board/config.yaml.`)
    else if (runner.error) line("warn", "runner", `invalid: ${runner.error}`)
    else if (process.env.OPENBOARD_RUNNER === "0") line("warn", "runner", "disabled by OPENBOARD_RUNNER=0")
    else if (!runner.enabled) line("ok", "runner", "disabled in config (runner.enabled: false)")
    else line("ok", "runner", `enabled (limits: ${runner.max_concurrent} concurrent, ${runner.max_per_role} per role, ${runner.max_sessions_per_day} per UTC day). Class defaults apply unless a global or per-role limit is written. OPENBOARD_RUNNER=1 is ignored; OPENBOARD_RUNNER=0 stops it`)
    for (const [key, isGlobal] of [
      ["max_steps_per_session", runner.global_steps],
      ["idle_stop_seconds", runner.global_idle],
    ] as const) {
      const classes = runner.configured_limit_classes?.[key]
      if (!isGlobal || !classes) continue
      const legacy = runner[key] === LEGACY_RUNNER_LIMITS[key]
      const hint = legacy ? ". openboard doctor --fix removes it" : ""
      if (classes.length)
        line("warn", "runner limits", `runner.${key}: ${runner[key]} overrides runner.limits for ${classes.join(", ")}. Remove runner.${key} to use runner.limits${hint}`)
      else if (legacy)
        line("warn", "runner limits", `runner.${key}: ${runner[key]} overrides class defaults. Remove runner.${key} to use runner.limits${hint}`)
    }
    if (runner.require_configured_model !== false) {
      const roles = Object.keys(cfg.roles).filter((role) => role !== "owner" && cfg.roles[role]?.mode !== "interactive")
      for (const [role, model] of Object.entries(readAgentModels(root, roles))) {
        if (!model) line("warn", "models", logText(`role ${role} has no configured model; the model check reports unknown if no model is available. Set model: in .opencode/agents/${role}.md or runner.require_configured_model: false`))
      }
    }
    const incidentAfter = runner.signals?.incident_after
    const sources = runner.signals?.sources ?? []
    const threshold = incidentAfter ? `runner failures file an incident after ${incidentAfter}` : "off"
    line("ok", "signals", `${threshold} (external sources${sources.length ? `: ${sources.join(", ")}` : " off"})`)
    if ((incidentAfter || sources.length) && !Object.values(cfg.domains).some((domain) => domain.owns?.includes("incident")))
      line("warn", "signals", "no installed domain owns incident")
    if (!runner.error && runner.enabled) {
      for (const [name, role] of Object.entries(cfg.roles)) {
        if (role.class === "executor" && role.isolation === "worktree")
          line("ok", "runner limits", `${name}: isolation worktree, cap ${runner.max_per_role}`)
        else if (role.class === "executor" && runner.max_per_role > 1)
          line("warn", "runner limits", `${name}: limited to 1 session (it edits the working tree)`)
      }
      const steps = new Set<string>()
      for (const workflow of Object.values(cfg.workflows))
        for (const entry of workflow.flow) if ("step" in entry) steps.add(entry.step)
      if (runner.triggers.length && process.env.OPENBOARD_RUNNER !== "0") {
        const entries = runner.triggers.map((trigger) => Object.entries(trigger).map(([key, value]) => `${key}: ${value}`).join(", "))
        const hint = isLegacyRunnerTrigger(runner.triggers) ? ". openboard doctor --fix removes it" : ""
        line("warn", "runner", `runner.triggers [${entries.map((entry) => `{${entry}}`).join(", ")}]: only matching eligible records start automatically and others wait. To start every eligible record, remove runner.triggers${hint}`)
      }
      for (const trigger of runner.triggers) {
        if (trigger.step && !steps.has(trigger.step))
          line("warn", "runner", `trigger matches no workflow step (${trigger.step})`)
      }
    }
  } catch (e) { line("FAIL", "config", e instanceof Error ? e.message : String(e)) }

  const context = contextProblems(join(root, ".board"))
  if (context.length) line("warn", "context", context.join("; "))

  try {
    const tracked = execFileSync("git", ["ls-files", "--", ".board/runner.stop", ".board/log/.lock", ".board/inbox"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
    for (const file of tracked.split("\n").filter(Boolean))
      line("warn", "gitignore", `${file} is tracked; git rm --cached ${file}`)
  } catch { /* not a git checkout, or git is missing */ }
  try {
    const path = join(root, ".gitignore")
    const stat = lstatSync(path, { throwIfNoEntry: false })
    const ignore = !stat || stat.isFile() ? (stat ? readFileSync(path, "utf8") : "") : undefined
    if (ignore === undefined) line("warn", "gitignore", ".gitignore is not a regular file. Add the runtime entries by hand.")
    else {
      const missing = missingIgnoreLines(ignore, journalCommit(root))
      if (missing.length) line("warn", "gitignore", `missing ${missing.join(", ")}; run openboard doctor --fix`)
      else line("ok", "gitignore", "board runtime files ignored")
    }
  } catch { line("warn", "gitignore", "could not read .gitignore") }
  for (const path of RUNTIME_DIRS) {
    const stat = statSync(join(root, path), { throwIfNoEntry: false })
    if (!stat && !lstatSync(join(root, path), { throwIfNoEntry: false })) line("warn", "runtime", `${path} missing; run openboard doctor --fix`)
    else if (!stat?.isDirectory()) line("warn", "runtime", `${path} must be a directory; move the existing file, then run openboard doctor --fix`)
  }
  const stop = runnerStop(join(root, ".board"))
  if (stop === "manual") line("warn", "runner", "manual stop: remove .board/runner.stop to start the runner")

  const ocDirs = opencodeDirs(process.env)
  const missingOc = ocDirs.filter((d) => !existsSync(d))
  if (missingOc.length === ocDirs.length) line("ok", "protected", `${missingOc.join(", ")} created at first start`)
  else for (const d of missingOc) line("warn", "protected", `${d} does not exist yet; opencode creates it on first start and the plugin then protects it`)

  const oc = onPath("opencode", process.env)
  if (!oc) line("warn", "opencode", "not found on PATH")
  else {
    const env = doctorOpencodeEnv(process.env)
    try {
      const raw = execFileSync(oc, ["--version"], { timeout: 5000, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n")[0] ?? ""
      const found = /(\d+\.\d+\.\d+)/.exec(raw)?.[1]
      if (!found) line("warn", "opencode", `${raw} (version not read)`)
      else if ((VERIFIED_OPENCODE as readonly string[]).includes(found)) line("ok", "opencode", found)
      else line("warn", "opencode", `version ${raw.includes("v" + found) ? "v" + found : found} not verified`)
    }
    catch { line("warn", "opencode", "found, but `--version` did not answer") }
  }

  const tuiDetail = tuiPluginStatus(here("../dist/tui.js"), join(ocDirs[0]!, "openboard", "tui.js"))
  line(tuiDetail === "installed" ? "ok" : "warn", "tui plugin", tuiDetail)
  const desktopDetail = desktopPluginStatus(join(ocDirs[0]!, "openboard", "gui.js"))
  line(desktopDetail.startsWith("installed") ? "ok" : "warn", "desktop plugin", desktopDetail)

  const files = checkInstall(root)
  if (!files) line("FAIL", "install", "no .board/install.json here; run `openboard init`")
  else {
    let plugin: Buffer | undefined
    try { plugin = readFileSync(here("../dist/plugin.js")) } catch { /* missing bundle */ }
    const drift = plugin ? pluginDrift(root, { version, plugin }) : undefined
    if (drift) line("FAIL", "install", `plugin drift: project ${drift.installed}, CLI ${drift.current} (${drift.reason}); run openboard doctor --fix`)
    const expectedEdit = (path: string) => path === ".board/config.yaml" || path.startsWith(".opencode/agents/")
    const issues = files.filter((f) => f.state !== "ok" && !(f.state === "modified" && expectedEdit(f.path)))
    for (const f of issues) {
      const critical = f.state === "missing" || f.path === PLUGIN_PATH
      const driftHint = critical && f.path === PLUGIN_PATH ? "; run openboard doctor --fix" : ""
      line(critical ? "FAIL" : "warn", "install", `${f.path} is ${f.state}${f.state === "modified" && !critical ? " (yours; kept on upgrade)" : ""}${driftHint}`)
    }
    if (!drift && issues.length === 0) line("ok", "install", `${files.length} files match install.json`)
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
    const installed = new Set<string>()
    for (const { name } of installedDomains(root)) {
      const canonical = canonicalDomain(name)
      installed.add(canonical)
      if (canonical !== name) line("warn", "domains", `${name} is now ${canonical}; run openboard doctor --fix`)
    }
    const files = [...unique.values()]
    for (const f of files) {
      if (f.state === "missing") line("FAIL", "domains", `${f.path} is missing`)
      else if (f.state === "modified") line("warn", "domains", `${f.path} is modified (yours; kept on upgrade)`)
    }
    if (files.every((f) => f.state === "ok")) line("ok", "domains", `${files.length} files match installed.json`)
    const missing = availableDomains(here("../templates"))
      .filter(({ name, content }) => content === "full" && name !== "general" && !installed.has(name))
      .map(({ name }) => name).sort()
    if (!installed.has("general")) line("FAIL", "domains", "general is not installed. Run openboard doctor --fix")
    if (missing.length) line("ok", "domains", `available, not installed: ${missing.join(", ")}. Install: ${missing.map((name) => `openboard domain install ${name}`).join(", ")}`)
  }
  try {
    const cfg = loadConfig(join(root, ".board"))
    for (const warning of cfg.warnings ?? []) line("warn", "roles", warning)
    try { ownershipMap(Object.values(cfg.domains)) }
    catch (e) { line("FAIL", "owns", e instanceof Error ? e.message : String(e)) }
    if (existsSync(join(root, ".board/config.yaml"))) {
      const embedded = embeddedPmRoles(readFileSync(join(root, ".board/config.yaml"), "utf8"))
      if (embedded.length)
        line("warn", "roles", `config.yaml still embeds ${embedded.join(", ")}; run openboard doctor --fix to move them into the projects domain`)
    }
  } catch { /* config already reported */ }

  const logDir = join(root, ".board", "log")
  const writer = readLock(logDir)
  let retry = 5
  try { retry = loadConfig(join(root, ".board")).lockRetrySeconds } catch { /* config is already reported above */ }
  if (writer) {
    const command = processCommand(writer.pid)
    const foreign = foreignOpencodeHold(join(root, ".board"), writer, process.env)
    line("warn", "lock", foreign ? `${foreign} Takeover every ${retry} s.` : `held by live pid ${writer.pid}${command ? ` (${command})` : ""}, started ${formatProcessStart(writer.start)}; takeover every ${retry} s`)
  } else line("ok", "lock", `free; takeover every ${retry} s`)
  const v = EventLog.verify(join(logDir, "events.ndjson"))
  if (!v.ok) line("FAIL", "journal", `hash chain broken at line ${v.line}. See docs/OPERATING.md (journal corrompu).`)
  else line(v.tornBytes ? "warn" : "ok", "journal", `${v.events} events${v.tornBytes ? `, last line torn (${v.tornBytes} bytes); dropped at the next server start` : ", hash chain intact"}`)

  line("ok", "board root", root)
  try {
    const board = Board.openReadOnly(join(root, ".board/log/events.ndjson"), loadConfig(join(root, ".board")))
    const newer = board.formatRefusal()
    if (newer) line("FAIL", "board format", newer.message)
    if (stop === "breaker") {
      const breaker = board.runner.breaker
      const role = breaker.tripped?.role || breaker.last?.role || "<role>"
      const when = breaker.tripped?.day === new Date().toISOString().slice(0, 10) ? "breaker tripped today" : "breaker stop file remains"
      line("warn", "runner", logText(`${when} (.board/runner.stop); openboard runner resume ${role}`))
    }
    for (const [role, suspension] of Object.entries(board.runner.suspended))
      line("warn", "runner", logText(`${role} suspended until ${localTime(suspension.until, true)} (${suspension.cause?.kind ?? "unknown"}); openboard runner resume ${role}`))
    const trees = board.worktreeList()
    const pending = board.pendingHandoffs()
    for (const warning of hierarchyWarnings(board.records())) line("warn", "hierarchy", warning)
    for (const p of pending) line("warn", "handoff", `${p.id} → ${p.to} pending`)
    if (!pending.length) line("ok", "handoff", "none pending")
    board.close()
    const missing = trees.filter((t) => !existsSync(t.path))
    line(missing.length ? "warn" : "ok", "worktrees", trees.length ? trees.map((t) => `${t.id}${existsSync(t.path) ? "" : " missing"}`).join(", ") : "none")
    for (const tree of missing) line("warn", "worktrees", `${tree.id} is recorded but not on disk`)
    const principalLog = join(root, ".board/log/events.ndjson")
    let principalMtime = 0
    try { principalMtime = statSync(principalLog).mtimeMs } catch { /* empty journal */ }
    const seen = new Set(trees.map((tree) => { try { return realpathSync(tree.path) } catch { return resolve(tree.path) } }))
    const extras: { id: string; path: string }[] = []
    const listed = gitRead(root, ["worktree", "list", "--porcelain"])
    if (listed.status === 0) {
      let path = ""
      let branch = ""
      const flush = () => {
        if (!path) return
        let real = path
        try { real = realpathSync(path) } catch { /* keep */ }
        const principal = (() => { try { return realpathSync(root) } catch { return resolve(root) } })()
        if (real !== principal && !seen.has(real)) extras.push({ id: branch.replace(/^refs\/heads\//, "") || basename(path), path })
        path = ""
        branch = ""
      }
      for (const row of listed.stdout.split("\n")) {
        if (row.startsWith("worktree ")) { flush(); path = row.slice("worktree ".length) }
        else if (row.startsWith("branch ")) branch = row.slice("branch ".length)
      }
      flush()
    }
    const warnCopy = (id: string, treePath: string, link: boolean) => {
      if (!existsSync(treePath)) return
      const boardDir = join(treePath, ".board")
      if (existsSync(boardDir)) {
        const copy = join(boardDir, "log", "events.ndjson")
        if (existsSync(copy)) {
          let newer = false
          try { newer = statSync(copy).mtimeMs > principalMtime } catch { newer = true }
          line("warn", "worktrees", newer ? `${id} has a .board/log newer than the main journal` : `${id} has a .board/log that is not the main journal`)
        } else line("warn", "worktrees", `${id} has a .board that is not the main journal`)
      }
      if (link && !opencodeLinkOk(root, treePath)) line("warn", "worktrees", `${id} .opencode is not a link to the main checkout`)
    }
    for (const tree of trees) warnCopy(tree.id, tree.path, true)
    for (const tree of extras) warnCopy(tree.id, tree.path, false)
  } catch { line("ok", "worktrees", "none") }
  try {
    const listed = gitRead(root, ["ls-files", "--", ".board/log/events.ndjson"])
    const commit = journalCommit(root)
    const tracked = listed.status === 0 && !!listed.stdout.trim()
    const present = existsSync(join(root, ".board", "log", "events.ndjson"))
    if (listed.status !== 0) line("warn", "journal tracked by git", "git could not list .board/log/events.ndjson")
    else if (tracked && commit) line("ok", "journal tracked by git", "events.ndjson is tracked")
    else if (tracked) line("warn", "journal tracked by git", "events.ndjson is tracked; run git rm --cached .board/log/events.ndjson to stop committing it, or set journal.commit: true")
    else if (!present) line("ok", "journal tracked by git", "no journal yet")
    else if (commit) {
      if (gitRead(root, ["check-ignore", "-q", "--", ".board/log/events.ndjson"]).status === 0) line("warn", "journal tracked by git", "journal.commit is on but git ignores events.ndjson; remove the .board/log/ line from .gitignore")
      else line("warn", "journal tracked by git", "events.ndjson is not tracked; commit .board/log/events.ndjson to keep the board history")
    } else if (gitRead(root, ["check-ignore", "-q", "--", ".board/log/events.ndjson"]).status !== 0) line("warn", "journal tracked by git", "events.ndjson can be staged; it should stay local. Run openboard doctor --fix")
    else line("ok", "journal tracked by git", "events.ndjson stays local; keep history with openboard backup")
  } catch { line("warn", "journal tracked by git", "git could not list .board/log/events.ndjson") }
  try {
    const audit = auditGit(root)
    if (audit?.length === 0) line("ok", "git audit", "shared files can be committed and local files stay out of git")
    const groups = new Map<string, string[]>()
    for (const row of audit ?? []) groups.set(row.problem === "shared_ignored" ? `shared:${row.rule}` : "local", [...(groups.get(row.problem === "shared_ignored" ? `shared:${row.rule}` : "local") ?? []), row.path])
    for (const [key, paths] of [...groups].slice(0, 6)) {
      const more = paths.length > 1 ? ` and ${paths.length - 1} more` : ""
      const rule = key.slice(7)
      const source = rule.slice(0, rule.lastIndexOf(":"))
      const repair = source === ".gitignore" ? "run openboard doctor --fix" : `remove the rule from ${source}`
      line("warn", "git audit", logText(key === "local"
        ? `local path ${paths[0]}${more} is tracked; run git rm --cached on ${paths.length > 1 ? "them" : "it"}`
        : `shared path ${paths[0]}${more} ${paths.length > 1 ? "are" : "is"} ignored by ${rule}; ${repair}`))
    }
  } catch { line("warn", "git audit", "git could not list the shared and local paths") }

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
  const installedFlow = join(root, ".board/workflows/spec-change.yaml")
  const templateDir = here("../templates/domains/engineering/workflows")
  const templateFlow = join(templateDir, "spec-change.yaml")
  if (existsSync(join(root, ".board/domains/engineering.yaml")) && existsSync(templateDir)) {
    for (const file of readdirSync(templateDir).filter((name) => name.endsWith(".yaml"))) {
      if (existsSync(join(root, ".board/workflows", file))) continue
      const name = file.slice(0, -5)
      line("warn", "workflow", `workflow ${name} is missing from .board/workflows. Run \`openboard domain install engineering --force\``)
    }
  }
  if (existsSync(installedFlow) && existsSync(templateFlow)
    && splitsTasks(readFileSync(templateFlow, "utf8"))
    && !splitsTasks(readFileSync(installedFlow, "utf8")))
    line("warn", "workflow", "workflow spec-change older than the template. Run `openboard domain install engineering --force`")
  try {
    const planner = loadConfig(join(root, ".board")).roles.planner
    if (planner && !planner.writes.includes("task")
      && [installedFlow, templateFlow].some((f) => existsSync(f) && splitsTasks(readFileSync(f, "utf8"))))
      line("warn", "roles", "planner cannot write task records, so planner.split_tasks cannot file tasks. Add `task` to roles.planner.writes in .board/config.yaml")
  } catch {}

  const providers = providerLine(root, process.env)
  line(providers.level, "providers", providers.detail)
  let roleNames: string[] = []
  try { roleNames = Object.keys(loadConfig(join(root, ".board")).roles) } catch {}
  const stored = readStoredCredentials(root, process.env, referencedProviders(root, roleNames))
  for (const row of await authReports(stored)) line(row.level, "auth", row.detail)
  const modelsBin = process.env.OPENBOARD_OPENCODE_BIN || onPath("opencode", process.env)
  let modelCheck = true
  try { modelCheck = loadConfig(join(root, ".board")).runner.require_configured_model !== false } catch { /* an unreadable config still reports the catalog */ }
  if (modelsBin && modelCheck) {
    const agents = readdirNames(join(root, ".opencode", "agents")).filter((file) => file.endsWith(".md")).map((file) => file.slice(0, -3))
    const modelEnv = doctorOpencodeEnv(process.env)
    const modelBin = process.env.OPENBOARD_OPENCODE_BIN || resolve(modelsBin)
    for (const problem of missingModels(root, readAgentModels(root, agents), modelBin, modelEnv)) line("warn", "models", logText(problem))
    const warned = providers.catalogTried ? credentialWarnings(readAgentModels(root, agents), providers.catalog) : credentialWarnings(readAgentModels(root, agents), readCredentialIndex(modelBin, modelEnv))
    for (const problem of warned) line("warn", "credentials", logText(problem))
  }
  try {
    const board = Board.openReadOnly(join(root, ".board/log/events.ndjson"), loadConfig(join(root, ".board")))
    const agents = readdirNames(join(root, ".opencode", "agents")).filter((file) => file.endsWith(".md")).map((file) => file.slice(0, -3))
    const roles = Object.entries(readAgentModels(root, agents)).map(([role, model]) => ({ role, model }))
    for (const text of providerGuidance(roles, board.events, providers.names, process.env)) {
      const warn = text.includes("credentials missing") || text.includes("last failure")
      line(warn ? "warn" : "ok", "guidance", text)
    }
    board.close()
  } catch { /* an unreadable journal skips guidance */ }
  return failed ? 1 : 0
}

function providerPresent(provider: string, names: Set<string>, env: NodeJS.ProcessEnv): boolean {
  return credentialState(provider, names, env) === "present"
}

export function providerLine(root: string, env: NodeJS.ProcessEnv): { level: "ok" | "warn"; detail: string; names?: Set<string>; catalog?: CredentialIndex; catalogTried: boolean } {
  const note = "presence only, validity and quota are not checked"
  const agents = readdirNames(join(root, ".opencode", "agents"))
    .filter((file) => file.endsWith(".md"))
    .map((file) => file.slice(0, -3))
  const models = Object.entries(readAgentModels(root, agents)).filter(([, model]) => model !== undefined)
  if (models.length === 0) return { level: "ok", detail: `no agent model to check (${note})`, catalogTried: false }
  // OpenCode loads project plugins during auth listing. A plugin can write to the board.
  const found = resolveAuthProviders(env)
  if (!found.names) return { level: "warn", detail: "unknown (credentials are not in auth.json)", catalog: found.catalog, catalogTried: found.tried }
  const rows = models.map(([agent, model]) => {
    const provider = model!.split("/")[0]!
    return { agent, provider, present: providerPresent(provider, found.names!, env) }
  })
  const parts = rows.map((row) => `${row.agent} ${row.provider} ${row.present ? "present" : "absent"}`)
  return { level: rows.some((row) => !row.present) ? "warn" : "ok", detail: `${parts.join(", ")} (${note})`, names: found.names, catalog: found.catalog, catalogTried: found.tried }
}

function readdirNames(dir: string): string[] {
  try { return readdirSync(dir).sort() } catch { return [] }
}
