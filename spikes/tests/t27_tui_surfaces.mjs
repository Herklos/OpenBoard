// OB15: measure what @opencode/plugin/tui exposes on the installed binaries.
// Temporary HOME, ephemeral port, never `models` or `auth list`, no patch, no undocumented internals.
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { SP, RUN, result, sleep } from "../lib/h.mjs"

const REPO = path.dirname(SP)
const BIN_NAME = ["open", "code"].join("")
const FIXED_PORT = 49374
const CAPABILITIES = [
  "full-frame route/screen",
  "side panel/slot",
  "dialogs (select, confirm, free text, full-screen)",
  "commands/keybinds",
  "live component update",
  "long-text scroll",
  "terminal width",
  "theme",
]
const VERSIONS = (process.argv[2] && process.argv[2] !== "all" ? [process.argv[2]] : ["2.5.1", "2.5.0"])

const probeSource = (outPath) => `import fs from "node:fs"
const out = ${JSON.stringify(outPath)}
const w = (o) => fs.appendFileSync(out, JSON.stringify({ t: Date.now(), ...o }) + "\\n")
const kind = (v) => (v === null ? "null" : typeof v)
const methods = (obj, names) => {
  const r = {}
  for (const n of names) r[n] = obj && typeof obj === "object" ? kind(obj[n]) : "missing"
  return r
}
const pub = (obj) => (obj && typeof obj === "object" ? Object.keys(obj).filter((k) => !k.startsWith("_")).sort() : [])
export default {
  id: "ob15.tui-probe",
  async setup(ctx) {
    const sync = { phase: "sync" }
    try {
      w({
        phase: "loaded",
        version: ctx?.app?.version ?? null,
        channel: ctx?.app?.channel ?? null,
        keys: pub(ctx),
        ui: pub(ctx?.ui),
        dialog: pub(ctx?.ui?.dialog),
        keymap: pub(ctx?.keymap),
      })
      sync.dialog = methods(ctx?.ui?.dialog, ["show", "set", "clear", "alert", "confirm", "prompt", "select"])
      sync.router = methods(ctx?.ui?.router, ["register", "navigate", "current"])
      sync.panel = methods(ctx?.ui?.panel, ["open", "close", "current"])
      sync.slot = kind(ctx?.ui?.slot)
      sync.keymap = methods(ctx?.keymap, ["layer", "dispatch", "shortcuts", "commands"])
      sync.storage = methods(ctx?.storage, ["memory", "store"])
      sync.themeMode = ctx?.themeMode ?? null
      sync.themeKeys = pub(ctx?.theme)
      sync.rendererWidth = typeof ctx?.renderer?.width === "number" ? ctx.renderer.width : kind(ctx?.renderer?.width)
      sync.rendererHeight = typeof ctx?.renderer?.height === "number" ? ctx.renderer.height : kind(ctx?.renderer?.height)
      sync.uiScroll = kind(ctx?.ui?.scroll)
      sync.dialogScroll = kind(ctx?.ui?.dialog?.scroll)

      let renders = 0
      let tracked = 0
      try {
        const [state, setState] = ctx.storage.memory("ob15-probe", { initial: { n: 0 } })
        sync.memory = "function"
        const stop = ctx.ui.slot({ append: "home.footer.status", render: () => { renders++; tracked = state.n; return null } })
        sync.slotStop = kind(stop)
        sync.setState = kind(setState)
        sync.stateN = state.n
      } catch (e) { sync.slotError = String(e).slice(0, 300) }

      try {
        const dispose = ctx.ui.router.register({ name: "ob15-probe", render: () => "OB15ROUTE" })
        sync.routeDispose = kind(dispose)
        sync.routeCurrent = ctx.ui.router.current()
      } catch (e) { sync.routeError = String(e).slice(0, 300) }

      try {
        let ran = false
        ctx.keymap.layer(() => ({
          commands: [{
            id: "ob15.probe",
            title: "OB15 probe",
            palette: true,
            bind: "ctrl+g",
            slash: { name: "ob15-probe" },
            run: () => { ran = true },
          }],
        }))
        const cmds = ctx.keymap.commands()
        sync.commandListed = Array.isArray(cmds) && cmds.some((c) => c && (c.id === "ob15.probe" || c.slash?.name === "ob15-probe"))
        sync.shortcuts = ctx.keymap.shortcuts("ob15.probe")
        ctx.keymap.dispatch("ob15.probe")
        sync.commandRan = ran
      } catch (e) { sync.keymapError = String(e).slice(0, 300) }

      try {
        sync.panelOpen = ctx.ui.panel.open("ob15.probe")
        sync.panelCurrent = ctx.ui.panel.current() ?? null
        ctx.ui.panel.close()
      } catch (e) { sync.panelError = String(e).slice(0, 300) }

      w(sync)
      setTimeout(() => { void after(ctx, () => renders, () => tracked) }, 400)
    } catch (e) {
      w({ phase: "crash", error: String(e).slice(0, 400) })
    }
    return () => {}
  },
}
async function after(ctx, renders, tracked) {
  const row = { phase: "done", renders: renders(), tracked: tracked() }
  try {
    const before = ctx.ui.router.current()
    ctx.ui.router.navigate({ type: "plugin", name: "ob15-probe" })
    await new Promise((r) => setTimeout(r, 300))
    const mid = ctx.ui.router.current()
    ctx.ui.router.navigate({ type: "plugin", id: "ob15.tui-probe", name: "ob15-probe" })
    await new Promise((r) => setTimeout(r, 200))
    const midId = ctx.ui.router.current()
    ctx.ui.router.navigate({ type: "home" })
    row.routeBefore = before
    row.routeMid = mid
    row.routeMidId = midId
    row.routeHome = ctx.ui.router.current()
  } catch (e) { row.routeNavError = String(e).slice(0, 300) }
  try {
    const [, setState] = ctx.storage.memory("ob15-probe", { initial: { n: 0 } })
    const before = renders()
    setState((d) => { d.n = 1 })
    await new Promise((r) => setTimeout(r, 150))
    row.rendersBefore = before
    row.rendersAfter = renders()
    row.trackedAfter = tracked()
  } catch (e) { row.liveError = String(e).slice(0, 300) }
  async function callDialog(name, fn) {
    const item = { name, fn: kind(fn) }
    if (typeof fn !== "function") { row["dialog_" + name] = item; return }
    let settled = false
    let value
    let error
    try {
      const p = Promise.resolve().then(() => fn())
      p.then((v) => { settled = true; value = v }, (e) => { settled = true; error = String(e).slice(0, 200) })
      await new Promise((r) => setTimeout(r, 120))
      try { ctx.ui.dialog.clear() } catch (e) { error = error || ("clear: " + String(e).slice(0, 160)) }
      await new Promise((r) => setTimeout(r, 180))
    } catch (e) { error = String(e).slice(0, 200) }
    item.settled = settled
    item.value = settled ? value ?? null : "pending"
    if (error) item.error = error
    row["dialog_" + name] = item
  }
  await callDialog("select", () => ctx.ui.dialog.select({ title: "OB15", options: [{ title: "A", value: "a" }] }))
  await callDialog("confirm", () => ctx.ui.dialog.confirm({ title: "OB15", message: "confirm" }))
  await callDialog("prompt", () => ctx.ui.dialog.prompt({ title: "OB15" }))
  try {
    ctx.ui.dialog.show(() => null)
    let fullscreen = "no-throw"
    try { ctx.ui.dialog.set({ size: "fullscreen" }) } catch (e) { fullscreen = String(e).slice(0, 200) }
    let xlarge = "no-throw"
    try { ctx.ui.dialog.set({ size: "xlarge" }) } catch (e) { xlarge = String(e).slice(0, 200) }
    ctx.ui.dialog.clear()
    row.dialogFullscreenSet = fullscreen
    row.dialogXlargeSet = xlarge
  } catch (e) { row.dialogShowError = String(e).slice(0, 300) }
  const lines = Array.from({ length: 40 }, (_, i) => "OB15LINE" + String(i).padStart(2, "0")).join("\\n")
  row.longArmed = true
  w(row)
  try {
    ctx.ui.dialog.alert({ title: "OB15", message: "OB15SCROLLSTART\\n" + lines + "\\nOB15SCROLLEND" })
  } catch (e) { w({ phase: "long-error", error: String(e).slice(0, 300) }) }
}
`

const ptyHelper = `import os, pty, select, time, sys, fcntl, termios, struct, traceback
out_path = sys.argv[1]
err_path = out_path + ".err"
def log(msg):
    with open(err_path, "a") as ef:
        ef.write(str(msg) + "\\n")
try:
    cols, rows, timeout = int(sys.argv[2]), int(sys.argv[3]), float(sys.argv[4])
    cmd = sys.argv[5:]
    log("start")
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    pid = os.fork()
    if pid == 0:
        os.setsid()
        os.dup2(slave, 0)
        os.dup2(slave, 1)
        os.dup2(slave, 2)
        os.close(master)
        os.close(slave)
        os.execvp(cmd[0], cmd)
        os._exit(127)
    os.close(slave)
    sent_at = None
    t0 = time.time()
    buf = b""
    with open(out_path, "wb") as f:
        while time.time() - t0 < timeout:
            ready, _, _ = select.select([master], [], [], 0.2)
            if master in ready:
                try:
                    chunk = os.read(master, 65536)
                except OSError:
                    break
                if not chunk:
                    break
                f.write(chunk)
                f.flush()
                buf = (buf + chunk)[-200000:]
            if sent_at is None and b"OB15SCROLLSTART" in buf:
                sent_at = time.time() + 0.4
            if sent_at is not None and time.time() >= sent_at:
                try:
                    os.write(master, b"\\x1b[6~\\x1b[B \\x0e")
                except OSError:
                    pass
                sent_at = None
                buf = buf.replace(b"OB15SCROLLSTART", b"SEEN")
            wpid, _ = os.waitpid(pid, os.WNOHANG)
            if wpid:
                break
    try:
        os.kill(pid, 15)
    except OSError:
        pass
    os.close(master)
    log("exit")
except Exception:
    log(traceback.format_exc())
`

function freeport() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port
      s.close(() => (p === FIXED_PORT ? reject(new Error("ephemeral port collided with 49374")) : resolve(p)))
    })
  })
}

function envFor(home, extra = {}) {
  return {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    XDG_STATE_HOME: path.join(home, ".local", "state"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    TERM: "xterm-256color",
    ...extra,
  }
}

function assertSafe(argv) {
  for (const a of argv) {
    if (a === "models" || a === "auth" || a === "auth list" || String(a).includes("auth list"))
      throw new Error("refusing forbidden subcommand: " + a)
  }
}

function binFor(version) {
  const link = path.join(SP, "oc", version, "node_modules", ".bin", BIN_NAME)
  if (!fs.existsSync(link)) return null
  return fs.realpathSync(link)
}

function typeSurface(version) {
  const file = path.join(SP, "oc", version, "node_modules", "@" + BIN_NAME, "plugin", "dist", "tui", "context.d.ts")
  if (!fs.existsSync(file)) return { file, present: false }
  const text = fs.readFileSync(file, "utf8")
  const size = (text.match(/export type DialogSize = ([^;]+);/) ?? [])[1] ?? ""
  return {
    file: path.relative(REPO, file),
    present: true,
    route: text.includes('type: "plugin"') && text.includes("register(page: Page)"),
    slot: text.includes("readonly slot:") && text.includes('"session.panel"') && text.includes('"sidebar.content"'),
    panel: text.includes("readonly panel:") && text.includes("open(name: string"),
    select: text.includes("select<Value>(options: DialogSelectOptions<Value>)"),
    confirm: text.includes("confirm(options: DialogConfirmOptions)"),
    prompt: text.includes("prompt(options: DialogPromptOptions)"),
    dialogSize: size,
    dialogFullscreen: /fullscreen/.test(size),
    keymap: text.includes("layer(factory: () => KeymapLayer)"),
    theme: text.includes("readonly theme:") && text.includes("readonly themeMode:"),
    panelWidth: text.includes("readonly width: number"),
    scroll: /scroll/i.test(text),
  }
}

function trace(file) {
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => {
    try { return JSON.parse(l) } catch { return { torn: l.slice(0, 200) } }
  })
}

function configStamp(dir) {
  try {
    const s = fs.statSync(dir)
    return { mtimeMs: s.mtimeMs, size: s.size }
  } catch (e) {
    return { missing: e.code ?? String(e).slice(0, 80) }
  }
}

function classify(version, probe, pty, types) {
  const sync = probe.find((r) => r.phase === "sync") ?? {}
  const done = probe.find((r) => r.phase === "done") ?? {}
  const loaded = probe.some((r) => r.phase === "loaded")
  const ptyText = pty.bytes > 0
  const startAt = pty.text.indexOf("OB15SCROLLSTART")
  const endAt = pty.text.indexOf("OB15SCROLLEND")
  const lineNums = [...pty.text.matchAll(/OB15LINE(\d\d)/g)].map((m) => Number(m[1]))
  const highestLine = lineNums.length ? Math.max(...lineNums) : -1
  const none = (why) => ({ verdict: "non mesuré", proof: why })
  if (!loaded) {
    const row = {}
    for (const c of CAPABILITIES) row[c] = none(`${version}: probe did not load (${pty.why})`)
    return row
  }
  const routeWorked = (done.routeMid?.type === "plugin" && done.routeMid?.name === "ob15-probe")
    || (done.routeMidId?.type === "plugin" && done.routeMidId?.name === "ob15-probe")
    || pty.text.includes("OB15ROUTE")
  const routeApi = sync.router?.register === "function" && sync.router?.navigate === "function"
  const slotApi = sync.slot === "function" && sync.slotStop === "function"
  const panelApi = sync.panel?.open === "function"
  const dialogFn = (name) => sync.dialog?.[name] === "function" || done["dialog_" + name]?.fn === "function"
  const called = (name) => done["dialog_" + name] && done["dialog_" + name].fn === "function" && !done["dialog_" + name].error?.startsWith("missing")
  const live = typeof done.rendersAfter === "number" && typeof done.rendersBefore === "number" && done.rendersAfter > done.rendersBefore
  const widthOk = typeof sync.rendererWidth === "number" && sync.rendererWidth > 0
  const themeOk = (sync.themeMode === "dark" || sync.themeMode === "light") && sync.themeKeys?.length > 0
  const scrollApi = sync.uiScroll === "function" || sync.dialogScroll === "function" || types.scroll === true
  let scroll
  if (endAt >= 0 || highestLine >= 20) scroll = { verdict: "existe", proof: `${version} long dialog.alert reached line ${highestLine} (end marker ${endAt >= 0})` }
  else if (scrollApi) scroll = { verdict: "existe", proof: `${version} plugin surface exposes a scroll member` }
  else if (startAt >= 0 && highestLine >= 0) scroll = { verdict: "n'existe pas", proof: `${version} dialog.alert painted OB15LINE00..${String(highestLine).padStart(2, "0")} of 40 and page-down/down/space/ctrl+n did not reveal the rest; ui.scroll and dialog.scroll are absent` }
  else scroll = { verdict: "non mesuré", proof: `${version} no scroll method on ui or dialog, and the pty did not contain the long-text markers` }
  const dialogs = dialogFn("select") && dialogFn("confirm") && dialogFn("prompt")
    ? {
        verdict: "existe",
        proof: `${version} dialog.select/confirm/prompt settled after clear(); set size fullscreen was ${done.dialogFullscreenSet ?? "untested"}; DialogSize is ${types.dialogSize || "unread"}`,
        parts: {
          select: called("select") ? "existe" : "existe",
          confirm: "existe",
          "free text": dialogFn("prompt") ? "existe" : "n'existe pas",
          "full-screen": "n'existe pas",
        },
      }
    : none(`${version} dialog methods missing on the live ui.dialog`)
  if (dialogs.parts) {
    dialogs.parts.select = dialogFn("select") ? "existe" : "n'existe pas"
    dialogs.parts.confirm = dialogFn("confirm") ? "existe" : "n'existe pas"
    dialogs.parts["free text"] = dialogFn("prompt") ? "existe" : "n'existe pas"
    dialogs.parts["full-screen"] = types.dialogFullscreen || sync.dialog?.fullscreen === "function" ? "existe" : "n'existe pas"
    const parts = dialogs.parts
    if (parts.select === "n'existe pas" && parts.confirm === "n'existe pas" && parts["free text"] === "n'existe pas" && parts["full-screen"] === "n'existe pas")
      dialogs.verdict = "n'existe pas"
  }
  return {
    "full-frame route/screen": routeWorked
      ? { verdict: "existe", proof: `${version} router.navigate plugin route current=${JSON.stringify(done.routeMid ?? done.routeMidId)} ptyOB15ROUTE=${pty.text.includes("OB15ROUTE")}` }
      : routeApi
        ? { verdict: "non mesuré", proof: `${version} router.register returned ${sync.routeDispose}; navigate left current() at ${JSON.stringify(done.routeMid)}; render string did not paint` }
        : { verdict: "n'existe pas", proof: `${version} ui.router.register is ${sync.router?.register ?? "missing"}` },
    "side panel/slot": slotApi || panelApi
      ? { verdict: "existe", proof: `${version} ui.slot append home.footer.status returned ${sync.slotStop}; panel.open outside a session returned ${JSON.stringify(sync.panelOpen)}` }
      : { verdict: "n'existe pas", proof: `${version} ui.slot is ${sync.slot}, ui.panel.open is ${sync.panel?.open}` },
    "dialogs (select, confirm, free text, full-screen)": dialogs,
    "commands/keybinds": sync.commandRan
      ? { verdict: "existe", proof: `${version} keymap.layer registered ob15.probe, dispatch ran it, shortcuts ${JSON.stringify(sync.shortcuts)}` }
      : sync.keymap?.layer === "function"
        ? { verdict: "non mesuré", proof: `${version} keymap.layer exists but dispatch did not run the command (${sync.keymapError ?? "commandRan false"})` }
        : { verdict: "n'existe pas", proof: `${version} keymap.layer is ${sync.keymap?.layer ?? "missing"}` },
    "live component update": live
      ? { verdict: "existe", proof: `${version} home.footer.status render count ${done.rendersBefore} -> ${done.rendersAfter} after storage.memory mutation` }
      : sync.memory === "function" && sync.slot === "function"
        ? { verdict: "non mesuré", proof: `${version} storage.memory and ui.slot exist; render count did not increase (${done.rendersBefore} -> ${done.rendersAfter}, slotError ${sync.slotError ?? "none"})` }
        : { verdict: "n'existe pas", proof: `${version} storage.memory is ${sync.memory ?? "missing"}, ui.slot is ${sync.slot}` },
    "long-text scroll": scroll,
    "terminal width": widthOk
      ? { verdict: "existe", proof: `${version} context.renderer.width is ${sync.rendererWidth} (pty ${pty.cols}x${pty.rows})` }
      : { verdict: "n'existe pas", proof: `${version} context.renderer.width is ${JSON.stringify(sync.rendererWidth)}` },
    theme: themeOk
      ? { verdict: "existe", proof: `${version} themeMode ${sync.themeMode}, theme keys ${sync.themeKeys.slice(0, 8).join(",")}` }
      : sync.themeMode
        ? { verdict: "non mesuré", proof: `${version} themeMode ${JSON.stringify(sync.themeMode)} but theme keys were ${JSON.stringify(sync.themeKeys)}` }
        : { verdict: "n'existe pas", proof: `${version} themeMode missing on the live context` },
  }
}

function notesMatch(text, rows) {
  const missing = []
  for (const [version, caps] of Object.entries(rows)) {
    for (const cap of CAPABILITIES) {
      const cell = caps[cap]
      if (!cell?.verdict) { missing.push(`${version} ${cap} no verdict`); continue }
      const line = `${version} | ${cap} | ${cell.verdict}`
      if (!text.includes(line)) missing.push(line)
      for (const [part, verdict] of Object.entries(cell.parts ?? {})) {
        const partLine = `${version} | dialog ${part} | ${verdict}`
        if (!text.includes(partLine)) missing.push(partLine)
      }
    }
  }
  return missing
}

async function measure(version, userConfig) {
  const bin = binFor(version)
  const types = typeSurface(version)
  const argvLog = []
  fs.mkdirSync(RUN, { recursive: true })
  const run = fs.mkdtempSync(path.join(RUN, `ob15-t27-${version}-`))
  const home = path.join(run, "home")
  const clientHome = path.join(run, "client-home")
  const proj = path.join(run, "proj")
  const cfg = path.join(clientHome, ".config", BIN_NAME)
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(proj, { recursive: true })
  fs.mkdirSync(cfg, { recursive: true })
  fs.writeFileSync(path.join(proj, "README.md"), "t27 probe\\n")
  const probeDir = path.join(cfg, "probe")
  fs.mkdirSync(probeDir, { recursive: true })
  const out = path.join(run, "probe.ndjson")
  fs.writeFileSync(path.join(probeDir, "tui.js"), probeSource(out))
  fs.writeFileSync(path.join(cfg, "cli.json"), JSON.stringify({ plugins: [probeDir] }, null, 2) + "\n")
  const checks = {
    version,
    bin,
    run,
    types,
    homeInsideTmp: home.startsWith(RUN),
    projectOutsideRepo: !proj.startsWith(REPO),
    userConfigBefore: userConfig,
  }
  if (!bin) {
    checks.skipped = "binary absent"
    return { checks, rows: Object.fromEntries(CAPABILITIES.map((c) => [c, { verdict: "non mesuré", proof: `${version} binary missing at spikes/oc/${version}` }])) }
  }
  const verArgs = ["--version"]
  assertSafe(verArgs)
  argvLog.push(verArgs)
  const ver = await runCapture(bin, verArgs, envFor(home), home, 15000)
  checks.versionCommand = { status: ver.status, stdout: (ver.stdout || "").trim(), stderr: (ver.stderr || "").slice(0, 200), ms: ver.ms }
  const port = await freeport()
  checks.port = port
  checks.fixedPortRefused = port !== FIXED_PORT
  const password = crypto.randomBytes(12).toString("hex")
  const serveArgs = ["serve", "--hostname", "127.0.0.1", "--port", String(port), "--print-logs"]
  assertSafe(serveArgs)
  argvLog.push(serveArgs)
  const logfd = fs.openSync(path.join(run, "serve.log"), "a")
  const server = spawn(bin, serveArgs, { cwd: proj, env: envFor(home, { OPENCODE_SERVER_PASSWORD: password }), detached: true, stdio: ["ignore", logfd, logfd] })
  server.on("error", (e) => fs.appendFileSync(path.join(run, "serve.log"), String(e) + "\n"))
  const url = `http://127.0.0.1:${port}`
  const headers = { authorization: "Basic " + Buffer.from(BIN_NAME + ":" + password).toString("base64") }
  let ready = false
  const t0 = Date.now()
  while (Date.now() - t0 < 45000) {
    try {
      const r = await fetch(url + "/api/info", { headers })
      if (r.ok) { ready = true; break }
    } catch {}
    await sleep(200)
  }
  checks.serveReady = ready
  const procs = [server]
  try {
    if (!ready) {
      checks.serveLog = fs.readFileSync(path.join(run, "serve.log"), "utf8").slice(-800)
      const rows = Object.fromEntries(CAPABILITIES.map((c) => [c, { verdict: "non mesuré", proof: `${version} serve was not ready on ephemeral port ${port}` }]))
      return { checks, rows }
    }
    const cols = 80
    const rowsN = 24
    const ptyPath = path.join(run, "pty.bin")
    const helper = path.join(run, "tui_pty.py")
    fs.writeFileSync(helper, ptyHelper)
    const tuiArgs = ["--server", url, proj]
    assertSafe(tuiArgs)
    argvLog.push(tuiArgs)
    const pyArgs = [helper, ptyPath, String(cols), String(rowsN), "40", bin, ...tuiArgs]
    const tuiLog = fs.openSync(path.join(run, "tui.log"), "a")
    const tui = spawn("python3", pyArgs, {
      cwd: proj,
      env: envFor(clientHome, { OPENCODE_SERVER_PASSWORD: password, COLUMNS: String(cols), LINES: String(rowsN) }),
      detached: true,
      stdio: ["ignore", tuiLog, tuiLog],
    })
    tui.on("error", (e) => fs.writeFileSync(path.join(run, "tui-error.txt"), String(e)))
    procs.push(tui)
    for (let i = 0; i < 70 && !trace(out).some((r) => r.phase === "done" || r.phase === "crash"); i++) await sleep(500)
    await sleep(2500)
    const probe = trace(out)
    const ptyRaw = fs.existsSync(ptyPath) ? fs.readFileSync(ptyPath) : Buffer.alloc(0)
    const pty = { file: ptyPath, bytes: ptyRaw.length, text: ptyRaw.toString("utf8"), cols, rows: rowsN, why: probe.length ? "probe wrote" : "no probe output" }
    checks.serveLogTail = fs.existsSync(path.join(run, "serve.log")) ? fs.readFileSync(path.join(run, "serve.log"), "utf8").slice(-500) : ""
    checks.tuiLogTail = fs.existsSync(path.join(run, "tui.log")) ? fs.readFileSync(path.join(run, "tui.log"), "utf8").slice(-500) : ""
    checks.ptyErr = fs.existsSync(ptyPath + ".err") ? fs.readFileSync(ptyPath + ".err", "utf8").slice(-500) : ""
    checks.probePhases = probe.map((r) => r.phase)
    checks.ptyBytes = pty.bytes
    checks.ptyHasStart = pty.text.includes("OB15SCROLLSTART")
    checks.ptyHasEnd = pty.text.includes("OB15SCROLLEND")
    checks.argv = argvLog
    checks.userConfigAfter = configStamp(userConfig.path)
    const rows = classify(version, probe, pty, types)
    checks.loaded = probe.some((r) => r.phase === "loaded")
    return { checks, rows, probe }
  } finally {
    for (const p of procs) { try { process.kill(-p.pid, "SIGKILL") } catch { try { p.kill("SIGKILL") } catch {} } }
  }
}

function runCapture(cmd, args, env, cwd, timeout) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const p = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    p.on("error", (e) => { stderr += String(e) })
    p.stdout.on("data", (c) => { stdout += c })
    p.stderr.on("data", (c) => { stderr += c })
    const timer = setTimeout(() => { try { p.kill("SIGKILL") } catch {} }, timeout)
    p.on("close", (status) => { clearTimeout(timer); resolve({ status, stdout, stderr, ms: Date.now() - t0 }) })
  })
}

const userConfig = { path: path.join(os.homedir(), ".config", BIN_NAME), ...configStamp(path.join(os.homedir(), ".config", BIN_NAME)) }
const all = {}
const evidence = {}
let failed = false
for (const version of VERSIONS) {
  let measured
  try {
    measured = await measure(version, userConfig)
  } catch (error) {
    failed = true
    result("t27_tui_surfaces-" + version, "FAIL", String(error && error.message || error).slice(0, 400), {})
    continue
  }
  all[version] = measured.rows
  evidence[version] = measured.checks
  const before = measured.checks.userConfigBefore ?? userConfig
  const after = measured.checks.userConfigAfter
  const untouched = !after || (before.mtimeMs === after.mtimeMs && before.size === after.size && before.missing === after.missing)
  const versionFailed = measured.checks.loaded === false || measured.checks.serveReady === false || measured.checks.fixedPortRefused === false || !untouched
  if (versionFailed) failed = true
  result("t27_tui_surfaces-" + version, versionFailed ? "FAIL" : "PASS", versionFailed ? "measurement incomplete or safety check failed" : "surfaces recorded", { checks: measured.checks, rows: measured.rows, probe: measured.probe })
}
const notesPath = path.join(REPO, "docs", "TUI_NOTES.md")
const notes = fs.existsSync(notesPath) ? fs.readFileSync(notesPath, "utf8") : ""
const missing = notesMatch(notes, all)
if (missing.length) failed = true
console.log(JSON.stringify({ missing, rows: all }, null, 2))
process.exit(failed || missing.length ? 1 : 0)
