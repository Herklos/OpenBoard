import http from "node:http"
import { resolve } from "node:path"
import { formatHostToken, parseHostToken } from "./config.ts"
import { isPrivateSocket, readWebRuntime } from "./pair-http.ts"
import { validateDeviceAccess } from "./pairing.ts"
import { processAlive, readPrivateFile } from "./state.ts"

const USAGE = [
  "Usage: openboard pair [--access read|decide] [--address <host[:port]>] [--url <http://127.0.0.1:port>] [--token <token> | --token-file <path>] [--json] [--no-wait]",
  "",
  "Start a single-use 2-minute pairing code on the running local OpenBoard web server.",
].join("\n")

type Transport = { kind: "unix"; socketPath: string } | { kind: "tcp"; target: URL }

function isLoopbackHostname(host: string): boolean {
  if (host === "localhost" || host === "::1" || host === "[::1]") return true
  const parts = host.split(".")
  return parts.length === 4 && parts[0] === "127" && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)
}

function postLocal(transport: Transport, path: string, token: string, body: unknown): Promise<{ status: number; body: string }> {
  const payload = JSON.stringify(body)
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    "content-length": String(Buffer.byteLength(payload)),
    connection: "close",
  }
  const reqOpts: http.RequestOptions = transport.kind === "unix"
    ? { socketPath: transport.socketPath, path, method: "POST", headers: { host: "localhost", ...headers }, timeout: 10_000 }
    : {
        hostname: transport.target.hostname.replace(/^\[|\]$/g, ""),
        port: Number(transport.target.port || 80),
        path,
        method: "POST",
        headers: { host: transport.target.host, ...headers },
        timeout: 10_000,
      }
  return new Promise((resolveReq, reject) => {
    const req = http.request(reqOpts, (res) => {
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
  const raw = readPrivateFile(resolve(root, path))
  if (raw === undefined) throw new Error("Token file not found.")
  const value = raw.trim()
  if (!value) throw new Error("Refusing an empty token file.")
  return value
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

  let transport: Transport
  let label: string
  if (urlRaw) {
    let target: URL
    try { target = new URL(urlRaw) } catch { opts.err("Invalid --url value."); return 1 }
    if (target.protocol !== "http:" || !isLoopbackHostname(target.hostname)) {
      opts.err("Refusing non-loopback --url: pairing must be started on localhost.")
      return 1
    }
    if (!token) {
      opts.err("Explicit --url requires --token or --token-file.")
      return 1
    }
    transport = { kind: "tcp", target }
    label = target.origin
  } else {
    let found: ReturnType<typeof readWebRuntime>
    try { found = readWebRuntime(opts.root, { env }) }
    catch (error) { opts.err(error instanceof Error ? error.message : String(error)); return 1 }
    if (!found || !processAlive(found.record.pid)) {
      opts.err("No running OpenBoard web server found for this project. Start it with 'openboard up' or 'openboard web'.")
      return 1
    }
    if (!found.record.socket || !isPrivateSocket(found.record.socket, found.stateDir)) {
      opts.err("Refusing to send credentials: no authenticated local pairing socket is available.")
      return 1
    }
    transport = { kind: "unix", socketPath: found.record.socket }
    label = found.record.socket
    token ??= found.record.token
  }

  let res: { status: number; body: string }
  try {
    res = await postLocal(transport, "/api/pair/start", token, address ? { access, address } : { access })
  } catch (error) {
    opts.err(`Could not reach the local OpenBoard web server at ${label}: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
  if (res.status !== 200) {
    opts.err(`Pairing start failed (${res.status}): ${res.body || "error"}`)
    return 1
  }

  const started = JSON.parse(res.body) as { session_id: string; code: string; link: string; fingerprint: string; access: string; expires_at: string }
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
      void postLocal(transport, "/api/pair/cancel", token!, { session_id: started.session_id })
        .then((cancelRes) => {
          if (cancelRes.status === 200) {
            const parsed = JSON.parse(cancelRes.body) as { cancelled?: unknown }
            if (parsed.cancelled === true) opts.out("Pairing code cancelled.")
            else opts.out("Pairing code was already used, expired, or replaced.")
          } else {
            opts.err(`Could not cancel pairing code (${cancelRes.status}).`)
          }
        })
        .catch(() => { opts.err("Could not reach server to cancel pairing code.") })
        .finally(() => resolveWait())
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
