import { ensureAvatarSeed, fallbackAvatarSeed } from "./avatar-seed.ts"
import { randomBytes } from "node:crypto"
import { chatTurnState } from "./app/orchestrator-model.ts"
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, watch, writeFileSync, type FSWatcher } from "node:fs"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { isDeepStrictEqual } from "node:util"
import { handleFilesRead, handleFilesWrite } from "../archive/http.ts"; import { actionFrom, isChatText } from "../actions.ts"
import { cardVersion, conflictSentence } from "../card-version.ts"
import { ChatStore, refusesAnswer, targetChanged, type Proposal } from "../chat.ts"
import { basename, dirname, join, resolve, sep } from "node:path"
import { readAgentModels } from "../agent-models.ts"
import { resolveAuthProviders } from "../credentials.ts"
import { watchConfig } from "../config-watch.ts"
import { loadConfig } from "../config.ts"
import { EventLog } from "../events.ts"
import { localDayStart } from "../clock.ts"
import { acquireLock, readLock, LockHeld } from "../lock.ts"
import { cancelInboxItem, checkChoice, choiceOf, decisionSeen, deposit, dismissRejected, inboxOverlay, inboxSignature, pendingHash, retryRejected, waitingItems } from "../inbox.ts"
import { actionCardId } from "../routing/inbox.ts"
import { pluginDrift } from "../install.ts"
import { Board, BoardError, selectWorkflow, stepLabel } from "../store.ts"
import { boardStats, usageWarnings, verifierRoles } from "../stats.ts"
import { runnerAvailability } from "../runner.ts"
import { sandboxStatus } from "../sandbox.ts"
import { projectionFacts , openRunnerSessions } from "../status.ts"
import { bareTaskWarning } from "../guards.ts"
import { specCite } from "../relations.ts"
import { contextVersion } from "../context.ts"
import { contextPayload } from "../context/page.ts"
import { rulesVersion } from "../rules.ts"
import { rulesApi } from "../suggestions/api.ts"
import { readSavedViews, viewsRev } from "../saved-views.ts"
import { BUILTIN_VIEW } from "../view-query.ts"
import { boardHealth, boardNext, chatSuggestions } from "../health.ts"
import { setupView } from "../setup.ts"
import { boardTab } from "../action/board-tab.ts"
import { decisionsView, pulseFromBoard, signalsView, viewsFromBoard } from "../views.ts"
import { readActivity, type ActivityLine } from "../activity.ts"
import { sessionDirStamp, stripReadOnlyEvent, trySessionLog, watchSessionLogs } from "../session-log/route.ts"
import { cardEvents } from "../observe.ts"
import { mergeFeed, sessionView, visibleActivity, withJournalSentences } from "./feed.ts"
import { renderToday, renderWorking, todayFacts, todayNumbers, workingNow, type WorkWaiting } from "./live.ts"
import { pageAssets } from "./generated.ts"
import { serveExpo, serveLegacy } from "./expo/serve.ts"
import { isQueuedStalled } from "./queue.ts"
import { createClicks, type ClickDone } from "./clicks.ts"
import { openUrl } from "./open.ts"
import { shellFrom } from "../fallback/bits.ts"
import { assertResumeModel } from "../fallback/resume.ts"
import { runnerStall } from "../stall/status.ts"
import { setPaused, SettingsError, writeSettings } from "../settings.ts"
import { modelsPayload, settingsPayload } from "./models-api.ts"
import { getAttachment, putAttachment, recordAttachments, stampBoard } from "../attachments/http.ts"
import { servePreview } from "../attachments/preview.ts"
import { postAttachmentCommit, storagePayload } from "../attachments/storage-http.ts"
import { attachRemoteWatch, openBoardConfig, refreshRemoteConfig } from "./remote/watch.ts"
import { isAllowedRequest, isLocalRequest, isSecureDecisionTransport } from "./remote/host.ts"
import { authorizeWrite, bindWebListener, canDecide, checkDeviceActionPolicy, commitDeviceDeposit, createDeviceStreams, createWriteLimiter, deviceStreamActive } from "./remote/policy/http.ts"
import { instancePayload, loadInstanceIdentity } from "./remote/instance.ts"
import { openPairSocket, publishWebRuntime } from "./remote/boot/pair-startup.ts"; import { PairingManager } from "./remote/pairing.ts"; import { bindBoardStateDir, ensurePairingStateDir, handlePairRoute, releaseBoardStateDir, removeWebRuntime } from "./remote/pair-http.ts"; import { pairingSandboxError } from "./remote/plugin-sandbox.ts"; import { authenticateRequest, type AuthContext } from "./remote/devices/auth.ts"; import { handleDeviceRoute } from "./remote/devices/http.ts"; import { applyDeviceCors, handleCorsPreflight } from "./remote/cors/policy.ts"; import { handleNotificationsRoute } from "./remote/notifications/feed.ts"
const GENESIS = "0".repeat(64)
const SNAPSHOT_VIEWS = ["needs", "board", "agents", "failures", "roadmap", "release", "activity", "stats", "domains"] as const
const VIEW_NAMES = [...SNAPSHOT_VIEWS, "records"] as const
export const PING_MS = 20_000
export const MAX_STREAMS = 20
const URL_MAX = 2048
const IDLE_MS = 30_000
const DEBOUNCE_MS = 200
const POLL_MS = 1000
const SECURITY = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
}
export type WebHandle = {
  port: number
  token: string; pairToken: string
  stateDir?: string
  write: boolean
  url: string
  close: () => Promise<void>
}
export type WebOptions = {
  root: string
  host?: string
  port?: number
  allowLan?: boolean
  tokenFile?: string
  write?: boolean
  pingMs?: number
  warn?: (line: string) => void
  version?: string
  stateDir?: string
  plugin?: Buffer; spawnedPid?: number; listOpencodePids?: () => number[] | null; registryParent?: string
  open?: boolean
  opener?: (url: string) => void | Promise<void>
  now?: () => Date
  clickMax?: number
  proxyToken?: string
  socketPath?: string
}

function readClick(value: unknown): string | undefined | false {
  if (value === undefined) return
  if (typeof value !== "string" || value.length < 8 || value.length > 64 || /\p{Cc}/u.test(value)) return false
  return value
}

function readBase(value: unknown): number | undefined | false {
  if (value === undefined) return
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return false
  return value
}

export const ACTION_MAX = 8192
const ACTION_WINDOW_MS = 60_000
const ACTION_LIMIT = 30

function loopback(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1"
}

function canonical(path: string): string {
  const abs = resolve(path)
  let end = abs.length
  const missing: string[] = []
  while (end > 1 && !existsSync(abs.slice(0, end))) {
    const slash = abs.lastIndexOf(sep, end - 1)
    if (slash <= 0) break
    missing.push(abs.slice(slash + 1, end))
    end = slash
  }
  let base = abs.slice(0, end)
  try { base = realpathSync(base) } catch { /* keep the path we have */ }
  return [base, ...missing.reverse()].join(sep)
}

const TOKEN_RE = /^[A-Za-z0-9_-]{22,128}$/

function freshToken(): string {
  return randomBytes(16).toString("base64url")
}

function loadToken(root: string, tokenFile: string | undefined): string {
  if (!tokenFile) return freshToken()
  const abs = canonical(resolve(root, tokenFile))
  const board = canonical(resolve(root, ".board"))
  if (abs === board || abs.startsWith(board + sep)) throw new Error("Refusing a token file inside .board/.")
  if (existsSync(abs)) {
    const mode = statSync(abs).mode & 0o777
    if (mode & 0o077) throw new Error("Refusing a token file that other users can read.")
    const value = readFileSync(abs, "utf8").trim()
    if (!TOKEN_RE.test(value)) throw new Error("Refusing a token file with an invalid token.")
    return value
  }
  const token = freshToken()
  try {
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, token + "\n", { mode: 0o600, flag: "wx" })
    chmodSync(abs, 0o600)
  } catch {
    throw new Error("Cannot write the token file.")
  }
  return token
}

type Snap = {
  version: 1
  seq: number
  hash: string
  generated_at: string
  journal: "live" | "stopped"
  write: boolean
  project: string
  views: Record<string, unknown>
  runner: { state: string; why: string }
  error?: string
  shellStatus?: ReturnType<typeof shellFrom>
}

const clickReplies = new WeakMap<ServerResponse, (done: ClickDone) => void>()

function send(res: ServerResponse, status: number, body: string, type: string, extra: Record<string, string> = {}): void {
  const bytes = Buffer.byteLength(body)
  res.writeHead(status, { ...SECURITY, "Content-Type": type, "Content-Length": String(bytes), ...extra })
  if (res.req.method === "HEAD") res.end()
  else res.end(body)
}

function empty(res: ServerResponse, status: number, extra: Record<string, string> = {}): void {
  clickReplies.get(res)?.({ status, empty: true })
  send(res, status, "", "text/plain; charset=utf-8", extra)
}

export async function startWeb(options: WebOptions): Promise<WebHandle> {
  const root = options.root
  const proxyToken = options.proxyToken ?? (process.env.OPENBOARD_PROXY_TOKEN?.trim() || undefined)
  const host = options.host ?? "127.0.0.1"
  const port = options.port ?? 0
  if (options.write && !loopback(host)) throw new Error("Pass --read-only to serve a non-loopback host; write mode is loopback only.")
  if (!loopback(host) && !options.allowLan) throw new Error(`Refusing to listen on ${host} without --allow-lan.`)
  if (!loopback(host) && options.allowLan) options.warn?.("warning: HTTP is cleartext. Use a tunnel (SSH or Tailscale) for a phone.")
  const boardDir = join(root, ".board")
  const logDir = join(boardDir, "log")
  const logPath = join(logDir, "events.ndjson")
  if (options.write) ensureAvatarSeed(root); const opened = openBoardConfig(boardDir, options.warn); let config = opened.config
  const sandbox = sandboxStatus(config.sandbox)
  const chat = new ChatStore(boardDir)
  const token = loadToken(root, options.tokenFile)
  const write = Boolean(options.write)
  const pairing = new PairingManager({ root, stateDir: options.stateDir }); let pairSockError: string | undefined; let pairSock: { close: () => Promise<void>; error?: string; socketPath?: string } | undefined; try { ensurePairingStateDir(root, { stateDir: options.stateDir, registryParent: options.registryParent }) } catch (err) { pairSockError = err instanceof Error ? err.message : String(err); options.warn?.(pairSockError) } if (!pairSockError) bindBoardStateDir(root, { stateDir: options.stateDir, runtimeId: pairing.ownerId })
  const pingMs = options.pingMs ?? PING_MS; let pairingWatch = false; const checkSandbox = (): string | undefined => { if (!options.plugin || !pairingWatch) return pairSockError; if (pairSockError) return pairSockError; const err = pairingSandboxError(root, boardDir, { version: options.version, plugin: options.plugin, listOpencodePids: options.listOpencodePids }); if (!err) return; pairSockError = err; options.warn?.(err); removeWebRuntime(root, pairing.ownerId, { stateDir: options.stateDir }); void pairing.cancelAsync(); const sock = pairSock; pairSock = { close: async () => {} }; void sock?.close(); return err }
  let streams = 0
  let previous = "", avatarFallback: string | undefined
  let workTitles: Record<string, string> = {}
  let workWaiting: WorkWaiting[] = []
  let lastSeq = 0
  let lastJournal: "live" | "stopped" = "stopped"
  let seenSeq = -1
  let seenHash = ""
  const clients = new Set<ServerResponse>(), remoteClients = new WeakSet<ServerResponse>(), deviceStreams = createDeviceStreams((res) => clients.delete(res)), clientHeaders = new WeakMap<ServerResponse, { headers: IncomingMessage["headers"]; remoteAddress?: string }>(), yamlStamp = { v: "" }

  function snapshot(): Snap | { broken: true }
  function snapshot(filters: { view?: string; kind?: string; tag?: string; role?: string; id?: string; since?: string; n?: number; status?: string }): Snap | { missing: true } | { broken: true }
  function snapshot(filters?: { view?: string; kind?: string; tag?: string; role?: string; id?: string; since?: string; n?: number; status?: string }): Snap | { missing: true } | { broken: true } {
    const checked = EventLog.verify(logPath)
    if (!checked.ok) return { broken: true }
    const board = Board.openReadOnly(logPath, config)
    try {
      const opts = {
        now: new Date(),
        models: readAgentModels(root, Object.keys(board.config.roles)),
        credentialNames: resolveAuthProviders(process.env).names,
        stopFile: existsSync(join(boardDir, "runner.stop")),
        kind: filters?.kind,
        tag: filters?.tag,
        role: filters?.role,
        id: filters?.id,
        n: filters?.n,
        status: filters?.status,
      }
      const seq = board.events.at(-1)?.seq ?? 0
      const hash = board.events.at(-1)?.hash ?? GENESIS
      const journal = readLock(logDir) ? "live" as const : "stopped" as const
      const facts = projectionFacts(board)
      if (opts.stopFile) facts.runner = { state: "off", why: "stop file" }
      else if (journal === "stopped") {
        const gate = runnerAvailability(board.config.runner, process.env, sandbox, false)
        facts.runner = gate.refused ? { state: "refused", why: gate.why } : { state: gate.runner, why: gate.why }
      }
      const runner = { state: facts.runner.state, why: facts.runner.why, paused: Boolean(opts.stopFile), slots: { used: openRunnerSessions(board.events).length, max: board.config.runner.max_concurrent } }
      if (filters?.view === "record") {
        try {
          const part = viewsFromBoard(board, { ...opts, view: "record" })
          return { version: 1, seq, hash, generated_at: new Date().toISOString(), journal, write, project: basename(root), runner, views: { record: part.record } }
        } catch (e) {
          if (e instanceof BoardError && e.code === "not_found") return { missing: true }
          throw e
        }
      }
      const views: Record<string, unknown> = {}
      const names = filters?.view ? [filters.view] : [...SNAPSHOT_VIEWS]
      for (const name of names) {
        if (!VIEW_NAMES.includes(name as (typeof VIEW_NAMES)[number])) return { missing: true }
        if (name === "stats") {
          const raw = filters?.since
          const since = raw === "7d" || raw === "30d"
            ? new Date(Date.now() - (raw === "30d" ? 30 : 7) * 864e5).toISOString()
            : raw && Number.isFinite(Date.parse(raw)) ? raw : undefined
          const stats = boardStats(board.events, { since, verifiers: verifierRoles(board.config.roles) })
          const shaped = { ...stats, tasks: stats.tasks.slice(-50) }
          views.stats = shaped
          continue
        }
        const part = viewsFromBoard(board, { ...opts, view: name, needsIds: !filters?.view })
        views[name] = part[name]
        if (name === "needs") {
          const warnings = usageWarnings(board.events, board.config.usage?.warn, new Date())
          if (warnings.length) views.needs = { ...(part.needs as object), usageWarnings: warnings.map(({ text }) => text) }
        }
        if (name === "activity") {
          const activity = part[name] as { events?: { ts: string; verb: string; detail?: string; actor?: string; sentence?: string }[]; lines?: unknown }
          activity.events = withJournalSentences(activity.events ?? [], board.events, opts.models)
          const showText = board.config.observability.show.includes("text")
          const lines = visibleActivity(readActivity(boardDir), showText)
          activity.lines = lines
          ;(activity as { feed?: unknown }).feed = mergeFeed(activity.events ?? [], lines, { showText })
        }
      }
      if (!filters?.view) {
        const now = new Date()
        const showText = config.observability.show.includes("text")
        const activity = readActivity(boardDir)
        const roles = (views.agents as { roles?: { role: string; state?: { kind?: string; detail?: string } }[] } | undefined)?.roles ?? []
        workWaiting = roles.filter((role) => role.state?.kind !== "running" && role.state?.kind !== "interactive").map((role) => ({
          role: role.role,
          reason: (role.state?.detail ?? "").replace(/\s*\(claimMs \d+\)/g, "").trim(),
        }))
        workTitles = {}
        for (const event of (views.activity as { events?: { record?: string; title?: string }[] } | undefined)?.events ?? []) {
          if (event.record && event.title) workTitles[event.record] = event.title
        }
        const todayEvents = board.events.map((event) => {
          const cause = event.data.cause
          const message = cause && typeof cause === "object" && typeof (cause as { message?: unknown }).message === "string"
            ? (cause as { message: string }).message
            : typeof event.data.reason === "string" ? event.data.reason : undefined
          return {
            ts: event.ts,
            type: event.type,
            id: typeof event.data.id === "string" ? event.data.id : undefined,
            phase: typeof event.data.phase === "string" ? event.data.phase : undefined,
            status: typeof event.data.status === "string" ? event.data.status : undefined,
            outcome: typeof event.data.outcome === "string" ? event.data.outcome : undefined,
            role: typeof event.data.role === "string" ? event.data.role : undefined,
            retrying: event.data.retrying === true ? true : undefined,
            retry: event.data.retry === true ? true : undefined,
            ...(message ? { cause: message } : {}),
            ...(cause && typeof cause === "object" && typeof (cause as { kind?: unknown }).kind === "string" ? { causeKind: (cause as { kind: string }).kind } : {}),
          }
        })
        const todayInput = {
          now,
          sessions: board.runner.days[now.toISOString().slice(0, 10)] ?? 0,
          limit: board.config.runner.max_sessions_per_day,
          events: todayEvents,
          activity,
        }
        views.today = renderToday(todayNumbers(todayInput))
        views.todayFacts = todayFacts(todayInput)
        views.work = renderWorking(workingNow(visibleActivity(activity, showText), {
          now: now.getTime(), showText, titles: workTitles, waiting: workWaiting,
        }))
        views.health = boardHealth(board, now)
        views.nextUp = { items: boardNext(board, now) }
        views.setup = setupView(board)
      }
      return { version: 1, seq, hash, generated_at: new Date().toISOString(), journal, write, project: basename(root), runner, views, shellStatus: shellFrom(runnerStall(board, { now: new Date(), stopFile: opts.stopFile })) }
    } finally { board.close() }
  }

  const clientSnap = (snap: Snap, remote: boolean) => remote && snap.write ? { ...snap, write: false } : snap
  const sseData = (res: ServerResponse, data: Record<string, unknown>) => ({ ...data, write: write && !remoteInvalid && config.remote.hosts.length === 0 && !remoteClients.has(res) })
  const dropDevice = (res: ServerResponse) => { const did = deviceStreams.id(res); if (!did || deviceStreamActive(root, options.stateDir, did)) return false; deviceStreams.revoke(did); clients.delete(res); return true }
  const writeEvent = (res: ServerResponse, event: string, data: unknown | (() => unknown), id?: number) => {
    refreshRemoteConfig(boardDir, yamlStamp, () => configWatch?.reload()); if (!clients.has(res) || dropDevice(res)) return
    let payload = JSON.stringify(typeof data === "function" ? data() : data)
    if (event === "error" && Buffer.byteLength(payload) > 200) payload = JSON.stringify({ error: "error" })
    res.write(`${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${payload}\n\n`)
  }

  const pushCardEvents = (prev: number) => {
    let board: Board | undefined
    try {
      board = Board.openReadOnly(logPath, config)
      const fresh = board.events.filter((event) => event.seq > prev)
      if (!fresh.length || !clients.size) return
      const sessions = new Set<string>()
      const ids = new Set<string>()
      for (const event of fresh) {
        const data = event.data
        if (typeof data.session === "string") sessions.add(data.session)
        const lease = data.lease
        if (lease && typeof lease === "object" && typeof (lease as { session?: unknown }).session === "string") sessions.add((lease as { session: string }).session)
        if (typeof data.id === "string") ids.add(data.id)
        if (typeof data.record === "string") ids.add(data.record)
      }
      const activity = readActivity(boardDir)
      for (const record of board.records()) {
        let linked = ids.has(record.id)
        if (!linked && sessions.size) {
          for (const event of board.events) {
            const lease = event.data.lease
            if (event.data.id === record.id && lease && typeof lease === "object" && sessions.has(String((lease as { session?: unknown }).session ?? ""))) linked = true
          }
        }
        if (!linked) continue
        const page = cardEvents(board.events, activity, record.id, { after: prev, limit: 500, roots: [root], roles: config.roles })
        for (const item of page.events) {
          for (const res of clients) {
            try { writeEvent(res, "event", { ...item, card: record.id }) } catch { clients.delete(res) }
          }
        }
      }
    } catch { /* a torn line is read on the next poll */ }
    finally { board?.close() }
  }

  const publish = (configChanged = false) => {
    const prevSeq = lastSeq
    let snap: ReturnType<typeof snapshot>
    try { snap = snapshot() } catch { snap = { broken: true } }
    if ("broken" in snap) {
      for (const res of clients) writeEvent(res, "error", { error: "journal" })
      return
    }
    const encoded = JSON.stringify(snap.views)
    const seq = snap.seq
    const hash = snap.hash
    if (configChanged || (seenSeq === seq && seenHash !== hash)) {
      seenSeq = seq
      seenHash = hash
      previous = encoded
      lastSeq = seq
      lastJournal = snap.journal
      for (const res of clients) {
        try { writeEvent(res, "reset", () => sseData(res, { seq })) } catch { clients.delete(res) }
      }
      return
    }
    if (seq === lastSeq && snap.journal === lastJournal) { previous = encoded; return }
    const journalOnly = seq === lastSeq
    const ids: string[] = []
    try {
      const board = Board.openReadOnly(logPath, config)
      for (const event of board.events) {
        if (event.seq <= lastSeq) continue
        const id = event.data.id ?? event.data.record
        if (typeof id === "string") ids.push(id)
      }
      board.close()
    } catch { /* chain already checked */ }
    let touched: string[] = [...SNAPSHOT_VIEWS]
    if (previous) {
      const before = JSON.parse(previous) as Record<string, unknown>
      touched = SNAPSHOT_VIEWS.filter((name) => JSON.stringify(before[name]) !== JSON.stringify(snap.views[name]))
    }
    previous = encoded
    lastSeq = seq
    lastJournal = snap.journal
    seenSeq = seq
    seenHash = hash
    if (!clients.size) return
    const payload = journalOnly ? { seq, ids: [] as string[], views: [] as string[], journal: snap.journal } : { seq, ids, views: touched, journal: snap.journal }
    for (const res of clients) {
      try { writeEvent(res, "changed", () => sseData(res, payload), seq) } catch { clients.delete(res) }
    }
    if (seq > prevSeq) pushCardEvents(prevSeq)
  }

  let debounce: ReturnType<typeof setTimeout> | undefined
  const schedule = () => {
    if (debounce) return
    debounce = setTimeout(() => { debounce = undefined; publish() }, DEBOUNCE_MS)
  }
  let watcher: FSWatcher | undefined
  let poll: ReturnType<typeof setInterval> | undefined; let beat: ReturnType<typeof setInterval> | undefined; let sandboxBeat: ReturnType<typeof setInterval> | undefined
  let inboxWatcher: FSWatcher | undefined
  let inboxPoll: ReturnType<typeof setInterval> | undefined
  let inboxDebounce: ReturnType<typeof setTimeout> | undefined
  const INBOX_POLL_MS = 2000
  const publishInbox = () => {
    const payload = inboxPayload()
    for (const res of clients) {
      try { writeEvent(res, "inbox", payload) } catch { clients.delete(res) }
    }
  }
  const scheduleInbox = () => {
    if (inboxDebounce) return
    inboxDebounce = setTimeout(() => { inboxDebounce = undefined; publishInbox() }, DEBOUNCE_MS)
  }
  let identity: { id: string; fingerprint: string } | undefined, configWatch: ReturnType<typeof watchConfig> | undefined
  const clicks = createClicks(() => (options.now ?? (() => new Date()))().getTime(), options.clickMax)
  const clock = () => options.now?.() ?? new Date()
  const json = (res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) => {
    clickReplies.get(res)?.({ status, body })
    return send(res, status, JSON.stringify(body), "application/json; charset=utf-8", extra)
  }
  const staleCard = (id: string, action: string, baseVersion: number | undefined): { code: "card_changed"; cardId: string; version: number; sentence: string } | undefined => {
    if (baseVersion === undefined) return
    const board = Board.openReadOnly(logPath, config)
    try {
      try { board.get(id) } catch { return }
      const version = cardVersion(board.events, id)
      if (version === baseVersion) return
      return { code: "card_changed", cardId: id, version, sentence: conflictSentence(board, id, action, clock()) }
    } finally { board.close() }
  }

  const readLimited = (req: IncomingMessage, limit: number) => new Promise<Buffer | null>((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let done = false
    const finish = (value: Buffer | null) => {
      if (done) return
      done = true
      resolve(value)
    }
    req.on("data", (chunk: Buffer) => {
      total += chunk.length
      if (total > limit) {
        req.destroy()
        finish(null)
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => finish(Buffer.concat(chunks)))
    req.on("error", (error) => { if (!done) reject(error) })
  })

  let boundPort = port; let remoteInvalid = opened.remoteInvalid; let unixSocket = Boolean(options.socketPath); let socketCleanup = () => {}; let closeBound = async (listening: typeof server) => { await new Promise<void>((r) => { listening.close(() => r()); listening.closeAllConnections?.() }) }; let socketUrl: string | undefined
  const refreshConfig = () => refreshRemoteConfig(boardDir, yamlStamp, () => configWatch?.reload())
  const getRemote = () => { refreshConfig(); return { remoteInvalid, remoteHosts: config.remote.hosts, allowHttpDecisions: config.remote.allow_http_decisions } }
  const writeCtx = (allowDeviceDecision: boolean) => ({ webToken: token, root, stateDir: options.stateDir, json, empty, getRemote, boundPort, listenHost: host, allowDeviceDecision, write, proxyToken, unixSocket })
  const decisionCtx = () => ({ json, empty, getRemote, write, boundPort, listenHost: host, proxyToken, unixSocket })
  const writeChecks = (req: IncomingMessage, res: ServerResponse, allowDeviceDecision = false) => authorizeWrite(req, res, writeCtx(allowDeviceDecision))
  const writeLimiter = createWriteLimiter(ACTION_LIMIT, ACTION_WINDOW_MS)
  const acceptWrite = (res: ServerResponse, auth: AuthContext = { kind: "web" }): boolean => !!writeLimiter.accept(auth) || (empty(res, 429), false)
  const chatView = (now: Date, writable = write) => {
    const waiting = waitingItems(boardDir)
    const overlay = inboxOverlay(boardDir, now)
    const { messages, proposals, resolutions } = chat.read()
    const board = Board.openReadOnly(logPath, config)
    try {
      const used = new Set(messages.map((message) => message.id))
      const pending = waiting.filter(({ item }) => item.action === "chat" && !used.has(item.id)).map(({ item }) => ({
        type: "message" as const, id: item.id, role: "user" as const, text: String(item.args.text ?? ""), at: item.created_at, pending: true,
      }))
      const audited = new Map<string, { state: "Applied" | "Refused"; reason?: string; recordId?: string }>()
      for (const { type, data } of board.events) {
        if (typeof data.proposalId !== "string") continue
        if (type === "inbox_refused") audited.set(data.proposalId, { state: "Refused", reason: (data.error as { code?: string } | undefined)?.code })
        else {
          const recordId = typeof data.id === "string" && /^[A-Z]{1,4}-\d+$/.test(data.id) ? data.id : audited.get(data.proposalId)?.recordId
          audited.set(data.proposalId, { state: "Applied", ...(recordId ? { recordId } : {}) })
        }
      }
      const visible = [...messages, ...pending]
      return {
        session: chat.session,
        messages: visible,
        suggestions: visible.length ? [] : chatSuggestions(board, now),
        proposals: proposals.map((proposal) => {
          const known = typeof proposal.fields.id === "string" && /^[A-Z]{1,4}-\d+$/.test(proposal.fields.id) ? proposal.fields.id : undefined
          const terminal = resolutions.get(proposal.id) ?? audited.get(proposal.id)
          if (terminal) {
            const recorded = "recordId" in terminal ? terminal.recordId : undefined
            const appliedId = terminal.state === "Applied" ? (recorded ?? known) : undefined
            return { ...proposal, state: terminal.state, ...(terminal.reason ? { reason: terminal.reason } : {}), ...(appliedId ? { appliedId } : {}) }
          }
          const queued = overlay.items.find((item) => item.proposalId === proposal.id)
          if (queued?.state === "refused") return { ...proposal, state: "Refused", reason: queued.error?.code }
          if (queued?.state === "done") return { ...proposal, state: "Applied", ...(known ? { appliedId: known } : {}) }
          if (queued?.state === "queued") {
            if (isQueuedStalled(now.getTime() - queued.ageMs, now.getTime(), overlay.writer.alive)) return { ...proposal, state: "Stalled", reason: "waiting_for_writer" }
            return { ...proposal, state: "Queued" }
          }
          if (Date.parse(proposal.expiresAt) <= now.getTime()) return { ...proposal, state: "expired", reason: "expired" }
          if (targetChanged(board, proposal)) return { ...proposal, state: "Stale", reason: "target_changed" }
          return { ...proposal, state: "Pending" }
        }),
        turn: chatTurnState(visible), write: writable,
      }
    } finally { board.close() }
  }

  const handleWrite = async (req: IncomingMessage, res: ServerResponse, isChat: boolean) => {
    const fail = (status: number) => empty(res, status)
    const auth = writeChecks(req, res, !isChat)
    if (!auth) return
    if (isChat && !write) return fail(403)
    const type = String(req.headers["content-type"] ?? "")
    if (!/^application\/json(?:\s*;\s*charset=\S+)?$/i.test(type)) return fail(415)
    const chunked = String(req.headers["transfer-encoding"] ?? "").toLowerCase().includes("chunked")
    if (chunked) return fail(413)
    const length = req.headers["content-length"]
    if (length !== undefined) {
      const bytes = Number(length)
      if (!Number.isFinite(bytes) || bytes < 0 || bytes > ACTION_MAX) return fail(413)
    }
    const raw = await readLimited(req, ACTION_MAX)
    if (raw === null) return fail(413)
    let parsed: unknown
    try { parsed = JSON.parse(raw.toString("utf8")) } catch { return json(res, 400, { error: "invalid" }) }
    const payload = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
    if (!isChat && !checkDeviceActionPolicy(req, res, auth, payload, decisionCtx())) return
    const clickId = readClick(payload.clickId)
    if (clickId === false) return json(res, 400, { error: "invalid" })
    const baseVersion = readBase(payload.baseVersion)
    if (baseVersion === false) return json(res, 400, { error: "invalid" })
    delete payload.clickId
    const keepBase = payload.action === "context_edit" || payload.action === "context_save"
    const cardBase = keepBase ? undefined : baseVersion
    if (!keepBase) delete payload.baseVersion
    const refund = writeLimiter.accept(auth)
    if (!refund) return empty(res, 429)
    const meta = { ...(typeof clickId === "string" ? { click: clickId } : {}), ...(typeof cardBase === "number" ? { baseVersion: cardBase } : {}) }
    const clickBucket: "owner" | "device" = auth.kind === "device" ? "device" : "owner"; const clickKey = typeof clickId === "string" && auth.kind === "device" ? `d:${auth.device.id}:${clickId}` : clickId
    if (typeof clickKey === "string") {
      let prior = clicks.take(clickKey, clickBucket)
      while (prior) {
        const done = await prior
        const live = writeChecks(req, res, !isChat)
        if (!live || (!isChat && !checkDeviceActionPolicy(req, res, live, payload, decisionCtx()))) { refund(); return }
        if (done.status === 401 || done.status === 403 || done.status === 503) { prior = clicks.take(clickKey, clickBucket); continue }
        if (done.empty) return empty(res, done.status)
        return json(res, done.status, done.body)
      }
      let settled = false
      clickReplies.set(res, (done) => { if (!settled) { settled = true; clicks.finish(clickKey, done, clickBucket) } })
    }
    {
      const guard = Board.openReadOnly(logPath, config)
      try {
        const refusal = guard.formatRefusal()
        if (refusal) return json(res, 409, { error: refusal.code, message: refusal.message, next: refusal.next })
      } finally { guard.close() }
    }
    const auth2 = writeChecks(req, res, !isChat)
    if (!auth2) { refund(); return }
    if (!isChat && !checkDeviceActionPolicy(req, res, auth2, payload, decisionCtx())) { refund(); return }
    if (isChat) {
      if (Object.keys(payload).length !== 1 || !isChatText(payload.text)) return json(res, 400, { error: "invalid" })
      const queued = deposit(boardDir, "chat", { text: payload.text }, undefined, new Date(), "web")
      return json(res, 202, { queued: queued.name, requestId: queued.item.id })
    }
    if (!write) return payload.proposalId === undefined ? empty(res, 405, { Allow: "GET, HEAD" }) : fail(403)
    let lock
    try { lock = acquireLock(join(boardDir, "inbox")) } catch (error) {
      if (error instanceof LockHeld) { refund(); return json(res, 503, { error: "busy" }, { "Cache-Control": "no-store", "Retry-After": "1" }) }
      throw error
    }
    const recheck = () => { const live = writeChecks(req, res, !isChat); if (!live || (!isChat && !checkDeviceActionPolicy(req, res, live, payload, decisionCtx()))) { refund(); return false } return true }
    try { return await queueAction(req, res, auth, payload, meta, recheck, refund) }
    finally {
      lock.release()
      if (!res.headersSent) clickReplies.get(res)?.({ status: 500, empty: true })
      clickReplies.delete(res)
    }
  }
  const publishDeposit = async (req: IncomingMessage, res: ServerResponse, auth: AuthContext, payload: Record<string, unknown>, recheck: () => boolean, run: () => void, refund: () => void) => {
    const raw = typeof req.headers.authorization === "string" && req.headers.authorization.startsWith("Bearer obd_") ? req.headers.authorization.slice(7) : undefined
    if (auth.kind !== "device" || !raw) { if (!recheck()) return; run(); return }
    let deposited = false
    await commitDeviceDeposit(root, options.stateDir, raw, res, json, empty, () => checkDeviceActionPolicy(req, res, auth, payload, decisionCtx()), () => { deposited = true; run() })
    if (!deposited) refund()
  }
  const queueChoice = async (req: IncomingMessage, res: ServerResponse, auth: AuthContext, payload: Record<string, unknown>, meta: { click?: string; baseVersion?: number }, recheck: () => boolean, refund: () => void) => {
    const { id, option, hash, note } = payload
    if (typeof id !== "string" || typeof option !== "string" || typeof hash !== "string" ||
      (note !== undefined && typeof note !== "string")) return json(res, 400, { error: "invalid" })
    const board = Board.openReadOnly(logPath, config)
    try {
      const record = board.get(id)
      const reason = record.run.pending?.reason
      if (!reason) return json(res, 409, { error: "stale_approval" })
      const now = new Date()
      const group = reason.groupKey
        ? (viewsFromBoard(board, { view: "needs", now }).needs as { items: { id: string; sameAs?: string[]; sameAsHash?: string }[] })
          .items.find((item) => item.id === id)
        : undefined
      if ((reason.groupKey && !group) || hash !== (group?.sameAsHash ?? pendingHash(record)))
        return json(res, 409, { error: "stale_approval" })
      const text = note?.replace(/\p{Cc}+/gu, " ").trim()
      const choice = !reason.options?.length && (option === "approve" || option === "reject" || option === "requeue")
        ? { action: option, note: text }
        : choiceOf(record, option, text)
      if (choice.action === "reject" && !choice.note) return json(res, 400, { error: "note_required" })
      const members = [record, ...(group?.sameAs ?? []).map((member) => board.get(member))]
      for (const member of members) checkChoice(member, choice.action, choice.note)
      const waiting = waitingItems(boardDir).find(({ item }) =>
        ["approve", "reject", "requeue", "cancel"].includes(item.action) && members.some((member) => member.id === item.args.id))
      if (waiting) return json(res, 409, { error: "already_queued", action: waiting.item.action, requestId: waiting.item.id })
      const changed = staleCard(id, choice.action, meta.baseVersion)
      if (changed) return json(res, 409, changed)
      return await publishDeposit(req, res, auth, payload, recheck, () => {
        const [lead] = members.map((member) => deposit(boardDir, choice.action,
          { id: member.id, note: choice.note, choice: true }, decisionSeen(member), now, "web", undefined, meta.click || meta.baseVersion !== undefined ? meta : undefined))
        json(res, 202, { queued: lead!.name, requestId: lead!.item.id })
      }, refund)
    } catch (error) {
      if (!(error instanceof BoardError)) throw error
      const status = error.code === "not_found" ? 404 : error.code === "stale_approval" || error.code === "not_requeueable" ? 409 : 400
      return json(res, status, { error: error.code, message: error.message })
    } finally { board.close() }
  }
  const queueAction = async (req: IncomingMessage, res: ServerResponse, auth: AuthContext, payload: Record<string, unknown>, meta: { click?: string; baseVersion?: number }, recheck: () => boolean, refund: () => void) => {
    const { action: name, proposalId, via, ...fields } = payload
    if (name === "proposal_reject") {
      if (via !== "web" || typeof proposalId !== "string" || Object.keys(fields).length !== 0) return json(res, 400, { error: "invalid" })
      const stored = chatView(new Date()).proposals.find((item) => item.id === proposalId)
      if (!stored || stored.state === "expired") return json(res, 409, { error: stored ? "expired" : "stale_proposal" })
      if (stored.state === "Stale") return json(res, 409, { error: "stale_proposal" })
      if (stored.state !== "Pending") return json(res, 409, { error: "already_queued" })
      chat.resolve(proposalId, "Rejected")
      return json(res, 200, { state: "Rejected" })
    }
    let proposal: Proposal | undefined
    if (proposalId !== undefined) {
      if (typeof proposalId !== "string" || via !== "web" || refusesAnswer(chat, proposalId)) return json(res, 400, { error: "invalid" })
      const stored = chatView(new Date()).proposals.find((item) => item.id === proposalId)
      if (!stored || stored.state === "expired") return json(res, 409, { error: stored ? "expired" : "stale_proposal" })
      if (stored.state === "Stale") return json(res, 409, { error: "stale_proposal" })
      if (stored.state !== "Pending") return json(res, 409, { error: "already_queued" })
      if (stored.action !== name || !isDeepStrictEqual(stored.fields, fields)) return json(res, 409, { error: "proposal_mismatch" })
      proposal = stored
    }
    if (name === "choose" && !proposal) return queueChoice(req, res, auth, payload, meta, recheck, refund)
    const action = actionFrom(payload)
    if ("error" in action) return json(res, 400, { error: action.error, ...(action.message ? { message: action.message } : {}), ...(action.field ? { field: action.field } : {}) })
    const target = actionCardId(logPath, config, action.action, action.args)
    if (target === false) return json(res, 400, { error: "selector_conflict", field: "seq" })
    if (typeof target === "string") {
      const changed = staleCard(target, action.action, meta.baseVersion)
      if (changed) return json(res, 409, changed)
    }
    if (action.action === "note_delete" && !existsSync(join(boardDir, "notes", `${String(action.args.id)}.md`)))
      return json(res, 404, { error: "not_found" })
    if ((action.action === "context_edit" || action.action === "context_save") && contextVersion(boardDir).version !== action.args.baseVersion)
      return json(res, 409, { error: "context_stale", message: "Context changed since you loaded it.", next: "reload" })
    if (action.action === "rule_change" && action.args.version !== rulesVersion(boardDir))
      return json(res, 409, { error: "stale_rules", message: "The rules file changed." })
    if (action.action === "approve" || action.action === "reject") {
      const board = Board.openReadOnly(logPath, config)
      try {
        let record; try { record = board.get(String(action.args.id)) } catch (error) {
          if (!(error instanceof BoardError) || error.code !== "not_found") throw error
          return proposal ? json(res, 409, { error: "stale_proposal" }) : json(res, 404, { error: "not_found" })
        }
        const step = stepLabel(record.flow[record.run.pos]) ?? "", seen = action.seen, hash = pendingHash(record)
        if (proposal?.targetHash && proposal.targetHash !== hash) return json(res, 409, { error: "stale_proposal" })
        if (record.run.phase !== "awaiting_approval" || !record.run.pending || !seen || seen.phase !== record.run.phase || seen.step !== step || seen.pendingHash !== hash) return json(res, 409, { error: "stale_approval" })
      } finally { board.close() }
    }
    if (action.action === "runner_resume" && action.args.model !== undefined && typeof action.args.role === "string") {
      const board = Board.openReadOnly(logPath, config)
      try { assertResumeModel(board, action.args.role, action.args.model) } catch (error) {
        if (!(error instanceof BoardError) || (error.code !== "schema_invalid" && error.code !== "independence")) throw error
        return json(res, error.code === "schema_invalid" ? 400 : 409, { error: error.code, message: error.message })
      } finally { board.close() }
    }
    const decisionAction = action.action === "approve" || action.action === "reject" || action.action === "requeue"
    if (proposal || decisionAction || action.action === "start") {
      const targetId = typeof action.args.id === "string" ? action.args.id : undefined
      const wantHash = action.seen?.pendingHash
      for (const waiting of waitingItems(boardDir)) {
        const otherId = typeof waiting.item.args.id === "string" ? waiting.item.args.id : undefined
        if (targetId !== undefined && otherId === targetId
          && (proposal || waiting.item.proposalId || (decisionAction && (waiting.item.action !== action.action || waiting.item.args.choice === true))))
          return json(res, 409, { error: "already_queued", action: waiting.item.action, requestId: waiting.item.id })
        if ((!proposal && !decisionAction) || waiting.item.via !== "web") continue
        if (waiting.item.action !== action.action) continue
        if (otherId !== targetId) continue
        const haveHash = waiting.item.seen?.pendingHash
        if (haveHash !== wantHash) continue
        return proposal
          ? json(res, 409, { error: "already_queued", requestId: waiting.item.id })
          : json(res, 200, { duplicate: true, requestId: waiting.item.id })
      }
    }
    let seen = action.seen
    if (proposal?.targetHash && !seen) {
      const board = Board.openReadOnly(logPath, config)
      try {
        if (targetChanged(board, proposal)) return json(res, 409, { error: "stale_proposal" })
        const record = board.get(String(action.args.id))
        seen = { phase: record.run.phase, step: stepLabel(record.flow[record.run.pos]) ?? "", pendingHash: proposal.targetHash }
      } finally { board.close() }
    }
    if ((action.action === "save_view" || action.action === "delete_view") && typeof action.args.base === "string" && action.args.base !== viewsRev(boardDir))
      return json(res, 409, { error: "stale", message: "Saved views changed. Reload and try again." })
    let warning: string | undefined
    if (action.action === "file" && action.args.kind === "task") {
      let next = "T-1", cited = false
      try {
        const board = Board.openReadOnly(logPath, config)
        try {
          next = `T-${board.records().filter((record) => record.kind === "task").length + 1}`
          cited = Boolean(specCite(action.args.kind, action.args.cites, action.args.links, (id) => board.get(id).kind).cites?.length)
        } finally { board.close() }
      } catch { cited = Array.isArray(action.args.cites) && Boolean(action.args.cites.length) }
      if (!cited) try { warning = bareTaskWarning({ id: next, kind: "task", flow: selectWorkflow(config, { kind: "task", ...(typeof action.args.workflow === "string" ? { workflow: action.args.workflow } : {}), ...(typeof action.args.domain === "string" ? { domain: action.args.domain } : {}) }).flow }) } catch { /* an unknown workflow is refused when the item is applied */ }
    }
    const args = action.action === "overrule" && typeof target === "string" ? { ...action.args, id: target } : action.args
    return await publishDeposit(req, res, auth, payload, recheck, () => {
      const queued = deposit(boardDir, action.action, args, seen, new Date(), "web", proposal?.id, meta.click || meta.baseVersion !== undefined ? meta : undefined)
      json(res, 202, { queued: queued.name, requestId: queued.item.id, ...(warning ? { warning } : {}) })
    }, refund)
  }

  const handleCancel = (req: IncomingMessage, res: ServerResponse, requestId: string) => {
    if (!writeChecks(req, res)) return
    const result = cancelInboxItem(boardDir, requestId)
    if (result === "bad_id") return json(res, 400, { error: "invalid" })
    if (result === "not_found") return json(res, 404, { error: "not_found" })
    if (result === "not_cancellable") return json(res, 409, { error: "not_cancellable" })
    return json(res, 200, { cancelled: true })
  }

  const inboxPayload = () => {
    const overlay = inboxOverlay(boardDir, new Date())
    const drift = options.version !== undefined && options.plugin
      ? pluginDrift(root, { version: options.version, plugin: options.plugin })
      : undefined
    return {
      ...overlay,
      ...(drift ? { drift: { installed: drift.installed, current: drift.current } } : {}),
    }
  }

  const noteSettings = (files: string[], keys: string[]) => {
    try {
      const cfg = loadConfig(boardDir)
      const board = Board.open(logPath, cfg)
      try { board.note("settings_saved", { files, keys, via: "web" }) } finally { board.close() }
    } catch { /* the journal is locked or not there yet */ }
  }
  const handleSettings = async (req: IncomingMessage, res: ServerResponse, pause: boolean) => {
    if (!writeChecks(req, res)) return
    if (!write) return empty(res, 405, { Allow: "GET, HEAD" })
    const raw = await readLimited(req, 262144)
    if (raw === null) return empty(res, 413)
    let payload: Record<string, unknown>
    try {
      const parsed = JSON.parse(raw.toString("utf8")) as unknown
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json(res, 400, { error: "invalid" })
      payload = parsed as Record<string, unknown>
    } catch { return json(res, 400, { error: "invalid" }) }
    if (pause) {
      if (typeof payload.paused !== "boolean" || Object.keys(payload).length !== 1) return json(res, 400, { error: "invalid" })
      if (!writeChecks(req, res)) return
      return json(res, 200, setPaused(root, payload.paused))
    }
    const files = payload.files
    const changes = payload.changes
    if ((files !== undefined && (!files || typeof files !== "object" || Array.isArray(files))) || !Array.isArray(changes))
      return json(res, 400, { error: "invalid" })
    if (!writeChecks(req, res)) return
    try {
      const result = writeSettings(root, {
        files: files as Record<string, string> | undefined,
        changes: changes as { key: string; value?: unknown; reset?: boolean }[],
        dryRun: payload.dryRun === true,
      })
      if (payload.dryRun !== true && result.files.length)
        noteSettings(result.files.map((file) => file.path), changes.flatMap((change) => typeof (change as { key?: unknown }).key === "string" ? [(change as { key: string }).key] : []))
      return json(res, 200, result)
    } catch (error) {
      if (!(error instanceof SettingsError)) throw error
      const status = error.code === "settings_stale" || error.code === "settings_unreadable" ? 409 : 400
      return json(res, status, {
        error: error.code,
        ...(error.file ? { file: error.file } : {}),
        ...(error.version ? { version: error.version } : {}),
        ...(error.key ? { key: error.key } : {}),
        message: error.message,
      })
    }
  }

  const server = createServer((req, res) => {
    const fail = (status: number, extra?: Record<string, string>) => empty(res, status, extra)
    try {
      const bound = server.address()
      boundPort = typeof bound === "object" && bound ? bound.port : port; refreshRemoteConfig(boardDir, yamlStamp, () => configWatch?.reload())
      const method = req.method ?? "GET"; const url = req.url ?? ""; const q = url.indexOf("?"); const path = q === -1 ? url : url.slice(0, q)
      const isPairPath = path === "/api/pair/start" || path === "/api/pair/cancel" || path === "/api/pair/exchange" || path === "/api/pair/identity"; const isDevicePath = path === "/api/devices" || path.startsWith("/api/devices/"); const nostore = isPairPath || isDevicePath ? { "Cache-Control": "no-store" } : undefined
      const search = new URLSearchParams(q === -1 ? "" : url.slice(q + 1)); const localReq = isLocalRequest(req.headers, boundPort, host, req.socket?.remoteAddress); const canWrite = write && !remoteInvalid && config.remote.hosts.length === 0 && localReq
      if (!isPairPath && !isAllowedRequest(req.headers, boundPort, host, config.remote.hosts, req.socket?.remoteAddress, unixSocket)) return fail(403)
      if (url.length > URL_MAX) return fail(414, nostore)
      if (search.has("token") || search.has("t") || /(?:^|[?&])(?:token|t)=/.test(url)) return fail(401, nostore)
      if (handleCorsPreflight(method, path, req, res, { root, stateDir: options.stateDir, empty })) return; const transportState = () => { refreshRemoteConfig(boardDir, yamlStamp, () => configWatch?.reload()); return { remoteHosts: config.remote.hosts, remoteInvalid } }
      if (handlePairRoute(method, path, req, res, { root, webToken: token, boundPort, boundAddress: typeof bound === "object" && bound ? bound.address : host, listenHost: host, remoteHosts: config.remote.hosts, remoteInvalid, getTransportState: transportState, stateDir: options.stateDir, pairing, pairSocketError: checkSandbox, proxyToken, unixSocket, getIdentity: () => (identity ?? (() => { try { return (identity = loadInstanceIdentity(root, { stateDir: options.stateDir })) } catch (error) { if (!(error instanceof Error) || !/not registered/.test(error.message)) throw error; return { id: "unavailable", fingerprint: "0".repeat(64) } } })()), json, empty })) return
      if (handleDeviceRoute(method, path, req, res, { root, stateDir: options.stateDir, webToken: token, boundPort, listenHost: host, json, empty, onRevoke: deviceStreams.revoke })) return
      if (isPairPath && !isAllowedRequest(req.headers, boundPort, host, config.remote.hosts, req.socket?.remoteAddress, unixSocket)) return fail(403, { "Cache-Control": "no-store" })
      if (method === "PUT" && path === "/api/attachment") {
        void putAttachment(req, res, { boardDir, logPath, config, write, json, empty, writeChecks, acceptWrite, writeAllowed: () => !!writeChecks(req, res) }).catch(() => { if (!res.headersSent) empty(res, 500) })
        return
      }
      if (method === "POST" && path === "/api/attachments/commit") {
        void postAttachmentCommit(req, res, { root, boardDir, write, json, empty, writeChecks, acceptWrite, writeAllowed: () => !!writeChecks(req, res), readLimited }).catch(() => { if (!res.headersSent) empty(res, 500) })
        return
      }
      if ((method === "PUT" && path === "/api/settings") || (method === "POST" && path === "/api/settings/pause")) {
        void handleSettings(req, res, method === "POST").catch(() => { if (!res.headersSent) empty(res, 500) })
        return
      }
      if (method === "POST" && (path === "/api/files/archive" || path === "/api/files/restore" || path === "/api/files/delete")) { void handleFilesWrite(path, req, res, { root, readBody: (r) => readLimited(r, 64 * 1024), writeChecks: (r, s) => { const a = writeChecks(r, s); if (!a) return false; if (!write) { fail(405, { Allow: "GET, HEAD" }); return false } return acceptWrite(s) }, json }).catch(() => { if (!res.headersSent) empty(res, 500) }); return }
      if (method === "POST" && (path === "/api/chat" || path === "/api/action")) { void handleWrite(req, res, path === "/api/chat").catch(() => { if (!res.headersSent) empty(res, 500) }); return }
      const rejectedRetry = /^\/api\/inbox\/rejected\/([^/]+)\/retry$/.exec(path)
      const rejectedDrop = /^\/api\/inbox\/rejected\/([^/]+)$/.exec(path)
      const cancel = /^\/api\/inbox\/([^/]+)$/.exec(path)
      const openWrite = () => writeChecks(req, res) ? (write ? acceptWrite(res) : (fail(405, { Allow: "GET, HEAD" }), false)) : false
      if (method === "POST" && rejectedRetry) {
        if (!openWrite()) return
        let id = rejectedRetry[1]!
        try { id = decodeURIComponent(id) } catch { return json(res, 400, { error: "invalid" }) }
        const result = retryRejected(boardDir, id)
        if (result.status === "retried") return json(res, 200, { retried: true, name: result.name })
        if (result.status === "not_found") return json(res, 404, { error: "not_found" })
        if (result.status === "invalid") return json(res, 409, { error: "invalid" })
        return json(res, 400, { error: "invalid" })
      }
      if (method === "DELETE" && rejectedDrop) {
        if (!openWrite()) return
        let id = rejectedDrop[1]!
        try { id = decodeURIComponent(id) } catch { return json(res, 400, { error: "invalid" }) }
        const result = dismissRejected(boardDir, id)
        if (result === "bad_id") return json(res, 400, { error: "invalid" })
        if (result === "not_found") return json(res, 404, { error: "not_found" })
        return json(res, 200, { dismissed: true })
      }
      if (method === "DELETE" && cancel) {
        if (!openWrite()) return
        handleCancel(req, res, cancel[1]!)
        return
      }
      if (method !== "GET" && method !== "HEAD") return fail(405, { Allow: "GET, HEAD" })
      let decoded = path
      try {
        decoded = decodeURIComponent(path)
      } catch {
        decoded = ""
      }
      if (!/^\/api\/session\/[^/]+\/log$/.test(path) && (path.toLowerCase().includes("%2e%2e") || decoded.includes("..") || decoded.includes("\\"))) return fail(404)
      const length = req.headers["content-length"]
      const bytes = length === undefined ? 0 : Number(length)
      const chunked = String(req.headers["transfer-encoding"] ?? "").toLowerCase().includes("chunked")
      if (chunked || (Number.isFinite(bytes) && bytes > 0)) return fail(413)
      if (path === "/next" || path === "/next.js" || path === "/next.css") {
        res.writeHead(302, { ...SECURITY, Location: path === "/next" ? "/" + (q === -1 ? "" : url.slice(q)) : "/app" + path.slice("/next".length), "Cache-Control": "no-store" })
        res.end()
        return
      }
      if (serveLegacy(res, path, pageAssets, send)) return
      if (path === "/favicon.ico") return empty(res, 204); if (serveExpo(req, res, path)) return
      const auth = authenticateRequest(req, res, { webToken: token, root, stateDir: options.stateDir, json, empty }); if (!auth) return; applyDeviceCors(req, res, path, auth); if (path === "/api/notifications") return handleNotificationsRoute(res, search, { root, logPath, json })
      if (path === "/api/instance") return json(res, 200, instancePayload({ root, version: options.version, write: canWrite && auth.kind === "web", decide: canDecide({ auth, write, remoteInvalid, canWrite, secureTransport: isSecureDecisionTransport(req, config.remote.hosts, boundPort, host, proxyToken, unixSocket), allowHttpDecisions: config.remote.allow_http_decisions }), httpDecisions: write && !remoteInvalid && config.remote.allow_http_decisions, remoteHosts: config.remote.hosts, identity: (identity ?? (() => { try { return (identity = loadInstanceIdentity(root, { stateDir: options.stateDir })) } catch (error) { if (!(error instanceof Error) || !/not registered/.test(error.message)) throw error; return { id: "unavailable", fingerprint: "0".repeat(64) } } })()), pairingReady: !checkSandbox() }))
      const preview = /^\/api\/attachment\/([^/]+)\/preview$/.exec(path)
      if (preview) {
        void servePreview(req, res, boardDir, preview[1]!, undefined, { readOnly: !localReq || config.remote.hosts.length > 0 || remoteInvalid || auth.kind !== "web", allowWrite: () => { refreshRemoteConfig(boardDir, yamlStamp, () => configWatch?.reload()); return auth.kind === "web" && localReq && !remoteInvalid && config.remote.hosts.length === 0 } }).catch(() => { if (!res.headersSent) empty(res, 500) })
        return
      }
      if (path === "/api/attachments/storage") return json(res, 200, storagePayload(root, boardDir, canWrite && auth.kind === "web"))
      const attachment = /^\/api\/attachment\/([^/]+)$/.exec(path)
      if (attachment) return getAttachment(req, res, boardDir, attachment[1]!)
      if (path === "/api/chat") return json(res, 200, chatView(new Date(), canWrite && auth.kind === "web"))
      if (path === "/api/settings") return json(res, 200, settingsPayload(root))
      if (path === "/api/models") { void modelsPayload(root, process.env, config).then((body) => json(res, 200, body), () => { if (!res.headersSent) empty(res, 500) }); return }
      if (path === "/api/rules") return json(res, 200, rulesApi(boardDir, logPath, config))
      if (path === "/api/files") return handleFilesRead(res, root, canWrite && auth.kind === "web", json)
      if (path === "/api/context") return json(res, 200, contextPayload(boardDir, logPath, config))
      if (path === "/api/views") {
        return json(res, 200, { builtin: [{ name: BUILTIN_VIEW, query: "" }], saved: readSavedViews(boardDir), rev: viewsRev(boardDir) })
      }
      if (path === "/api/setup") {
        const board = Board.openReadOnly(logPath, config)
        try { return json(res, 200, setupView(board)) } finally { board.close() }
      }
      if (path === "/api/health" || path === "/api/next") {
        const board = Board.openReadOnly(logPath, config)
        try {
          const now = new Date()
          return json(res, 200, path === "/api/health" ? boardHealth(board, now) : { items: boardNext(board, now) })
        } finally { board.close() }
      }
      if (path === "/api/pulse") {
        const board = Board.openReadOnly(logPath, config)
        try { return json(res, 200, pulseFromBoard(board, new Date())) } finally { board.close() }
      }
      if (path === "/api/inbox") {
        return send(res, 200, JSON.stringify(inboxPayload()), "application/json; charset=utf-8")
      }
      if (path === "/api/snapshot") {
        const snap = snapshot({ since: search.get("since") ?? undefined })
        if ("broken" in snap) return send(res, 200, JSON.stringify({ version: 1, error: "journal" }), "application/json; charset=utf-8")
        return send(res, 200, JSON.stringify("write" in snap ? clientSnap(snap, !(canWrite && auth.kind === "web")) : snap), "application/json; charset=utf-8")
      }
      if (path === "/api/board") {
        const board = Board.openReadOnly(logPath, config)
        try {
          return json(res, 200, stampBoard(board, boardTab(board, {
            now: new Date(),
            scope: search.get("scope") ?? undefined,
            q: search.get("q") ?? undefined,
            epic: search.get("epic") ?? undefined,
            agent: search.get("agent") ?? undefined,
            type: search.get("type") ?? undefined,
            blocked: search.get("blocked") === "1", done: search.get("done") ?? undefined, archived: search.get("archived") === "1",
          })))
        } finally { board.close() }
      }
      const view = /^\/api\/view\/([A-Za-z0-9_-]+)$/.exec(decoded)
      if (view) {
        const nRaw = search.get("n")
        const nNum = nRaw === null || nRaw === "" ? undefined : Number(nRaw)
        const n = nNum !== undefined && Number.isFinite(nNum) ? nNum : undefined
        const snap = snapshot({ view: view[1], kind: search.get("kind") ?? undefined, tag: search.get("tag") ?? undefined, role: search.get("role") ?? undefined, since: search.get("since") ?? undefined, n, status: search.get("status") ?? undefined })
        if ("missing" in snap || "broken" in snap) return send(res, 404, JSON.stringify({ error: "not_found" }), "application/json; charset=utf-8")
        const name = view[1]!
        return send(res, 200, JSON.stringify(!canWrite && snap.write ? clientSnap(snap, true).views[name] : snap.views[name]), "application/json; charset=utf-8")
      }
      const record = /^\/api\/record\/([A-Za-z0-9._-]{1,64})$/.exec(decoded)
      if (record) {
        const snap = snapshot({ view: "record", id: record[1] })
        if ("missing" in snap || "broken" in snap) return send(res, 404, JSON.stringify({ error: "not_found" }), "application/json; charset=utf-8")
        const view = snap.views.record as Record<string, unknown>
        const claimed = new Set<string>()
        const tools = readActivity(boardDir).filter((line) => {
          if (line.type === "end" || line.type === "claim") claimed.delete(line.session)
          if (line.type === "claim" && line.card === record[1]) claimed.add(line.session)
          return line.type === "tool" && typeof line.ok === "boolean" && (line.card === record[1] || claimed.has(line.session))
        })
        return send(res, 200, JSON.stringify({
          ...view, ...recordAttachments(logPath, config, record[1]!), ...(tools.length ? {
            stepCount: tools.length,
            steps: tools.slice(-50).map((line) => line.tool ?? "Tool call"),
          } : {}),
        }), "application/json; charset=utf-8")
      }
      if (trySessionLog(method, path, search, { boardDir, readOnly: !(canWrite && auth.kind === "web"), show: config.observability.show, roots: [root], keepDays: config.observability.keep_days, res, json, send })) return
      const sessionPath = /^\/api\/session\/([^/]{1,200})$/.exec(decoded)
      if (sessionPath) {
        configWatch?.reload()
        const showText = config.observability.show.includes("text")
        const id = decodeURIComponent(sessionPath[1]!)
        const lines = visibleActivity(readActivity(boardDir, { session: id }), showText)
        return json(res, 200, { id, text: showText, drawer: sessionView(lines, { showText, now: Date.now() }) })
      }
      if (path === "/api/agents") {
        const snap = snapshot({ view: "agents" })
        if ("broken" in snap) return send(res, 200, JSON.stringify({ version: 1, error: "journal" }), "application/json; charset=utf-8")
        if ("missing" in snap) return send(res, 404, JSON.stringify({ error: "not_found" }), "application/json; charset=utf-8")
        const agentsView = snap.views.agents as { live?: unknown; usageToday?: string }
        return json(res, 200, { agents: agentsView.live ?? [], avatarSeed: config.avatarSeed ?? (avatarFallback ??= fallbackAvatarSeed(root)), ...(agentsView.usageToday ? { usageToday: agentsView.usageToday } : {}) })
      }
      const cardPath = /^\/api\/cards\/([A-Za-z0-9._-]{1,64})\/events$/.exec(decoded)
      if (cardPath) {
        const id = cardPath[1]!
        const board = Board.openReadOnly(logPath, config)
        try {
          if (!board.records().some((record) => record.id === id)) return send(res, 404, JSON.stringify({ error: "not_found" }), "application/json; charset=utf-8")
          const afterRaw = search.get("after")
          const after = afterRaw !== null && /^-?\d+$/.test(afterRaw) ? Number(afterRaw) : undefined
          const limitRaw = search.get("limit")
          const limit = limitRaw !== null && /^\d+$/.test(limitRaw) ? Number(limitRaw) : undefined
          const page = cardEvents(board.events, readActivity(boardDir), id, { after, limit, roots: [root], roles: config.roles })
          return json(res, 200, { id, ...page })
        } finally { board.close() }
      }
      if (path === "/api/signals" || path === "/api/product/decisions") {
        const board = Board.openReadOnly(logPath, config)
        try {
          const view = path === "/api/signals"
            ? signalsView(board, new Date(), search.get("status"))
            : decisionsView(board, search.get("status"))
          if ("error" in view) return json(res, 400, { error: "invalid" })
          return json(res, 200, view)
        } finally { board.close() }
      }
      if (path === "/api/activity") {
        configWatch?.reload()
        if (search.has("range") || search.has("filter") || search.has("q") || search.has("cursor")) {
          const board = Board.openReadOnly(logPath, config)
          try {
            const part = viewsFromBoard(board, {
              now: new Date(), view: "activity",
              range: search.get("range") ?? undefined,
              filter: search.get("filter") ?? undefined,
              q: search.get("q") ?? undefined,
              cursor: search.get("cursor") ?? undefined,
            })
            const activity = part.activity as { range: string; filter: string; summary: unknown; problems: number; days: unknown; rows: unknown; cursor?: string }
            return json(res, 200, {
              range: activity.range,
              filter: activity.filter,
              summary: activity.summary,
              problems: activity.problems,
              days: activity.days,
              rows: activity.rows,
              ...(activity.cursor ? { cursor: activity.cursor } : {}),
            })
          } finally { board.close() }
        }
        const sinceRaw = search.get("since")
        const since = sinceRaw && Number.isFinite(Date.parse(sinceRaw)) ? new Date(sinceRaw) : undefined
        const session = search.get("session") || undefined
        const showText = config.observability.show.includes("text")
        return json(res, 200, { lines: visibleActivity(readActivity(boardDir, { since, session }), showText), text: showText })
      }
      if (path === "/api/stream") {
        if (method === "HEAD") {
          res.writeHead(200, { ...SECURITY, "Content-Type": "text/event-stream; charset=utf-8", "Connection": "keep-alive", "Content-Length": "0" })
          res.end()
          return
        }
        if (streams >= MAX_STREAMS) return fail(429)
        streams++
        clients.add(res); clientHeaders.set(res, { headers: req.headers, remoteAddress: req.socket?.remoteAddress })
        if (!localReq || auth.kind !== "web") remoteClients.add(res)
        if (auth.kind === "device") deviceStreams.add(auth.device.id, res)
        req.socket?.setTimeout(IDLE_MS)
        res.writeHead(200, { ...SECURITY, "Content-Type": "text/event-stream; charset=utf-8", "Connection": "keep-alive" })
        const done = () => { streams = Math.max(0, streams - 1); clients.delete(res); clientHeaders.delete(res) }
        req.on("close", done)
        const current = snapshot()
        if ("broken" in current) { writeEvent(res, "error", { error: "journal" }); return }
        const last = req.headers["last-event-id"]
        const after = search.get("after")
        const differs = (value: string | undefined) => {
          if (value === undefined || value === "") return false
          const n = Number(value)
          return !Number.isInteger(n) || n !== current.seq
        }
        const asked = (typeof last === "string" && last !== "") || (after !== null && after !== "")
        const lastId = typeof last === "string" ? last : undefined
        const sameSeq = lastId !== undefined && lastId !== "" && Number(lastId) === current.seq && seenSeq === current.seq && seenHash !== current.hash
        const opening = Array.isArray(last) || sameSeq || (asked && (differs(lastId) || differs(after ?? undefined))) ? "reset" : "hello"
        writeEvent(res, opening, () => sseData(res, { seq: current.seq }))
        return
      }
      return send(res, 404, JSON.stringify({ error: "not_found" }), "application/json; charset=utf-8")
    } catch {
      if (!res.headersSent) empty(res, 500)
    }
  })
  server.requestTimeout = IDLE_MS
  server.timeout = IDLE_MS
  try {
  configWatch = attachRemoteWatch({ boardDir, agentsDir: join(root, ".opencode", "agents"), getConfig: () => config, setConfig: (next) => { config = next }, port: () => boundPort, listenHost: host, clients, clientHeaders, publish, warn: options.warn, setInvalid: (invalid) => { remoteInvalid = invalid }, initialFailure: opened.error, unixSocket }); refreshRemoteConfig(boardDir, yamlStamp, () => configWatch?.reload())
  const boundSock = await bindWebListener(server, { port, host, socketPath: options.socketPath, registryParent: options.registryParent }); unixSocket = boundSock.unixSocket; socketCleanup = boundSock.cleanup; closeBound = boundSock.close; if (boundSock.path) socketUrl = `unix://${boundSock.path}`; { const addr = server.address(); if (typeof addr === "object" && addr) boundPort = addr.port }
  const boot = snapshot()
  if (!("broken" in boot) && !("missing" in boot)) {
    lastSeq = boot.seq
    lastJournal = boot.journal
    previous = JSON.stringify(boot.views)
    seenSeq = boot.seq
    seenHash = boot.hash
  }
  try { watcher = watch(logDir, () => schedule()); watcher.unref() } catch { /* poll covers a missing watch */ }
  const activityDir = join(boardDir, "state", "activity")
  const actOffsets = new Map<string, number>()
  let actWatch: FSWatcher | undefined
  const takeActivity = (): ActivityLine[] => {
    let names: string[] = []
    try { names = readdirSync(activityDir).filter((name) => /^\d{4}-\d{2}-\d{2}\.ndjson$/.test(name)) }
    catch { return [] }
    const found: ActivityLine[] = []
    for (const name of names) {
      const path = join(activityDir, name)
      let text = ""
      try { text = readFileSync(path, "utf8") } catch { continue }
      const prev = actOffsets.get(path) ?? 0
      const start = text.length < prev ? 0 : prev
      const chunk = text.slice(start)
      const end = chunk.lastIndexOf("\n")
      if (end < 0) continue
      actOffsets.set(path, start + end + 1)
      for (const raw of chunk.slice(0, end).split("\n")) {
        if (!raw) continue
        try {
          const row = JSON.parse(raw) as ActivityLine
          if (row && typeof row.ts === "string" && typeof row.session === "string" && typeof row.type === "string") found.push(row)
        } catch { /* skip a torn line */ }
      }
    }
    return found
  }
  const publishActivity = () => {
    const showText = config.observability.show.includes("text")
    const lines = visibleActivity(takeActivity(), showText)
    if (!lines.length) return
    const all = visibleActivity(readActivity(boardDir), showText)
    const html = renderWorking(workingNow(all, {
      now: Date.now(), showText, titles: workTitles, waiting: workWaiting,
    }))
    const feed = mergeFeed([], all, { showText })
    for (const res of clients) {
      try { writeEvent(res, "activity", { lines, html, text: showText, feed }) } catch { clients.delete(res) }
    }
  }
  takeActivity()
  const armActivity = () => {
    if (actWatch) return
    try { actWatch = watch(activityDir, () => publishActivity()); actWatch.unref() } catch { /* the poll reads the directory once it exists */ }
  }
  armActivity()
  const logWatch = watchSessionLogs(boardDir, (event) => { refreshRemoteConfig(boardDir, yamlStamp, () => configWatch?.reload()); for (const res of clients) { try { writeEvent(res, "log", !write || remoteInvalid || config.remote.hosts.length > 0 || remoteClients.has(res) ? stripReadOnlyEvent(event, config.observability.show) : event) } catch { clients.delete(res) } } }, { readOnly: () => !write || remoteInvalid || config.remote.hosts.length > 0, roots: [root], show: () => config.observability.show })
  const chatStamp = () => {
    try {
      const stat = statSync(chat.path)
      return `${stat.ino}:${stat.size}:${stat.mtimeMs}`
    } catch { return "" }
  }
  const pollState = { key: sessionDirStamp(logDir), chat: chatStamp(), day: localDayStart(new Date()) }
  poll = setInterval(() => {
    try {
      for (const res of [...clients]) dropDevice(res); refreshRemoteConfig(boardDir, yamlStamp, () => configWatch?.reload()); const key = sessionDirStamp(logDir)
      if (key !== pollState.key) { pollState.key = key; schedule() }
      if (config.usage?.warn.tokens !== undefined || config.usage?.warn.cost !== undefined) {
        const day = localDayStart(new Date())
        if (day !== pollState.day) { pollState.day = day; publish(true) }
      }
      armActivity()
      publishActivity()
      const chatKey = chatStamp()
      if (chatKey !== pollState.chat) {
        pollState.chat = chatKey
        for (const res of clients) {
          try { writeEvent(res, "changed", () => sseData(res, { seq: lastSeq, ids: [], views: [], journal: lastJournal, chat: true })) }
          catch { clients.delete(res) }
        }
      }
    } catch { /* next poll */ }
  }, POLL_MS)
  poll.unref()
  mkdirSync(join(boardDir, "inbox"), { recursive: true })
  const inboxState = { key: inboxSignature(boardDir) }
  const onInboxChange = () => {
    try {
      const key = inboxSignature(boardDir)
      if (key === inboxState.key) return
      inboxState.key = key
      scheduleInbox()
    } catch { /* next tick */ }
  }
  try { inboxWatcher = watch(join(boardDir, "inbox"), { recursive: true }, () => onInboxChange()); inboxWatcher.unref() } catch {
    try { inboxWatcher = watch(join(boardDir, "inbox"), () => onInboxChange()); inboxWatcher.unref() } catch { /* poll covers it */ }
  }
  inboxPoll = setInterval(onInboxChange, INBOX_POLL_MS)
  inboxPoll.unref()
  beat = setInterval(() => { for (const res of clients) { if (dropDevice(res)) continue; res.write(`: ping\n\n`); res.socket?.setTimeout(IDLE_MS) } }, pingMs)
  beat.unref()
  const bound = server.address()
  const actual = typeof bound === "object" && bound ? bound.port : port
  const shownHost = loopback(host) ? "127.0.0.1" : host
  const boundAddress = typeof bound === "object" && bound ? bound.address : host
  const booted = await openPairSocket({ root, boardDir, host, boundAddress, actual, shownHost, token, options, pairing, proxyToken, json, empty, pairSockError, yamlStamp, reloadConfig: () => configWatch?.reload(), remoteState: () => ({ hosts: config.remote.hosts, invalid: remoteInvalid }), identityOf: () => identity, rememberIdentity: (value) => { identity = value }, checkSandbox, onDeviceRevoke: (id) => deviceStreams.revoke(id) })
  pairSock = booted.pairSock; pairSockError = booted.pairSockError; const url = socketUrl ?? booted.url; pairingWatch = true; sandboxBeat = publishWebRuntime({ root, boundAddress, actual, pingMs, options, pairing, pairSock, checkSandbox })
  if (options.open) await openUrl(url, { opener: options.opener, warn: options.warn })
  return {
    port: actual,
    stateDir: options.stateDir,
    token, pairToken: pairing.adminToken,
    write: write && !remoteInvalid && config.remote.hosts.length === 0,
    url,
    async close() {
      await pairSock!.close(); await pairing.closeAsync(); releaseBoardStateDir(root, pairing.ownerId); removeWebRuntime(root, pairing.ownerId, { stateDir: options.stateDir }); configWatch!.close()
      if (poll) clearInterval(poll)
      if (inboxPoll) clearInterval(inboxPoll)
      if (beat) clearInterval(beat); if (sandboxBeat) clearInterval(sandboxBeat)
      if (debounce) clearTimeout(debounce)
      if (inboxDebounce) clearTimeout(inboxDebounce)
      watcher?.close()
      actWatch?.close()
      logWatch.close()
      inboxWatcher?.close()
      for (const res of clients) res.end()
      await closeBound(server)
      socketCleanup()
    },
  }
  } catch (err) { try { configWatch?.close() } catch { /* closed */ } try { pairing.close() } catch { /* closed */ } try { await closeBound(server) } catch { /* not listening */ } socketCleanup(); if (pairSock) { try { await pairSock.close() } catch { /* closed */ } } releaseBoardStateDir(root, pairing.ownerId); throw err }
}
