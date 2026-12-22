import { interruptActivity } from "./activity.ts"
import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import { createServer } from "node:net"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"
import { configuredAgentNames, readAgentModels } from "./agent-models.ts"
import { authWarningLines } from "./auth-check.ts"
import { missingCredentials } from "./credentials.ts"
import { missingModels } from "./models.ts"
import { loadConfig } from "./config.ts"
import { Board } from "./store.ts"
import { canonicalDomain } from "./domain-alias.ts"
import { installDomain, installedDomains, listDomains } from "./domain.ts"
import { processCommand, readLock } from "./lock.ts"
import { pairingSandboxError } from "./web/remote/plugin-sandbox.ts"
import { runnerAvailability } from "./runner.ts"
import { sandboxStatus } from "./sandbox.ts"
import { clearServeRecord, foreignOpencodeHold, reapOrphanedServe, writeServeRecord } from "./stop.ts"
import { waitingLine } from "./status.ts"
import { logText } from "./tail.ts"
import { startUpLog, upLine, type UpLogLevel } from "./up-log.ts"
import { startWeb, type WebHandle } from "./web/server.ts"
import { listenStable, upEndpoint } from "./up-state/endpoint.ts"

export type UpWebOptions = {
  host: string
  port?: number
  allowLan: boolean
  tokenFile?: string
  write: boolean
  socketPath?: string
}

export function opencodeServeEnv(base: NodeJS.ProcessEnv, password: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, OPENCODE_SERVER_PASSWORD: password }
  delete env.OPENBOARD_PROXY_TOKEN
  return env
}

export function runOpencodeReload(env: NodeJS.ProcessEnv = process.env, timeoutMs = 3000): boolean {
  const bin = env.OPENBOARD_OPENCODE_BIN || "opencode"
  try {
    const result = spawnSync(bin, ["reload"], { timeout: timeoutMs, env, stdio: "ignore" })
    return !result.error && result.status === 0
  } catch { return false }
}

export type UpOptions = UpWebOptions & {
  root: string
  logDir: string
  logLevel?: UpLogLevel
  logPinned?: boolean
  noOpencode?: boolean
  opencodePort?: number
  out: (s: string) => void
  err: (s: string) => void
  warn?: (line: string) => void
  version?: string
  plugin?: Buffer
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      server.close((e) => e ? reject(e) : resolve(port))
    })
  })
}

function basicAuth(password: string): string {
  return `Basic ${Buffer.from(`opencode:${password}`, "utf8").toString("base64")}`
}

async function warm(root: string, port: number, password: string): Promise<void> {
  const dir = encodeURIComponent(root)
  try {
    await fetch(`http://127.0.0.1:${port}/api/location?location[directory]=${dir}`, {
      headers: {
        "x-opencode-directory": root,
        Authorization: basicAuth(password),
      },
    })
  } catch { /* ignored until the lock appears */ }
}

function signalTree(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid
  if (pid) {
    try { process.kill(-pid, signal); return } catch { /* not a group leader or already gone */ }
  }
  try { child.kill(signal) } catch { /* already gone */ }
}

function stopChild(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve()
      return
    }
    let done = false
    const finish = () => { if (done) return; done = true; resolve() }
    child.once("exit", finish)
    signalTree(child, "SIGTERM")
    const timer = setTimeout(() => {
      signalTree(child, "SIGKILL")
      finish()
    }, 5000)
    child.once("exit", () => clearTimeout(timer))
  })
}

function loopbackHost(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1"
}

export async function runUp(opts: UpOptions): Promise<number> {
  const { root, logDir, out, warn } = opts
  const boardDir = join(root, ".board")
  let logLevel: UpLogLevel = opts.logLevel ?? "normal"
  if (!opts.logPinned) {
    try { logLevel = loadConfig(boardDir, { onRemoteError: () => {} }).observability.terminal } catch { /* banner still starts */ }
  }
  const secrets = [process.env.OPENCODE_SERVER_PASSWORD ?? ""]
  const clean = (value: unknown) => logText(value, undefined, secrets)
  const err = (line: string) => opts.err(clean(line))
  const status = (message: string) => {
    if (logLevel !== "quiet") out(upLine(new Date(), "up", clean(message)))
  }
  let child: ChildProcess | undefined
  let spawned = false
  let web: WebHandle | undefined
  let stopping = false
  let onChildExit: ((code: number | null) => void) | undefined
  let journal: ReturnType<typeof startUpLog> | undefined
  let opencodeLine: (() => string) | undefined
  let removeSignals: (() => void) | undefined
  let finish: ((code: number) => void) | undefined

  const onSignal = () => { if (!stopping) void shutdown(0).then((code) => (finish ? finish(code) : process.exit(code))) }
  const onCrash = (e: unknown) => {
    err(e instanceof Error ? e.stack ?? e.message : String(e))
    void shutdown(1).then(() => process.exit(1))
  }
  const killOnExit = () => { if (child?.pid && !childGone()) try { process.kill(-child.pid, "SIGKILL") } catch { /* gone */ } }
  const watchExit = () => {
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const
    for (const s of signals) process.on(s, onSignal)
    process.on("uncaughtException", onCrash)
    process.on("unhandledRejection", onCrash)
    process.on("exit", killOnExit)
    removeSignals = () => {
      for (const s of signals) process.off(s, onSignal)
      process.off("uncaughtException", onCrash)
      process.off("unhandledRejection", onCrash)
      process.off("exit", killOnExit)
    }
  }

  const shutdown = async (code: number) => {
    if (stopping) return code
    stopping = true
    const started = Date.now()
    journal?.stop()
    if (web) {
      await web.close().catch(() => {})
      status("stopping: web closed")
    }
    if (spawned && child) {
      if (!childGone()) status(`stopping opencode (pid ${child.pid})…`)
      await stopChild(child)
      clearServeRecord(boardDir)
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        let live: ReturnType<typeof readLock>
        try { live = readLock(logDir) } catch { break }
        if (!live) {
          interruptActivity(boardDir, new Date())
          break
        }
        if (live.pid !== child.pid) break
        await new Promise((r) => setTimeout(r, 50))
      }
    }
    if (web) status(`stopped in ${((Date.now() - started) / 1000).toFixed(1)}s`)
    removeSignals?.()
    return code
  }

  const childGone = () => child !== undefined && (child.exitCode !== null || child.signalCode !== null)
  const reportExit = (code: number | null) => {
    const message = `opencode exited (code ${clean(code ?? 0)})`
    if (logLevel === "quiet") err(message)
    else opts.err(upLine(new Date(), "up", `${message}; shutting down`))
  }

  if (opts.write && !loopbackHost(opts.host)) {
    err("Pass --read-only to serve a non-loopback host; write mode is loopback only.")
    return 1
  }

  const formatBoard = Board.openReadOnly(join(logDir, "events.ndjson"), loadConfig(boardDir, { onRemoteError: () => {} }))
  try {
    const refusal = formatBoard.formatRefusal()
    if (refusal) {
      err(`board_format_newer: ${refusal.message}`)
      return 1
    }
  } finally { formatBoard.close() }

  const templates = fileURLToPath(new URL("../templates", import.meta.url))
  if (!installedDomains(root).some((domain) => canonicalDomain(domain.name) === "general")) {
    installDomain(root, "general", { templates })
    out("installed general; it stays on every board")
  }
  const domains = logLevel === "quiet" ? [] : listDomains(root, templates)
  const domainTitles = new Map(domains.map(({ name, title }) => [name, title]))
  const config = logLevel === "quiet" ? undefined : loadConfig(boardDir, { onRemoteError: () => {} })
  const roleNames = config ? Object.keys(config.roles) : []
  const models = config ? readAgentModels(root, configuredAgentNames(roleNames)) : {}
  const startup = async () => {
    if (!config) return
    const available = domains.filter((d) => !d.installed).map((d) => clean(d.title)).join(" · ")
    const installed = domains.filter((d) => d.installed).map((d) => clean(d.title)).join(" · ")
    const modelList = Object.entries(models).filter(([, model]) => model).map(([role, model]) => `${clean(role)} ${clean(model)}`)
    const sandbox = sandboxStatus(config.sandbox)
    const gate = runnerAvailability(config.runner, process.env, sandbox, existsSync(join(boardDir, "runner.stop")))
    const { max_concurrent, max_per_role, max_sessions_per_day } = config.runner
    out(`OpenBoard ${clean(opts.version ?? "dev")} · ${clean(basename(root))}`)
    out(`  domains   ${installed || "none"}${available ? `   (available: ${available})` : ""}`)
    out(`  models    ${modelList.join(" · ") || "none configured"}`)
    if (!opts.noOpencode && config.runner.require_configured_model !== false) {
      const bin = process.env.OPENBOARD_OPENCODE_BIN || "opencode"
      for (const problem of missingModels(root, models, bin, process.env)) out(`  warn      ${clean(problem)}`)
      for (const problem of missingCredentials(root, models, bin, process.env)) out(`  warn      ${clean(problem)}`)
    }
    for (const problem of await authWarningLines(root, roleNames, process.env)) out(`  warn      ${clean(problem)}`)
    for (const warning of config.warnings ?? []) out(`  warn      ${clean(warning)}`)
    out(`  runner    ${clean(gate.runner)}${gate.runner === "off" ? ` (${clean(gate.why)})` : ""} · ${clean(max_concurrent)} concurrent · ${clean(max_per_role)} per role · ${clean(max_sessions_per_day)} sessions/day · sandbox ${clean(sandbox)}`)
    try {
      const waiting = waitingLine(root, join(logDir, "events.ndjson"), new Date(), { state: gate.runner, why: gate.why })
      if (waiting) out(`  ${logText(waiting, 500, secrets)}`)
    } catch { /* the journal may still be opening */ }
  }

  if (!opts.noOpencode) {
    const orphan = await reapOrphanedServe(boardDir)
    if (orphan) status(`stopped orphaned opencode serve (pid ${orphan.pid}) left by an earlier openboard up`)
    const holder = readLock(logDir)
    if (holder) {
      const blocked = foreignOpencodeHold(boardDir, holder, process.env)
      if (blocked) {
        err(blocked)
        return 1
      }
      const cmd = processCommand(holder.pid)
      opencodeLine = () => `opencode: already running here (pid ${clean(holder.pid)}${cmd ? `, ${clean(cmd)}` : ""}); not starting another`
    } else {
      interruptActivity(boardDir, new Date())
      const port = opts.opencodePort !== undefined && opts.opencodePort > 0 ? opts.opencodePort : await freePort()
      const bin = process.env.OPENBOARD_OPENCODE_BIN || "opencode"
      const password = randomBytes(12).toString("hex")
      secrets.push(password)
      try {
        child = spawn(bin, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], {
          cwd: root,
          env: opencodeServeEnv(process.env, password),
          stdio: ["ignore", "pipe", "pipe"],
          detached: true,
        })
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") {
          err(`opencode not found: install opencode or set OPENBOARD_OPENCODE_BIN`)
          return 1
        }
        throw e
      }
      spawned = true
      watchExit()
      let spawnFailed = false
      child.stdout?.resume()
      child.stderr?.resume()
      await new Promise<void>((resolve, reject) => {
        const onError = (e: NodeJS.ErrnoException) => {
          if (e.code === "ENOENT") {
            spawnFailed = true
            err(`opencode not found: install opencode or set OPENBOARD_OPENCODE_BIN`)
            resolve()
          } else reject(e)
        }
        child!.once("error", onError)
        child!.once("spawn", () => {
          child!.off("error", onError)
          writeServeRecord(boardDir, { pid: child!.pid!, port })
          resolve()
        })
      })
      if (spawnFailed) {
        spawned = false
        removeSignals?.()
        return 1
      }

      child.once("exit", (code) => { onChildExit?.(code) })

      try {
        const timeoutMs = Number(process.env.OPENBOARD_UP_TIMEOUT_MS) || 60_000
        const deadline = Date.now() + timeoutMs
        let ready = false

        while (Date.now() < deadline) {
          if (childGone()) break
          await warm(root, port, password)
          const live = readLock(logDir)
          if (live) {
            const cmd = processCommand(live.pid) ?? ""
            if (opts.plugin && /(^|[/\s])opencode(\s|$)/.test(cmd)) {
              const until = Date.now() + 500
              while (!childGone() && Date.now() < until && pairingSandboxError(root, boardDir, { version: opts.version, plugin: opts.plugin }))
                await new Promise((r) => setTimeout(r, 50))
            }
            ready = true
            break
          }
          await new Promise((r) => setTimeout(r, 500))
        }

        if (!ready) {
          if (childGone()) reportExit(child.exitCode)
          else err(`opencode did not take the board within ${clean(Math.round(timeoutMs / 1000))}s`)
          return await shutdown(1)
        }

        opencodeLine = () => `opencode: pid ${clean(child?.pid)} on http://127.0.0.1:${clean(port)} (started by openboard up)`
        if (childGone()) {
          out(opencodeLine())
          reportExit(child.exitCode)
          return await shutdown(1)
        }
      } catch (e) {
        err(e instanceof Error ? e.message : String(e))
        try { return await shutdown(1) } catch { return 1 }
      }
    }
  }

  try {
    const stable = opts.port === undefined && !opts.tokenFile && !opts.socketPath ? upEndpoint(root) : undefined
    const start = (port: number | undefined, tokenFile: string | undefined) => startWeb({
      root,
      host: opts.host,
      port,
      allowLan: opts.allowLan,
      tokenFile,
      write: opts.write,
      socketPath: opts.socketPath,
      warn: (line) => (warn ?? opts.err)(clean(line)),
      version: opts.version,
      plugin: opts.plugin,
      spawnedPid: spawned ? child?.pid : undefined,
    })
    web = stable ? await listenStable(stable, (port) => start(port, stable.tokenFile), (line) => (warn ?? opts.err)(clean(line))) : await start(opts.port, opts.tokenFile)
  } catch (e) {
    if (opencodeLine) out(opencodeLine())
    err(e instanceof Error ? e.message : String(e))
    return await shutdown(1)
  }
  secrets.push(web.token)
  if (spawned && childGone()) {
    if (opencodeLine) out(opencodeLine())
    reportExit(child!.exitCode)
    return await shutdown(1)
  }
  await startup()
  if (opencodeLine) out(opencodeLine())
  journal = startUpLog({ root, logPath: join(logDir, "events.ndjson"), level: logLevel, pinned: opts.logPinned === true, out, now: () => new Date(), domainTitles, secrets, reloadModels: () => runOpencodeReload(process.env) })
  if (!removeSignals) watchExit()
  out(`web: ${web.url}`)
  out(spawned
    ? "Ctrl+C stops both"
    : "Ctrl+C stops the web page; the existing opencode keeps running")

  return await new Promise<number>((resolve) => {
    finish = resolve
    if (spawned && child) {
      const gone = (code: number | null) => {
        if (stopping) return
        reportExit(code)
        void shutdown(1).then(resolve)
      }
      if (childGone()) gone(child.exitCode)
      else onChildExit = gone
    }
  })
}
