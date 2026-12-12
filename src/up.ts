import { spawn, type ChildProcess } from "node:child_process"
import { randomBytes } from "node:crypto"
import { createServer } from "node:net"
import { processCommand, readLock } from "./lock.ts"
import { startWeb, type WebHandle } from "./web/server.ts"

const TAIL = 8 * 1024

export type UpWebOptions = {
  host: string
  port: number
  allowLan: boolean
  tokenFile?: string
  write: boolean
}

export type UpOptions = UpWebOptions & {
  root: string
  logDir: string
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

function appendTail(buf: { text: string }, chunk: Buffer | string) {
  const next = buf.text + (typeof chunk === "string" ? chunk : chunk.toString("utf8"))
  buf.text = next.length > TAIL ? next.slice(next.length - TAIL) : next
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
  const { root, logDir, out, err, warn } = opts
  let child: ChildProcess | undefined
  let spawned = false
  let web: WebHandle | undefined
  let stopping = false
  let onChildExit: ((code: number | null) => void) | undefined
  const tail = { text: "" }

  const shutdown = async (code: number) => {
    if (stopping) return code
    stopping = true
    if (web) await web.close().catch(() => {})
    if (spawned && child) {
      await stopChild(child)
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        if (!readLock(logDir) || readLock(logDir)?.pid !== child.pid) break
        await new Promise((r) => setTimeout(r, 50))
      }
    }
    return code
  }

  const childGone = () => child !== undefined && (child.exitCode !== null || child.signalCode !== null)

  if (opts.write && !loopbackHost(opts.host)) {
    err("Pass --read-only to serve a non-loopback host; write mode is loopback only.")
    return 1
  }

  if (!opts.noOpencode) {
    const holder = readLock(logDir)
    if (holder) {
      const cmd = processCommand(holder.pid)
      out(`opencode: already running here (pid ${holder.pid}${cmd ? `, ${cmd}` : ""}); not starting another`)
    } else {
      const port = opts.opencodePort !== undefined && opts.opencodePort > 0 ? opts.opencodePort : await freePort()
      const bin = process.env.OPENBOARD_OPENCODE_BIN || "opencode"
      const password = randomBytes(12).toString("hex")
      try {
        child = spawn(bin, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], {
          cwd: root,
          env: { ...process.env, OPENCODE_SERVER_PASSWORD: password },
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
      let spawnFailed = false
      child.stdout?.on("data", (c) => appendTail(tail, c))
      child.stderr?.on("data", (c) => appendTail(tail, c))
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
          resolve()
        })
      })
      if (spawnFailed) {
        spawned = false
        return 1
      }

      child.once("exit", (code) => { onChildExit?.(code) })

      const timeoutMs = Number(process.env.OPENBOARD_UP_TIMEOUT_MS) || 60_000
      const deadline = Date.now() + timeoutMs
      let ready = false

      while (Date.now() < deadline) {
        if (childGone()) break
        await warm(root, port, password)
        const live = readLock(logDir)
        if (live) {
          ready = true
          break
        }
        await new Promise((r) => setTimeout(r, 500))
      }

      if (!ready) {
        const seconds = Math.round(timeoutMs / 1000)
        err(`opencode did not take the board within ${seconds}s`)
        if (tail.text) err(tail.text)
        await stopChild(child)
        spawned = false
        return 1
      }

      out(`opencode: pid ${child.pid} on http://127.0.0.1:${port} (started by openboard up)`)
      if (childGone()) {
        err(`opencode exited (code ${child.exitCode ?? 0})`)
        return await shutdown(1)
      }
    }
  }

  try {
    web = await startWeb({
      root,
      host: opts.host,
      port: opts.port,
      allowLan: opts.allowLan,
      tokenFile: opts.tokenFile,
      write: opts.write,
      warn: warn ?? err,
      version: opts.version,
      plugin: opts.plugin,
    })
  } catch (e) {
    err(e instanceof Error ? e.message : String(e))
    return await shutdown(1)
  }
  if (spawned && childGone()) {
    err(`opencode exited (code ${child!.exitCode ?? 0})`)
    return await shutdown(1)
  }
  out(`web: ${web.url}`)
  out(spawned
    ? "Ctrl+C stops both"
    : "Ctrl+C stops the web page; the existing opencode keeps running")

  return await new Promise<number>((resolve) => {
    const onSignal = () => { void shutdown(0).then(resolve) }
    process.once("SIGINT", onSignal)
    process.once("SIGTERM", onSignal)
    if (spawned && child) {
      const gone = (code: number | null) => {
        if (stopping) return
        err(`opencode exited (code ${code ?? 0})`)
        void shutdown(1).then(resolve)
      }
      if (childGone()) gone(child.exitCode)
      else onChildExit = gone
    }
  })
}
