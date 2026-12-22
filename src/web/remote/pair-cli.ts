import http from "node:http"
import { formatHostToken, parseHostToken } from "./config.ts"
import { isPrivateSocket, readWebRuntime } from "./pair-http.ts"
import { normalizePairCode, type PairStartResult, validateDeviceAccess } from "./pairing.ts"
import { processAlive } from "./state.ts"

const RESPONSE_MAX = 8192
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const
const USAGE = [
  "Usage: openboard pair [--access read|decide] [--address <host[:port]>] [--json] [--no-wait]",
  "",
  "Start a single-use 2-minute pairing code on the running local OpenBoard web server.",
].join("\n")

function postUnix(socketPath: string, path: string, token: string, body: unknown): Promise<{ status: number; body: string }> {
  const payload = JSON.stringify(body)
  const agent = new http.Agent({ keepAlive: false })
  return new Promise((resolveReq, reject) => {
    let settled = false
    const fail = (err: Error) => { if (!settled) { settled = true; agent.destroy(); reject(err) } }
    const ok = (val: { status: number; body: string }) => { if (!settled) { settled = true; agent.destroy(); resolveReq(val) } }
    const req = http.request({
      agent,
      socketPath,
      path,
      method: "POST",
      headers: {
        host: "localhost",
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(payload)),
        connection: "close",
      },
      timeout: 10_000,
    }, (res) => {
      const chunks: Buffer[] = []
      let total = 0
      res.on("data", (chunk: Buffer) => {
        total += chunk.length
        if (total > RESPONSE_MAX) { req.destroy(new Error("Server response too large.")); return }
        chunks.push(chunk)
      })
      res.on("aborted", () => fail(new Error("Server closed response early.")))
      res.on("error", fail)
      res.on("close", () => { if (!res.complete) fail(new Error("Incomplete server response.")) })
      res.on("end", () => {
        if (!res.complete) { fail(new Error("Incomplete server response.")); return }
        ok({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") })
      })
    })
    req.on("timeout", () => req.destroy(new Error("Request timed out.")))
    req.on("error", fail)
    req.end(payload)
  })
}

function parseStartResult(raw: string): PairStartResult | undefined {
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return
  const obj = parsed as Record<string, unknown>
  const access = validateDeviceAccess(obj.access)
  if (
    typeof obj.session_id !== "string" || !/^[A-Za-z0-9-]{8,64}$/.test(obj.session_id) ||
    typeof obj.code !== "string" || !normalizePairCode(obj.code) ||
    typeof obj.fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(obj.fingerprint) ||
    typeof obj.link !== "string" || !obj.link.startsWith("openboard://pair?") || /[\x00-\x1f\x7f]/.test(obj.link) ||
    typeof obj.expires_at !== "string" || !Number.isFinite(Date.parse(obj.expires_at)) || /[\x00-\x1f\x7f]/.test(obj.expires_at) ||
    !access
  ) return
  return {
    session_id: obj.session_id,
    code: obj.code,
    link: obj.link,
    fingerprint: obj.fingerprint,
    access,
    expires_at: obj.expires_at,
  }
}

export async function runPairCli(
  args: string[],
  opts: { root: string; out: (line: string) => void; err: (line: string) => void; env?: NodeJS.ProcessEnv; interactive?: boolean },
): Promise<number> {
  const env = opts.env ?? process.env
  let accessRaw = "read"
  let addressRaw: string | undefined
  let asJson = false
  let noWait = false

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === "--help" || arg === "-h") { opts.out(USAGE); return 0 }
    if (arg === "--json") { asJson = true; continue }
    if (arg === "--no-wait") { noWait = true; continue }
    if (arg === "--access" || arg === "--address") {
      const next = args[++i]
      if (!next || next.startsWith("-")) { opts.err(`Missing value for ${arg}.\n\n${USAGE}`); return 1 }
      if (arg === "--access") accessRaw = next
      else addressRaw = next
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

  let found: ReturnType<typeof readWebRuntime>
  try { found = readWebRuntime(opts.root, { env }) }
  catch (error) { opts.err(error instanceof Error ? error.message : String(error)); return 1 }
  if (!found || !processAlive(found.record.pid)) {
    opts.err("No running OpenBoard web server found for this project. Start it with 'openboard up' or 'openboard web'.")
    return 1
  }
  if (!found.record.socket || !isPrivateSocket(found.record.socket, found.stateDir)) {
    const detail = found.record.socket_error ? ` (${found.record.socket_error})` : ""
    opts.err(`Refusing to send credentials: no authenticated local pairing socket is available${detail}.`)
    return 1
  }
  const socketPath = found.record.socket
  const token = found.record.token

  const interactive = !asJson && !noWait && (opts.interactive ?? Boolean(process.stdout.isTTY && process.stdin.isTTY))
  let interrupted = false
  let activeSessionId: string | undefined
  let activeExpiresAt = 0
  let cancelConfirmed = false
  let waitTimer: ReturnType<typeof setTimeout> | undefined
  let cancelDone: (() => void) | undefined
  const cancelSession = async (sessionId: string, expiresAtMs: number): Promise<boolean> => {
    const delays = [0, 150, 300, 600]
    let lastErr = "Could not reach server to cancel pairing code."
    for (let i = 0; i < delays.length; i++) {
      if (i > 0) {
        const left = expiresAtMs - Date.now()
        if (left <= 0) { opts.out("Pairing code already expired."); return true }
        await new Promise((r) => setTimeout(r, Math.min(delays[i]!, left)))
      }
      try {
        const cancelRes = await postUnix(socketPath, "/api/pair/cancel", token, { session_id: sessionId })
        if (cancelRes.status === 200) {
          const parsed = JSON.parse(cancelRes.body) as { cancelled?: unknown }
          if (typeof parsed.cancelled !== "boolean") { lastErr = "Invalid cancel response from server."; continue }
          if (parsed.cancelled) opts.out("Pairing code cancelled.")
          else opts.out("Pairing code was already used, expired, or replaced.")
          return true
        }
        lastErr = `Could not cancel pairing code (HTTP ${cancelRes.status}).`
        if (cancelRes.status !== 503) break
      } catch {
        lastErr = "Could not reach server to cancel pairing code."
      }
    }
    opts.err(lastErr)
    return false
  }
  const onSignal = () => {
    if (interrupted) return
    interrupted = true
    clearTimeout(waitTimer)
    if (activeSessionId) void cancelSession(activeSessionId, activeExpiresAt).then((ok) => { cancelConfirmed = ok }).finally(() => cancelDone?.())
  }
  const detachSignals = () => { for (const sig of SIGNALS) process.off(sig, onSignal) }
  if (interactive) { for (const sig of SIGNALS) process.on(sig, onSignal) }

  let res: { status: number; body: string }
  try {
    res = await postUnix(socketPath, "/api/pair/start", token, address ? { access, address } : { access })
  } catch (error) {
    if (interactive) detachSignals()
    opts.err(`Could not reach the local OpenBoard web server: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
  if (res.status !== 200) {
    if (interactive) detachSignals()
    opts.err(`Pairing start failed (HTTP ${res.status}).`)
    return 1
  }

  const started = parseStartResult(res.body)
  if (!started) {
    if (interactive) detachSignals()
    opts.err("Pairing start returned an invalid response.")
    return 1
  }
  if (asJson) {
    opts.out(JSON.stringify(started))
    return 0
  }

  const expiresAtMs = Date.parse(started.expires_at)
  if (interrupted) {
    try { return (await cancelSession(started.session_id, expiresAtMs)) ? 0 : 1 }
    finally { detachSignals() }
  }

  const accessLabel = started.access === "decide" ? "decide (Read and decide)" : "read (Read only)"
  opts.out(`Pairing code: ${started.code}`)
  opts.out(`Access:       ${accessLabel}`)
  opts.out(`Fingerprint:  ${started.fingerprint}`)
  opts.out(`Link:         ${started.link}`)
  opts.out(`Expires:      ${started.expires_at} (120s, single use)`)

  if (!interactive) return 0

  activeSessionId = started.session_id
  activeExpiresAt = expiresAtMs
  opts.out("Press Ctrl+C to cancel this pairing code.")
  const waitMs = Math.max(0, expiresAtMs - Date.now())
  await new Promise<void>((resolveWait) => {
    const cleanup = () => {
      clearTimeout(waitTimer)
      detachSignals()
    }
    waitTimer = setTimeout(() => { if (!interrupted) { cleanup(); resolveWait() } }, waitMs)
    cancelDone = () => { cleanup(); resolveWait() }
    if (interrupted) { clearTimeout(waitTimer); void cancelSession(started.session_id, expiresAtMs).then((ok) => { cancelConfirmed = ok }).finally(() => cancelDone?.()) }
  })
  return interrupted ? (cancelConfirmed ? 0 : 1) : 0
}
