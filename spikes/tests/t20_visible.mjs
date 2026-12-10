// OB12 research: what a server plugin can show without a model call, and whether a client plugin
// can be declared under the project's .opencode/ on this opencode version. No TTY and no desktop:
// visibility in those apps is not claimed here.
import { runDirFor, startMock, freshProject, startHost, result, sleep, SP } from "../lib/h.mjs"
import fs from "node:fs"

const version = process.argv[2] || "2.5.0"
const runDir = runDirFor("t20-" + version)
const mock = await startMock(runDir)
const proj = freshProject(runDir)
const marker = runDir + "/client-plugin-loaded"
const probe = `
import fs from "node:fs"
export default {
  id: "ob12-probe",
  async setup(ctx) {
    const keys = ctx && typeof ctx === "object" ? Object.keys(ctx) : []
    fs.writeFileSync(${JSON.stringify(marker)}, JSON.stringify({
      keys,
      hasUi: !!(ctx && ctx.ui),
      hasTui: !!(ctx && (ctx.tui || ctx.ui)),
      hasToast: !!(ctx && ctx.ui && ctx.ui.toast),
      hasSession: !!(ctx && ctx.session),
    }))
  },
}
`
fs.writeFileSync(proj + "/.opencode/plugins/ob12-probe.js", probe)
const dirOnly = runDir + "/dir-only-loaded"
fs.writeFileSync(proj + "/.opencode/plugins/ob12-dir.js", probe.replace(JSON.stringify(marker), JSON.stringify(dirOnly)))
const cfgOnly = runDir + "/config-only-loaded"
const outside = runDir + "/config-only-plugin.js"
fs.writeFileSync(outside, probe.replace(JSON.stringify(marker), JSON.stringify(cfgOnly)))
const cfgPath = proj + "/opencode.jsonc"
const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"))
cfg.plugin = [outside]
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2))

let h = await startHost({ runDir, proj, version, mockUrl: mock.url })
const checks = { version }
const mockLog = () => {
  try { return fs.readFileSync(runDir + "/mockllm.ndjson", "utf8").split("\n").filter(Boolean).length } catch { return 0 }
}
try {
  await sleep(500)
  checks.probeFile = fs.existsSync(marker) ? JSON.parse(fs.readFileSync(marker, "utf8")) : null
  checks.dirOnlyLoaded = fs.existsSync(dirOnly)
  checks.configOnlyLoaded = fs.existsSync(cfgOnly)
  const sessions = await h.client.session.list().catch((e) => ({ error: String(e).slice(0, 200) }))
  const sessionRows = (value) => Array.isArray(value) ? value : value && Array.isArray(value.data) ? value.data : null
  const first = sessionRows(sessions)
  checks.sessionTitles = first ? first.map((s) => s.title) : sessions
  checks.openBoardSession = !!(first && first.some((s) => /openboard/i.test(s.title || "")))

  const before = mockLog()
  let created
  try { created = await h.client.session.create({ title: "OpenBoard probe" }) } catch (e) { created = { error: String(e).slice(0, 300) } }
  checks.created = created && created.id ? { id: created.id, title: created.title } : created
  const rows = (value) => Array.isArray(value) ? value : value && Array.isArray(value.data) ? value.data : null
  if (created && created.id) {
    const beforeTitle = mockLog()
    const listed = rows(await h.client.session.list().catch((e) => ({ error: String(e).slice(0, 200) })))
    checks.listedAfterCreate = !!(listed && listed.some((s) => s.id === created.id && s.title === "OpenBoard probe"))
    let updateResult
    try {
      await h.client.session.update({ sessionID: created.id, title: "OpenBoard probe renamed" })
      updateResult = "ok"
    } catch (e) { updateResult = { error: String(e).slice(0, 300) } }
    const listedUpdated = rows(await h.client.session.list().catch((e) => ({ error: String(e).slice(0, 200) })))
    checks.titleUpdated = updateResult === "ok" && !!(listedUpdated && listedUpdated.some((s) => s.id === created.id && s.title === "OpenBoard probe renamed"))
    checks.updateResult = updateResult
    checks.mockCallsForTitle = mockLog() - beforeTitle
    h.stop()
    await sleep(400)
    h = await startHost({ runDir, proj, version, mockUrl: mock.url })
    const listedRestart = rows(await h.client.session.list().catch((e) => ({ error: String(e).slice(0, 200) })))
    checks.persistedAfterRestart = !!(listedRestart && listedRestart.some((s) => s.id === created.id && s.title === "OpenBoard probe renamed"))
    checks.mockCallsAfterRestart = mockLog() - beforeTitle
    const attempts = []
    let synthetic
    try {
      synthetic = await h.client.session.synthetic({ sessionID: created.id, text: "OpenBoard ready: synthetic" })
      attempts.push({ via: "sdk synthetic", ok: true, type: synthetic?.type, payload: synthetic?.payload ?? null })
    } catch (e) { attempts.push({ via: "sdk synthetic", error: String(e).slice(0, 300) }) }
    await sleep(2000)
    const afterSynthetic = mockLog()
    try {
      await h.client.session.prompt({ sessionID: created.id, text: "ping", noReply: true })
      attempts.push({ via: "sdk prompt noReply", ok: true })
    } catch (e) { attempts.push({ via: "sdk prompt noReply", error: String(e).slice(0, 240) }) }
    await sleep(2000)
    checks.promptAttempts = attempts
    checks.mockCallsAfterSynthetic = afterSynthetic - before
    checks.mockCallsAfterPrompt = mockLog() - afterSynthetic
    checks.synthetic = synthetic && typeof synthetic === "object" ? { id: synthetic.id, type: synthetic.type, payload: synthetic.payload ?? null } : synthetic
    const ctx = await h.client.session.context({ sessionID: created.id }).catch((e) => String(e).slice(0, 200))
    checks.contextMessages = Array.isArray(ctx) ? ctx.length : ctx
  }

  const paths = ["/doc", "/api/doc", "/global/health", "/session/status", "/project"]
  checks.routes = []
  for (const p of paths) {
    const r = await fetch(h.url + p, { headers: h.headers }).catch((e) => ({ status: 0, text: async () => String(e) }))
    const text = await r.text()
    checks.routes.push({ path: p, status: r.status, body: text.slice(0, 160) })
  }
  const log = fs.readFileSync(runDir + `/serve-${version}.log`, "utf8")
  checks.serveMentionsProbe = /ob12-probe/.test(log)
  checks.serveMentionsNoReply = /noReply|no reply/i.test(log)
} catch (e) {
  checks.crash = String(e).slice(0, 400)
}
const pass = !checks.crash
result("t20_visible-" + version, pass ? "PASS" : "FAIL", pass ? "research recorded; TUI and desktop were not opened" : "probe crashed", { checks })
h.stop()
process.exit(pass ? 0 : 1)
