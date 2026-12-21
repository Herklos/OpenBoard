import { readFileSync, statSync } from "node:fs"
import http from "node:http"
import { resolve } from "node:path"
import { formatHostToken, parseHostToken } from "./config.ts"
import { readWebRuntime } from "./pair-http.ts"
import { validateDeviceAccess } from "./pairing.ts"

const USAGE = [
  "Usage: openboard pair [--access read|decide] [--address <host[:port]>] [--url <http://127.0.0.1:port>] [--token <token> | --token-file <path>] [--json] [--no-wait]",
  "",
  "Start a single-use 2-minute pairing code on the running local OpenBoard web server.",
].join("\n")

function isLoopbackHostname(host: string): boolean {
  if (host === "localhost" || host === "::1" || host === "[::1]") return true
  const parts = host.split(".")
  return parts.length === 4 && parts[0] === "127" && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)
}

function postLocal(target: URL, path: string, token: string, body: unknown): Promise<{ status: number; body: string }> {
  const payload = JSON.stringify(body)
  return new Promise((resolveReq, reject) => {
    const req = http.request({
      hostname: target.hostname.replace(/^\[|\]$/g, ""),
      port: Number(target.port || 80),
      path,
      method: "POST",
      headers: {
        host: target.host,
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(payload)),
      },
      timeout: 10_000,
    }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolveReq({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("timeout", () => req.destroy(new Error("Request timed out.")))
    req.on("error", reject)
    req.end(payload)
  })
}

function readTokenFile(root: string, path: string): string {
  const abs = resolve(root, path)
  const mode = statSync(abs).mode & 0o777
  if (mode & 0o077) throw new Error("Refusing a token file that other users can read.")
  return readFileSync(abs, "utf8").trim()
}

export async function runPairCli(
  args: string[],
  opts: { root: string; out: (line: string) => void; err: (line: string) => void; env?: NodeJS.ProcessEnv; interactive?: boolean },
): Promise<number> {
  const env = opts.env ?? process.env
  let accessRaw = "read"
  let addressRaw: string | undefined
  let urlRaw: string | undefined
  let tokenRaw: string | undefined
  let tokenFile: string | undefined
  let asJson = false
  let noWait = false

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === "--help" || arg === "-h") { opts.out(USAGE); return 0 }
    if (arg === "--json") { asJson = true; continue }
    if (arg === "--no-wait") { noWait = true; continue }
    if (arg === "--access" || arg === "--address" || arg === "--url" || arg === "--token" || arg === "--token-file") {
      const next = args[++i]
      if (!next || next.startsWith("-")) { opts.err(`Missing value for ${arg}.\n\n${USAGE}`); return 1 }
      if (arg === "--access") accessRaw = next
      else if (arg === "--address") addressRaw = next
      else if (arg === "--url") urlRaw = next
      else if (arg === "--token") tokenRaw = next
      else tokenFile = next
      continue
    }
    opts.err(`Unknown argument: ${arg}.\n\n${USAGE}`)
    return 1
  }

  const access = validateDeviceAccess(accessRaw)
  if (!access) { opts.err("Invalid --access value: expected 'read' or 'decide'."); return 1 }
  let address: string | undefined
  if (addressRaw !== undefined) {
    const parsed = parseHostToken(addressRaw.trim(), false)
    if (!parsed) { opts.err("Invalid --address value: expected host or host:port."); return 1 }
    address = formatHostToken(parsed)
  }

  if (tokenRaw && tokenFile) { opts.err("Pass either --token or --token-file, not both."); return 1 }
  let token = tokenRaw
  if (tokenFile) {
    try { token = readTokenFile(opts.root, tokenFile) }
    catch (error) { opts.err(error instanceof Error ? error.message : String(error)); return 1 }
  }

  let target: URL
  if (urlRaw) {
    try { target = new URL(urlRaw) } catch { opts.err("Invalid --url value."); return 1 }
    if (target.protocol !== "http:" || !isLoopbackHostname(target.hostname)) {
      opts.err("Refusing non-loopback --url: pairing must be started on localhost.")
      return 1
    }
    if (!token) {
      try { token = readWebRuntime(opts.root, { env })?.token }
      catch (error) { opts.err(error instanceof Error ? error.message : String(error)); return 1 }
    }
    if (!token) { opts.err("Missing board token: pass --token or --token-file."); return 1 }
  } else {
    let runtime: ReturnType<typeof readWebRuntime>
    try { runtime = readWebRuntime(opts.root, { env }) }
    catch (error) { opts.err(error instanceof Error ? error.message : String(error)); return 1 }
    if (!runtime) {
      opts.err("No running OpenBoard web server found for this project. Start it with 'openboard up' or 'openboard web'.")
      return 1
    }
    const connectHost = runtime.host === "::" || runtime.host === "::1" ? "[::1]" : "127.0.0.1"
    target = new URL(`http://${connectHost}:${runtime.port}`)
    token ??= runtime.token
  }

  let res: { status: number; body: string }
  try {
    res = await postLocal(target, "/api/pair/start", token, address ? { access, address } : { access })
  } catch (error) {
    opts.err(`Could not reach the local OpenBoard web server at ${target.origin}: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }

  if (res.status !== 200) {
    opts.err(`Pairing start failed (${res.status}): ${res.body || "error"}`)
    return 1
  }

  const started = JSON.parse(res.body) as { code: string; link: string; fingerprint: string; access: string; expires_at: string }
  if (asJson) {
    opts.out(JSON.stringify(started))
    return 0
  }

  const accessLabel = started.access === "decide" ? "decide (Read and decide)" : "read (Read only)"
  opts.out(`Pairing code: ${started.code}`)
  opts.out(`Access:       ${accessLabel}`)
  opts.out(`Fingerprint:  ${started.fingerprint}`)
  opts.out(`Link:         ${started.link}`)
  opts.out(`Expires:      ${started.expires_at} (120s, single use)`)

  const interactive = opts.interactive ?? Boolean(process.stdout.isTTY && process.stdin.isTTY)
  if (noWait || !interactive) return 0

  opts.out("Press Ctrl+C to cancel this pairing code.")
  const waitMs = Math.max(0, Date.parse(started.expires_at) - Date.now())
  await new Promise<void>((resolveWait) => {
    const timer = setTimeout(() => { cleanup(); resolveWait() }, waitMs)
    const onSignal = () => {
      cleanup()
      void postLocal(target, "/api/pair/cancel", token!, {}).catch(() => {}).finally(() => {
        opts.out("Pairing code cancelled.")
        resolveWait()
      })
    }
    const cleanup = () => {
      clearTimeout(timer)
      process.off("SIGINT", onSignal)
      process.off("SIGTERM", onSignal)
    }
    process.once("SIGINT", onSignal)
    process.once("SIGTERM", onSignal)
  })
  return 0
}
