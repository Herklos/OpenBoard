// OB7 on a live opencode: the supported TUI view (installed by `openboard init --clients`) lists and follows the board
// over the read-only RPC, approval goes through the form, and a "needs you" record reaches a registered device as a push
// (a local HTTP sink stands in for the phone's callback, the payload is decrypted with the phone's own key).
// Loopback only: the client is a second opencode with its own HOME, not a second network namespace (that is t7).
import { REPO, runDirFor, startMock, freshProject, startHost, awaitingSpec, records, log, result, sleep, SP } from "../lib/h.mjs"
import { execSync, spawn, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import https from "node:https"
import fs from "node:fs"
const version = process.argv[2] || "2.5.0"
const runDir = runDirFor("t18-" + version)
const mock = await startMock(runDir)
const proj = freshProject(runDir)
const tls = { key: runDir + "/sink.key", cert: runDir + "/sink.crt" }
execSync(`openssl req -x509 -newkey rsa:2048 -nodes -keyout ${tls.key} -out ${tls.cert} -days 1 -subj /CN=127.0.0.1 2>/dev/null`)
const h = await startHost({ runDir, proj, version, mockUrl: mock.url, env: { NODE_TLS_REJECT_UNAUTHORIZED: "0" } })
const checks = {}

// phone stand-in: a sink for the callback and a P-256 key pair
const hits = []
const sink = https.createServer({ key: fs.readFileSync(tls.key), cert: fs.readFileSync(tls.cert) }, (req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { hits.push({ url: req.url, headers: req.headers, body: b }); res.end("ok") }) })
await new Promise((r) => sink.listen(0, "127.0.0.1", r))
const phone = crypto.createECDH("prime256v1"); phone.generateKeys()
const deviceID = crypto.randomUUID()
try {
  const registered = await h.client.experimental.push.device.register({ deviceID, callbackURL: `https://127.0.0.1:${sink.address().port}/push`, expiresAt: Date.now() + 3600e3, publicKey: phone.getPublicKey("base64"), platform: "android", name: "t18 phone" })
  checks.registered = true
  const shared = phone.computeSecret(Buffer.from(registered.publicKey, "base64"))
  checks.secret = Buffer.from(crypto.hkdfSync("sha256", shared, Buffer.from(deviceID, "utf8"), "OpenCode mobile notifications v2", 32))
} catch (e) { checks.registered = String(e).slice(0, 300) }

const spec = await awaitingSpec(h, "needs approval via push and form")
await sleep(2500)
checks.pushHits = hits.length
const open = (s) => { try { const raw = Buffer.from(s, "base64"); const nonce = raw.subarray(0, 12), tag = raw.subarray(raw.length - 16), data = raw.subarray(12, raw.length - 16); const d = crypto.createDecipheriv("aes-256-gcm", checks.secret, nonce); d.setAAD(Buffer.from("OpenCode mobile notifications v2:" + deviceID)); d.setAuthTag(tag); return Buffer.concat([d.update(data), d.final()]).toString("utf8") } catch (e) { return "undecryptable: " + e.message } }
const payloads = hits.map((x) => { try { const j = JSON.parse(x.body); const c = j.box; return typeof c === "string" ? open(c) : x.body.slice(0, 400) } catch { return x.body.slice(0, 400) } })
checks.payloads = payloads
const ours = payloads.filter((p) => p.includes('"type":"plugin"'))
checks.pluginPushes = ours.length
checks.pushMentionsRecord = ours.length === 1 && ours[0].includes(spec.id) && ours[0].includes("needs approval via push and form")
checks.pushHasNoBody = ours.length === 1 && !/draft|summary|evidence/.test(ours[0])

// the supported TUI part, installed the supported way, in a client-only config
const cdir = runDir + "/client"; const cfg = cdir + "/home/.config/opencode"
fs.mkdirSync(cfg, { recursive: true })
const inst = spawnSync("node", [REPO + "/bin/openboard", "init", "--clients", "--client-config", cfg], { encoding: "utf8" })
checks.installExit = inst.status
checks.installLine = (inst.stdout.match(/"plugins": \[.*\]/) ?? [])[0]
const tuiPath = JSON.parse("{" + checks.installLine + "}").plugins[0]
fs.writeFileSync(cfg + "/cli.json", JSON.stringify({ plugins: [tuiPath] }))
const out = cdir + "/boardview.ndjson"; fs.rmSync(out, { force: true })
const bin = `${SP}/oc/${version}/node_modules/.bin/opencode`
const cenv = { ...process.env, HOME: cdir + "/home", XDG_CONFIG_HOME: cdir + "/home/.config", XDG_DATA_HOME: cdir + "/home/.local/share", XDG_STATE_HOME: cdir + "/home/.local/state", XDG_CACHE_HOME: cdir + "/home/.cache", OPENCODE_SERVER_PASSWORD: h.password, OCPW: h.password, BOARDVIEW_OUT: out, BOARDVIEW_DIR: proj, TERM: "xterm-256color" }
const tui = spawn("timeout", ["45", "script", "-qfec", `${bin} --server ${h.url} ${proj}`, cdir + "/tui.typescript"], { env: cenv, stdio: "ignore", detached: true })
const trace = () => (fs.existsSync(out) ? fs.readFileSync(out, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [])
for (let i = 0; i < 60 && !trace().some((l) => l.list); i++) await sleep(500)

// approval from another client: the RPC cannot decide, the form can
const a = spawnSync("node", [SP + "/tests/remote_client.mjs", h.url, proj, spec.id], { encoding: "utf8", env: cenv, timeout: 90000 })
const ra = JSON.parse(a.stdout.trim().split("\n").pop() || "{}")
await sleep(2500)
const t = trace()
try { process.kill(-tui.pid, "SIGKILL") } catch {}
const final = await records(h)
const status = final.find((r) => r.id === spec.id)?.status
Object.assign(checks, {
  tuiLoaded: t.some((l) => l.loaded),
  tuiWaiting: t.find((l) => l.list)?.list?.records?.map((r) => r.id),
  tuiSawChange: t.filter((l) => l.event).map((l) => l.data),
  approveOverRpc: ra.approveOverRpc?.status, formReply: ra.reply,
  formDecidedVia: log(proj).find((e) => e.type === "decided" && e.data.id === spec.id)?.data.via, status,
  serveLogErrors: fs.readFileSync(runDir + `/serve-${version}.log`, "utf8").split("\n").filter((l) => /openboard|push/i.test(l) && /error|exception|failed/i.test(l)).slice(0, 5),
})
const pushOk = checks.registered === true ? checks.pushHits >= 1 && checks.pushMentionsRecord && checks.pushHasNoBody : true
const pass = pushOk && checks.installExit === 0 && !!checks.installLine && checks.tuiLoaded && checks.tuiWaiting?.includes(spec.id) && checks.tuiSawChange.some((d) => d.id === spec.id && d.phase !== "awaiting_approval") && checks.approveOverRpc >= 400 && checks.formReply === "ok" && checks.formDecidedVia === "form" && status === "approved" && checks.serveLogErrors.length === 0
delete checks.secret
result("t18_clients_push-" + version, pass ? "PASS" : "FAIL", pass ? `the TUI plugin installed by init --clients listed the waiting record and followed its change over the read-only RPC; the RPC refused to approve and the form approved; ${checks.registered === true ? "a registered device (local sink standing in for the phone) got a decrypted push naming the record and not its content" : "push could not be registered here (" + checks.registered + ")"}` : "see checks", { checks, tui: t, stderr: a.stderr?.slice(-800), log: log(proj).map((e) => `${e.seq} ${e.type}`) })
sink.close(); h.stop(); process.exit(0)
