process.env.TZ = "UTC"
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, mkdirSync, cpSync, readdirSync, rmSync } from "node:fs"
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Board } from "../src/store.ts"
import { loadConfig } from "../src/config.ts"

export function tmpBoard(now: () => Date = () => new Date()) {
  const dir = mkdtempSync(join(tmpdir(), "openboard-"))
  mkdirSync(join(dir, "log"), { recursive: true })
  cpSync(new URL("../templates/board", import.meta.url).pathname, join(dir, "b"), { recursive: true })
  const boardDir = join(dir, "b")
  mkdirSync(join(boardDir, "domains"), { recursive: true })
  // Code + projects domains (workflows and role-bearing domain.yaml). Growth/ops skeletons stay optional.
  for (const domain of ["engineering", "projects"]) {
    const base = new URL(`../templates/domains/${domain}`, import.meta.url).pathname
    cpSync(join(base, "workflows"), join(boardDir, "workflows"), { recursive: true })
    cpSync(join(base, "domain.yaml"), join(boardDir, "domains", `${domain}.yaml`))
  }
  const logPath = join(dir, "log", "events.ndjson")
  const open = () => Board.open(logPath, loadConfig(boardDir), now)
  return { dir, logPath, board: open(), reopen: open }
}
export function findChrome(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const candidates = [env.CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter((path): path is string => Boolean(path))
  return candidates.find((path) => existsSync(path))
}

export const A = { session: "s-builder", model: "openai/gpt-6.2-sol", agent: "builder" }
export const B = { session: "s-review", model: "anthropic/claude-opus-5-5", agent: "reviewer" }
export const PASS = { check: "npm test", exit_code: 0 }

/** A spec row filed, critiqued by a different family and approved, plus a task citing it. */
export function approvedSpecAndTask(t: ReturnType<typeof tmpBoard>, refs?: string[]) {
  const s = t.board.file({ kind: "spec_row", title: "Retries are bounded", refs }, "planner")
  t.board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }, s.id)
  t.board.submit("s-plan", s.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }, s.id)
  t.board.verify("s-crit", s.id, { verdict: "accept" })
  t.board.decide(s.id, "approve")
  t.board.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" }, s.id)
  const task = t.board.file({ kind: "task", title: "Bound retries", cites: [s.id] }, "planner")
  t.board.submit("s-split", s.id, { summary: "tasks" })
  return { s, task }
}

export const ROOT = new URL("..", import.meta.url).pathname
let builtOnce = false
export function built() {
  if (!builtOnce) execFileSync("node", [join(ROOT, "scripts/build.mjs")], { cwd: ROOT, stdio: "pipe" })
  builtOnce = true
  return join(ROOT, "dist")
}
export const tmp = () => mkdtempSync(join(tmpdir(), "openboard-t-"))

let leaseRegistryDir: string | undefined
export function shellLeaseRegistry(): string {
  if (!leaseRegistryDir) {
    leaseRegistryDir = mkdtempSync(join(tmpdir(), "openboard-lease-reg-"))
    mkdirSync(join(leaseRegistryDir, "shells"), { mode: 0o700 })
  }
  return leaseRegistryDir
}

/** An installed project (openboard init) and a runner for the CLI from source. */
export function tmpProject() {
  built()
  const dir = tmp()
  const cli = (args: string[], env: Record<string, string> = {}, cwd = dir) => {
    const child = { ...process.env, ...env }
    delete child.FORCE_COLOR
    delete child.NO_COLOR
    const r = spawnSync(process.execPath, [join(ROOT, "src/main.ts"), ...args], { cwd, encoding: "utf8", env: child })
    return { code: r.status, out: r.stdout + r.stderr }
  }
  return { dir, cli, log: join(dir, ".board/log/events.ndjson") }
}

// ---- project-management fixtures (OB4) ------------------------------------------------------------------------
export const RM = { session: "s-rm", model: "openai/gpt-6.2-sol", agent: "roadmapper" }
export const REL = { session: "s-rel", model: "openai/gpt-6.2-sol", agent: "releaser" }
export const CH = { session: "s-ch", model: "anthropic/claude-opus-5-5", agent: "challenger" }

/** Error code of a refusal, or "no_error". */
export const codeOf = (f: () => unknown): string => {
  try { f() } catch (e) { return (e as { code?: string }).code ?? String(e) }
  return "no_error"
}

type TB = ReturnType<typeof tmpBoard>
/** A task whose cited spec row is approved, so a builder may claim it. */
export function readyTask(t: TB, title = "task", fields?: Record<string, unknown>) {
  const s = t.board.file({ kind: "spec_row", title: `spec for ${title}` }, "planner")
  t.board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }, s.id)
  t.board.submit("s-plan", s.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }, s.id)
  t.board.verify("s-crit", s.id, { verdict: "accept" })
  t.board.decide(s.id, "approve")
  t.board.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" }, s.id)
  const task = t.board.file({ kind: "task", title, cites: [s.id], ...(fields ? { fields } : {}) }, "planner")
  t.board.submit("s-split", s.id, { summary: "tasks" })
  return task.id
}
/** A task that went through coding-task and is done (accepted by another family). */
export function doneTask(t: TB, title = "task", commitOf?: (id: string) => string) {
  const id = readyTask(t, title)
  t.board.claim("builder", A, id)
  t.board.submit(A.session, id, { evidence: PASS, commit: commitOf?.(id) })
  t.board.claim("reviewer", B, id)
  t.board.verify(B.session, id, { verdict: "accept" })
  assert.equal(t.board.get(id).status, "done")
  return id
}
/** An open task that is not done. */
export const openTask = (t: TB, title = "open task") => readyTask(t, title)
/** Drives a roadmap-change or release-prepare record through its steps up to the human gate. */
export function toGate(t: TB, id: string, who: typeof RM | typeof REL = RM, fields?: Record<string, unknown>) {
  const role = who.agent
  for (let i = 0; i < 2; i++) {
    const c = t.board.claim(role, who, id)
    assert.ok("record" in c && c.record.id === id, `${role} claims ${id}`)
    t.board.submit(who.session, id, i === 1 && fields ? { summary: "checked", fields } : { summary: i ? "checked" : "draft" })
  }
  const v = t.board.claim("challenger", CH, id)
  assert.ok("record" in v && v.verifies)
  t.board.verify(CH.session, id, { verdict: "accept" })
  assert.equal(t.board.get(id).run.phase, "awaiting_approval")
}
export const approveAll = (t: TB, id: string, who: typeof RM | typeof REL = RM) => { toGate(t, id, who); t.board.decide(id, "approve") }

export function fixturePids(...args: string[]): number[] {
  if (args.length === 0) return []
  const text = execFileSync("ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
  const pids: number[] = []
  for (const line of text.split("\n")) {
    const match = /^\s*(\d+)\s+\d+\s+(.*)$/.exec(line)
    if (!match) continue
    const tokens = match[2].split(/\s+/)
    if (args.some((arg) => tokens.includes(arg))) pids.push(Number(match[1]))
  }
  return pids
}

export async function waitFor(fn: () => boolean | Promise<boolean>, options?: { timeout?: number; interval?: number }): Promise<boolean> {
  const timeout = options?.timeout ?? 30_000
  const interval = options?.interval ?? 20
  const deadline = Date.now() + timeout
  for (;;) {
    if (await fn()) return true
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, interval))
  }
}

type InboxChild = {
  exitCode: number | null
  stdout?: { on(event: "data", listener: (chunk: string | Buffer) => void): unknown } | null
  stderr?: { on(event: "data", listener: (chunk: string | Buffer) => void): unknown } | null
}

function inboxDeposited(dir: string): boolean {
  try { return readdirSync(dir).some((name) => name.endsWith(".json")) } catch { return false }
}

export async function waitForInbox(dir: string, options?: { timeout?: number; child?: InboxChild }): Promise<boolean> {
  const child = options?.child
  let output = ""
  const take = (chunk: string | Buffer) => { output += typeof chunk === "string" ? chunk : chunk.toString("utf8") }
  child?.stdout?.on("data", take)
  child?.stderr?.on("data", take)
  return waitFor(async () => {
    if (inboxDeposited(dir)) return true
    if (child && child.exitCode !== null) {
      await new Promise((resolve) => setImmediate(resolve))
      if (inboxDeposited(dir)) return true
      throw new Error(output.trim() || "exited before depositing an inbox file")
    }
    return false
  }, { timeout: options?.timeout ?? 15_000, interval: 20 })
}

const THEME_PAINT = {
  dark: { background: "13,17,23", color: "230,237,243", colorScheme: "dark" },
  light: { background: "246,247,249", color: "20,24,31", colorScheme: "light" },
} as const

export function themeChannels(value: string): string {
  return (value.match(/\d+/g) ?? []).slice(0, 3).join(",")
}

export function themePaintMatches(theme: "dark" | "light", got: { background: string; color: string; colorScheme: string }): boolean {
  const want = THEME_PAINT[theme]
  return got.colorScheme.trim() === want.colorScheme && themeChannels(got.background) === want.background && themeChannels(got.color) === want.color
}

export function themeReadySource(theme: "dark" | "light"): string {
  const want = THEME_PAINT[theme]
  return `(() => {
    const channels = (value) => (String(value).match(/\\d+/g) || []).slice(0, 3).join(",")
    const body = getComputedStyle(document.body)
    const scheme = getComputedStyle(document.documentElement).colorScheme.trim()
    return document.documentElement.dataset.theme === ${JSON.stringify(theme)} && scheme === ${JSON.stringify(want.colorScheme)} && channels(body.backgroundColor) === ${JSON.stringify(want.background)} && channels(body.color) === ${JSON.stringify(want.color)}
  })()`
}

export const stylesReadySource = `(async () => {
  const pending = []
  if (document.fonts && document.fonts.ready) pending.push(document.fonts.ready)
  for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
    if (link.sheet) continue
    pending.push(new Promise((resolve) => {
      link.addEventListener("load", () => resolve(true), { once: true })
      link.addEventListener("error", () => resolve(true), { once: true })
    }))
  }
  await Promise.race([Promise.all(pending), new Promise((resolve) => setTimeout(resolve, 2000))])
  const deadline = performance.now() + 2000
  const pendingMotion = () => document.getAnimations().some((anim) => {
    const timing = anim.effect && anim.effect.getTiming ? anim.effect.getTiming() : null
    if (timing && (timing.iterations === Infinity || timing.duration === Infinity)) return false
    return anim.playState === "running"
  })
  while (pendingMotion() && performance.now() < deadline) await new Promise((resolve) => { requestAnimationFrame(() => resolve(true)); setTimeout(resolve, 50) })
  return true
})()`

type ChromeReply = { result?: { result?: { value?: unknown }; root?: { nodeId: number }; nodeId?: number } }

const startupErrorTrap = `(() => { const runtime = window.__obRuntimeErrors = []; const scripts = window.__obScriptErrors = []; addEventListener("error", (e) => { if (e instanceof ErrorEvent) runtime.push(e.message || "error"); else if (e.target && e.target.tagName === "SCRIPT") scripts.push(e.target.getAttribute?.("src") || e.target.src || "") }, true); addEventListener("unhandledrejection", (e) => { runtime.push(String(e.reason)) }); if (typeof window.fetch === "function") { const orig = window.fetch; window.fetch = function(input, init) { const url = typeof input === "string" ? input : input?.href || input?.url || ""; if (/\\/api\\//.test(url)) window.__obApiStarted = true; return orig.call(this, input, init) } } })()`


type ScriptLoadEntry = { reqs: Map<string, { url: string; type: string; httpError: boolean }>; scriptHttpError: boolean; scriptFailed: boolean; appRequested: boolean }
type CdpParams = {
  frame?: { id?: string; parentId?: string; loaderId?: string }
  frameId?: string
  loaderId?: string
  requestId?: string
  type?: string
  canceled?: boolean
  request?: { url?: string }
  response?: { url?: string; status?: number }
}
const scriptLoadTrackers = new WeakMap<(method: string, params?: object) => Promise<unknown>, () => { scriptHttpError: boolean; scriptFailed: boolean; appRequested: boolean } | undefined>()

export async function openChromeSession(url: string, release: () => Promise<void>, setup: [string, object?][] = []) {
  const ws = await openChromeSocket(url, release)
  let seq = 0
  let closed = false
  let mainFrameId = ""
  let currentLoaderId = ""
  const loaders = new Map<string, ScriptLoadEntry>()
  const requestToLoader = new Map<string, string>()
  const isScript = (type: string | undefined, reqType: string | undefined, url: string) => type === "Script" || reqType === "Script" || /(?:^|\/)[^/?#]+\.js(?:$|\?)/.test(url)
  const boundSet = <K, V>(map: Map<K, V>, key: K, value: V, max: number) => {
    if (map.has(key)) map.delete(key)
    map.set(key, value)
    while (map.size > max) {
      const oldest = map.keys().next().value
      if (oldest === undefined) break
      map.delete(oldest)
    }
  }
  const ensure = (id: string) => {
    const entry = loaders.get(id) ?? { reqs: new Map(), scriptHttpError: false, scriptFailed: false, appRequested: false }
    boundSet(loaders, id, entry, 20)
    return entry
  }
  const pending = new Map<number, { resolve: (message: ChromeReply) => void; reject: (error: Error) => void; method: string; timer: NodeJS.Timeout }>()
  ws.addEventListener("close", () => {
    closed = true
    for (const item of pending.values()) {
      clearTimeout(item.timer)
      item.reject(new Error("debugger socket closed"))
    }
    pending.clear()
  })
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as ChromeReply & { id?: number; error?: { message?: string }; method?: string; params?: CdpParams }
    if (typeof message.id !== "number") {
      const params = message.params
      if (message.method && params) {
        if (message.method === "Page.frameNavigated" && params.frame && !params.frame.parentId) {
          if (params.frame.id) mainFrameId = params.frame.id
          if (params.frame.loaderId) {
            currentLoaderId = params.frame.loaderId
            ensure(params.frame.loaderId)
          }
        } else if (message.method === "Network.requestWillBeSent") {
          if (params.type === "Document" && params.loaderId && (!mainFrameId || params.frameId === mainFrameId)) currentLoaderId = params.loaderId
          const loaderId = params.loaderId
          const requestId = params.requestId
          if (loaderId && requestId) {
            const entry = ensure(loaderId)
            const url = params.request?.url ?? ""
            entry.reqs.set(requestId, { url, type: params.type ?? "", httpError: false })
            boundSet(requestToLoader, requestId, loaderId, 200)
            if (/(?:^|\/)app\.js(?:$|\?)/.test(url)) entry.appRequested = true
          }
        } else if (message.method === "Network.responseReceived") {
          const requestId = params.requestId
          const loaderId = (requestId && requestToLoader.get(requestId)) || params.loaderId
          const entry = loaderId ? loaders.get(loaderId) : undefined
          const req = requestId ? entry?.reqs.get(requestId) : undefined
          const url = req?.url || params.response?.url || ""
          if (entry && isScript(params.type, req?.type, url) && (params.response?.status ?? 0) >= 400) {
            entry.scriptHttpError = true
            if (req) req.httpError = true
          }
        } else if (message.method === "Network.loadingFailed" && params.requestId) {
          const loaderId = requestToLoader.get(params.requestId)
          const entry = loaderId ? loaders.get(loaderId) : undefined
          const req = entry?.reqs.get(params.requestId)
          const url = req?.url ?? ""
          if (entry && loaderId === currentLoaderId && isScript(params.type, req?.type, url) && !req?.httpError) entry.scriptFailed = true
        }
      }
      return
    }
    const item = pending.get(message.id)
    if (!item) return
    pending.delete(message.id)
    clearTimeout(item.timer)
    if (message.error && item.method === "Runtime.evaluate" && /Execution context was destroyed|Cannot find default execution context/.test(message.error.message ?? "")) item.resolve({})
    else if (message.error) item.reject(new Error(message.error.message ?? "debugger command failed"))
    else item.resolve(message)
  })
  const send = (method: string, params?: object) => new Promise<ChromeReply>((resolve, reject) => {
    if (closed || ws.readyState !== WebSocket.OPEN) {
      reject(new Error("debugger socket closed"))
      return
    }
    const id = ++seq
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error("debugger command timed out"))
    }, 60_000)
    pending.set(id, { resolve, reject, method, timer })
    ws.send(JSON.stringify({ id, method, params }))
  })
  scriptLoadTrackers.set(send, () => (currentLoaderId ? loaders.get(currentLoaderId) : undefined))
  const read = async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.result?.value
  let timer: NodeJS.Timeout | undefined
  try {
    const ready = (async () => {
        await send("Runtime.enable")
        await send("Page.enable")
        for (const [method, params] of [["Emulation.setFocusEmulationEnabled", { enabled: true }], ["Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }], ["Network.enable"], ["Network.setCacheDisabled", { cacheDisabled: true }], ["Page.addScriptToEvaluateOnNewDocument", { source: startupErrorTrap }], ...setup] as [string, object?][]) await send(method, params)
      })()
      ready.catch(() => undefined)
      await Promise.race([ready, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("debugger setup timed out")), 10_000) })])
  } catch (error) {
    ws.close()
    await release().catch(() => undefined)
    throw error
  } finally {
    clearTimeout(timer)
  }
  return { ws, send, read }
}

export async function openChromeSocket(url: string, release: () => Promise<void>): Promise<WebSocket> {
  const ws = new WebSocket(url)
  let timer: NodeJS.Timeout | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("debugger handshake timed out")), 10_000)
      ws.addEventListener("open", () => resolve())
      ws.addEventListener("error", () => reject(new Error("debugger handshake failed")))
    })
    return ws
  } catch (error) {
    ws.close()
    await release().catch(() => undefined)
    throw error
  } finally {
    clearTimeout(timer)
  }
}

type ChromeTarget = { id: string; type: string; webSocketDebuggerUrl?: string }

export async function stopChrome(proc: ChildProcess) {
  const exited = new Promise<void>((resolve) => { if (proc.exitCode !== null || proc.signalCode !== null) resolve(); else proc.once("exit", () => resolve()) })
  proc.kill("SIGTERM")
  let grace: NodeJS.Timeout | undefined
  await Promise.race([exited, new Promise((resolve) => { grace = setTimeout(resolve, 2_000) })])
  clearTimeout(grace)
  if (proc.exitCode === null && proc.signalCode === null) {
    proc.kill("SIGKILL")
    await exited
  }
}

export async function chromePageList(port: string): Promise<ChromeTarget[]> {
  const deadline = Date.now() + 10_000
  for (;;) {
    let list: ChromeTarget[] = []
    try {
      const remaining = Math.max(1, deadline - Date.now())
      list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(remaining) })).json() as ChromeTarget[]
    } catch { /* retry until the deadline */ }
    if (list.some((item) => item.type === "page" && item.webSocketDebuggerUrl) || Date.now() >= deadline) return list
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

const chromeByKey = new Map<string, { proc: ChildProcess; port: string; profile: string; pages: number }>()
const chromeAlloc = new Map<string, Promise<unknown>>()

export const chromeArgs = (profile: string) => ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-renderer-backgrounding", "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-dev-shm-usage", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"]

export async function attachChromePage(executable: string, key: string): Promise<{ webSocketDebuggerUrl: string; close: () => Promise<void> }> {
  const previous = chromeAlloc.get(key) ?? Promise.resolve()
  const allocated = previous.then(() => openChromePage(executable, key), () => openChromePage(executable, key))
  chromeAlloc.set(key, allocated.then(() => {}, () => {}))
  return allocated
}

async function openChromePage(executable: string, key: string): Promise<{ webSocketDebuggerUrl: string; close: () => Promise<void> }> {
  let shared = chromeByKey.get(key)
  if (!shared || shared.proc.exitCode !== null) {
    const profile = mkdtempSync(join(tmpdir(), `ob-chrome-${key}-`))
    const proc = spawn(executable, chromeArgs(profile), { stdio: ["ignore", "ignore", "pipe"] })
    let debug = ""
    proc.stderr!.setEncoding("utf8")
    proc.stderr!.on("data", (chunk) => { debug += chunk })
    const started = Date.now()
    while (!/ws:\/\/127\.0\.0\.1:\d+/.test(debug) && Date.now() - started < 30_000) await new Promise((resolve) => setTimeout(resolve, 30))
    const port = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(debug)?.[1]
    if (!port) {
      await stopChrome(proc)
      try { rmSync(profile, { recursive: true, force: true }) } catch { /* profile may still be open */ }
      throw new Error(debug || "chrome did not start")
    }
    shared = { proc, port, profile, pages: 0 }
    chromeByKey.set(key, shared)
    const owned = shared
    process.once("exit", () => {
      try { owned.proc.kill("SIGTERM") } catch { /* already gone */ }
      try { rmSync(owned.profile, { recursive: true, force: true }) } catch { /* profile may still be open */ }
    })
  }
  const list = await chromePageList(shared.port)
  const fresh = list.find((item) => item.type === "page" && item.webSocketDebuggerUrl && shared!.pages === 0) ?? list.find((item) => item.type === "page" && item.webSocketDebuggerUrl)
  let webSocketDebuggerUrl = fresh?.webSocketDebuggerUrl
  let targetId = fresh?.id ?? ""
  if (shared.pages > 0 || !webSocketDebuggerUrl) {
    webSocketDebuggerUrl = undefined
    targetId = ""
    for (const deadline = Date.now() + 30_000; !webSocketDebuggerUrl && Date.now() < deadline;) {
      try {
        const created = await fetch(`http://127.0.0.1:${shared.port}/json/new?about:blank`, { method: "PUT", signal: AbortSignal.timeout(Math.max(1, Math.min(10_000, deadline - Date.now()))) })
        const body = await created.json() as { id?: string; webSocketDebuggerUrl?: string }
        webSocketDebuggerUrl = body.webSocketDebuggerUrl
        targetId = body.id ?? ""
      } catch { await new Promise((resolve) => setTimeout(resolve, 100)) }
    }
  }
  if (!webSocketDebuggerUrl) {
    if (shared.pages === 0) {
      await stopChrome(shared.proc)
      if (chromeByKey.get(key) === shared) chromeByKey.delete(key)
      try { rmSync(shared.profile, { recursive: true, force: true }) } catch { /* profile may still be open */ }
    }
    throw new Error("no page target")
  }
  shared.pages += 1
  const slot = shared
  const id = targetId
  return {
    webSocketDebuggerUrl,
    close: async () => {
      slot.pages -= 1
      if (slot.pages > 0) {
        if (id) await fetch(`http://127.0.0.1:${slot.port}/json/close/${id}`, { signal: AbortSignal.timeout(2_000) }).catch(() => undefined)
        return
      }
      await stopChrome(slot.proc)
      try { rmSync(slot.profile, { recursive: true, force: true }) } catch { /* profile may still be open */ }
      if (chromeByKey.get(key) === slot) chromeByKey.delete(key)
    },
  }
}

export async function killFixtureChildren(...args: string[]): Promise<void> {
  const deadline = Date.now() + 5_000
  for (let pids = fixturePids(...args); pids.length; pids = fixturePids(...args)) {
    for (const pid of pids) {
      try { process.kill(pid, "SIGKILL") } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error
      }
    }
    assert.ok(Date.now() < deadline, "fixture processes did not exit")
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

export async function waitForMounted(
  page: { read: (expr: string) => Promise<unknown>; send: (method: string, params?: object) => Promise<unknown> },
  check: string,
  options: { search?: string; timeout?: number; interval?: number; allowRetry?: boolean } = {},
): Promise<boolean> {
  const { search, timeout = 20_000, interval = 60, allowRetry = true } = options
  const until = Date.now() + timeout
  let reloads = 0
  let emptySince = 0
  while (Date.now() < until) {
    const cdp = scriptLoadTrackers.get(page.send)?.()
    const canReload = Boolean(emptySince && Date.now() - emptySince >= 1_500 && reloads < 2 && cdp && !cdp.scriptHttpError && (!cdp.appRequested || cdp.scriptFailed))
    const step = await page.read(`(() => {
      if (${JSON.stringify(Boolean(search))} && location.search !== ${JSON.stringify(search ?? "")}) return "nav"
      if ((window.__obRuntimeErrors || []).length) return "error"
      if (window.__obReloading) return "nav"
      if (document.readyState === "complete" && (document.querySelector("#app")?.childElementCount ?? -1) === 0) {
        if (${canReload}) {
          const booted = Boolean(window.__obApiStarted) || (performance.getEntriesByType?.("resource") || []).some((e) => /\\/api\\//.test(e.name))
          const appFailed = (window.__obScriptErrors || []).some((s) => /(?:^|\\/)app\\.js(?:$|\\?)/.test(String(s))) || !(performance.getEntriesByType?.("resource") || []).some((e) => /(?:^|\\/)app\\.js(?:$|\\?)/.test(e.name))
          const hasAppTag = [...document.querySelectorAll('script[type="module"][src]')].some((el) => /(?:^|\\/)app\\.js(?:$|\\?)/.test(el.getAttribute("src") || el.src || ""))
          if (hasAppTag && appFailed && !booted) {
            window.__obReloading = true
            location.reload()
            return "reload"
          }
        }
        return "empty"
      }
      if (${check}) return "ok"
      if (${allowRetry} && !window.__obRetried) {
        const b = document.querySelector("[data-view-error] button, [data-offline] button")
        if (b) { window.__obRetried = true; b.click() }
      }
      return "wait"
    })()`)
    if (step === "error") return false
    if (step === "ok") return true
    if (step === "reload") { reloads += 1; emptySince = 0 }
    else if (step === "empty") { if (!emptySince) emptySince = Date.now() }
    else emptySince = 0
    await new Promise((resolve) => setTimeout(resolve, interval))
  }
  return false
}
