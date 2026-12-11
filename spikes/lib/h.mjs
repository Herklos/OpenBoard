// Harness: scripted mock LLM, one opencode server per test on an ephemeral port, project copied from this repository.
import { spawn, execSync } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import crypto from "node:crypto"
import { fileURLToPath } from "node:url"
import path from "node:path"
import { OpenCode } from "@opencode/client"
export const SP = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
// Outside the repository: opencode also loads the .opencode directories of every parent of the project.
export const RUN = process.env.OB_RUN || path.join(process.env.HOME, "Documents/dev/Perso/ob22-work/tmp/openboard-spikes")
export const REPO = path.dirname(SP)
export { OpenCode }
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const freeport = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)) }) })
const procs = []
process.on("exit", () => procs.forEach((p) => { try { process.kill(-p.pid, "SIGKILL") } catch {} }))

export function runDirFor(name) {
  const d = `${RUN}/${name}`
  fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true })
  return d
}

export async function startMock(runDir) {
  const port = await freeport()
  const p = spawn("node", [SP + "/lib/mockllm.mjs", String(port), runDir + "/mockllm.ndjson"], { detached: true, stdio: "ignore" })
  procs.push(p)
  await sleep(300)
  return { url: `http://127.0.0.1:${port}/v1`, port, proc: p }
}

export function envFor(runDir, extra = {}) {
  const home = runDir + "/home"
  fs.mkdirSync(home, { recursive: true })
  return { ...process.env, HOME: home, XDG_CONFIG_HOME: home + "/.config", XDG_DATA_HOME: home + "/.local/share", XDG_STATE_HOME: home + "/.local/state", XDG_CACHE_HOME: home + "/.cache", OPENCODE_DISABLE_AUTOUPDATE: "1", FAKEA_KEY: "x", FAKEB_KEY: "x", ...extra }
}

/**
 * A temp git project prepared by `openboard init` (the built plugin bundle, agents, skills, .board/ templates), with the two fake providers.
 * fakea is the builder and planner family, fakeb the reviewer family. Real agent models are swapped, nothing else.
 * shellAll: the builder may run any shell command, so attacks reach the sandbox and the hooks instead of an ask.
 * builderRules: more permission rules appended to the builder (the last match wins).
 */
export function freshProject(runDir, { leaseMinutes, reviewerModel = "fakeb/m1", shellAll = true, builderRules = [] } = {}) {
  const proj = runDir + "/proj"
  fs.rmSync(proj, { recursive: true, force: true })
  fs.mkdirSync(proj, { recursive: true })
  execSync(`npm run build --silent && node ${REPO}/bin/openboard init ${proj}`, { cwd: REPO, stdio: "pipe" })
  fs.copyFileSync(SP + "/opencode.fixture.jsonc", proj + "/opencode.jsonc")
  const agent = (n, f) => { const p = `${proj}/.opencode/agents/${n}.md`; fs.writeFileSync(p, f(fs.readFileSync(p, "utf8"))) }
  const model = (m) => (s) => s.replace(/^model: .*$/m, `model: ${m}`)
  agent("planner", model("fakea/m1")); agent("builder", model("fakea/m1")); agent("reviewer", model(reviewerModel)); agent("owner", (s) => s.replace(/^mode: primary$/m, "mode: primary\nmodel: fakeb/m1"))
  const extra = [...(shellAll ? [{ action: "shell", resource: "*", effect: "allow" }] : []), ...builderRules]
  agent("builder", (s) => s.replace(/\n---\n/, "\n" + extra.map((r) => `  - action: ${r.action}\n    resource: "${r.resource}"\n    effect: ${r.effect}\n`).join("") + "---\n"))
  const cfg = proj + "/.board/config.yaml"
  let c = fs.readFileSync(cfg, "utf8").replace(/\nfamilies:[\s\S]*$/, "\nfamilies:\n  - { contains: fakea, family: alpha }\n  - { contains: fakeb, family: beta }\n")
  if (leaseMinutes) c = c.replace(/^lease_minutes: .*$/m, `lease_minutes: ${leaseMinutes}`)
  fs.writeFileSync(cfg, c)
  execSync(`cd ${proj} && git init -q && git add -A && git -c user.name=spike -c user.email=spike@example.invalid commit -qm fixture`)
  return proj
}

export async function startHost({ runDir, proj, version = "2.5.0", hostname = "127.0.0.1", port, mockUrl, password, env = {} }, restarted = false) {
  port ??= await freeport()
  password ??= crypto.randomBytes(12).toString("hex")
  const bin = `${SP}/oc/${version}/node_modules/.bin/opencode`
  const log = fs.openSync(runDir + `/serve-${version}.log`, "a")
  const p = spawn(bin, ["serve", "--hostname", hostname, "--port", String(port), "--print-logs"], { cwd: proj, detached: true, stdio: ["ignore", log, log], env: envFor(runDir, { MOCK_URL: mockUrl, OPENCODE_SERVER_PASSWORD: password, ...env }) })
  procs.push(p)
  const url = `http://${hostname}:${port}`
  const headers = { authorization: "Basic " + Buffer.from("opencode:" + password).toString("base64") }
  const stop = () => { try { process.kill(-p.pid, "SIGKILL") } catch {} }
  const bound = 120_000
  const t0 = Date.now()
  let ready = false
  while (Date.now() - t0 < bound) {
    try { const r = await fetch(url + "/api/info", { headers }); if (r.ok) { ready = true; break } } catch {}
    await sleep(200)
  }
  if (!ready) {
    stop()
    if (!restarted) return startHost({ runDir, proj, version, hostname, port, mockUrl, password, env }, true)
    throw new Error(`startHost: opencode serve was not ready within 120s (${url})`)
  }
  const client = OpenCode.make({ baseUrl: url, headers })
  const h = { url, headers, proj, client }
  try { await warm(h) } catch (e) {
    stop()
    if (!restarted && String(e && e.message).includes("120s"))
      return startHost({ runDir, proj, version, hostname, port, mockUrl, password, env }, true)
    throw e
  }
  return { ...h, port, password, proc: p, version, stop }
}

/** The RPC answers only once the project location is loaded on the server: touch it, then retry until it does. */
export async function warm(h) {
  const t0 = Date.now()
  for (;;) {
    if (Date.now() - t0 > 120_000) throw new Error(`warm: project location was not loaded within 120s (${h.proj})`)
    await h.client.location.get({ location: { directory: h.proj } }).catch(() => {})
    if ((await rpc(h, "list")).status !== 400) return
    await sleep(200)
  }
}

export async function rpc(h, method, input = {}) {
  const r = await fetch(`${h.url}/api/rpc/openboard/${method}`, { method: "POST", headers: { ...h.headers, "content-type": "application/json", "x-opencode-directory": h.proj }, body: JSON.stringify({ input, location: { directory: h.proj } }) })
  const t = await r.text()
  try { return { status: r.status, body: JSON.parse(t) } } catch { return { status: r.status, body: t } }
}
export const records = async (h) => (await rpc(h, "list")).body.output.records

export const session = (h, agent, model, title = agent) => h.client.session.create({ agent, title, model, location: { directory: h.proj } })
export async function promptWait(h, sid, text, timeout = 60000) {
  await h.client.session.prompt({ sessionID: sid, text })
  const t0 = Date.now()
  await sleep(300)
  while (Date.now() - t0 < timeout) {
    const act = await h.client.session.active().catch(() => ({}))
    if (!act?.[sid]) break
    await sleep(200)
  }
  return h.client.session.context({ sessionID: sid })
}
/** One scripted tool call; returns the last tool part's status and text. */
const toolParts = (ctx) => ctx.flatMap((m) => m.content ?? []).filter((c) => c.type === "tool")
export async function call(h, sid, tool, args, timeout) {
  // Take the tool part this prompt produced, never the previous one of the same session: wait briefly for a new part.
  const before = toolParts(await h.client.session.context({ sessionID: sid }).catch(() => [])).length
  let ctx = await promptWait(h, sid, `CALL ${tool} ${JSON.stringify(args)}`, timeout)
  for (let n = 0; toolParts(ctx).length <= before && n < 15; n++) {
    await sleep(200)
    ctx = await h.client.session.context({ sessionID: sid })
  }
  const t = toolParts(ctx).pop()
  return { status: t?.state?.status, text: JSON.stringify(t?.state?.content ?? t?.state?.error ?? t?.state ?? null), json: () => { try { return JSON.parse(JSON.parse(t.state.content[0].text)) } catch { try { return JSON.parse(t.state.content[0].text) } catch { return undefined } } } }
}
export const log = (proj) => fs.existsSync(proj + "/.board/log/events.ndjson") ? fs.readFileSync(proj + "/.board/log/events.ndjson", "utf8").trim().split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return { torn: l } } }) : []

/** Drive a record through the real tools: spec row, critique by the other family, owner approval, task, build, verify. */
export async function approvedTask(h, title = "work", reviewerModel) {
  const p = (await session(h, "planner")).id
  const spec = (await call(h, p, "board_file", { kind: "spec_row", title: title + " spec" })).json()
  await call(h, p, "board_claim", {})
  await call(h, p, "board_submit", { id: spec.id, summary: "draft" })
  const r = (await session(h, "reviewer", reviewerModel)).id
  await call(h, r, "board_claim", {})
  await call(h, r, "board_verify", { id: spec.id, verdict: "accept" })
  const o = (await session(h, "owner")).id
  await call(h, o, "board_decide", { id: spec.id, decision: "approve" })
  const b = (await session(h, "builder")).id
  const task = (await call(h, b, "board_file", { kind: "task", title, cites: [spec.id] })).json()
  return { spec, task, builder: b }
}

/** A spec row critiqued by the other family and now waiting for the owner. */
export async function awaitingSpec(h, title = "needs approval") {
  const p = (await session(h, "planner")).id
  const spec = (await call(h, p, "board_file", { kind: "spec_row", title })).json()
  await call(h, p, "board_claim", {}); await call(h, p, "board_submit", { id: spec.id, summary: "draft" })
  const r = (await session(h, "reviewer")).id
  await call(h, r, "board_claim", {}); await call(h, r, "board_verify", { id: spec.id, verdict: "accept" })
  return spec
}

export function result(name, verdict, why, data) {
  fs.mkdirSync(SP + "/evidence", { recursive: true })
  fs.writeFileSync(`${SP}/evidence/${name}.json`, JSON.stringify({ test: name, verdict, why, platform: process.platform, data, at: new Date().toISOString() }, null, 2) + "\n")
  console.log(`${name}: ${verdict} - ${why}`)
  return verdict
}

/** Linux-only spikes (netns, bwrap). On any other OS, write a motivated SKIP and return true. */
export function skipNeedsLinux(name) {
  if (process.platform === "linux") return false
  result(name, "SKIP", "needs Linux", { platform: process.platform })
  return true
}
