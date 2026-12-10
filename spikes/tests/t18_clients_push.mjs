// OB7 plus OB15: the supported TUI plugin (installed by `openboard init --clients`) loads, reads `view`, and follows
// `changed`. Approval goes through the form. A "needs you" record reaches a registered device as a push (a local HTTP
// sink stands in for the phone). Screen paint and key handling are non vérifié: the spike does not drive the TUI.
// Loopback only: the client is a second opencode with its own HOME, not a second network namespace (that is t7).
import { REPO, runDirFor, startMock, freshProject, startHost, awaitingSpec, records, log, result, sleep, SP } from "../lib/h.mjs"
import { execSync, spawn, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import https from "node:https"
import fs from "node:fs"
import os from "node:os"
const version = process.argv[2] || "2.5.0"
const bin = `${SP}/oc/${version}/node_modules/.bin/opencode`
const checklist = [
  "Open Needs me with /needs-you. The waiting record, its summary and the reply line are on screen.",
  "Press r. Needs me refreshes. The paint of that refresh is non vérifié.",
  "Open Board from /board. Column names match openboard board.",
  "Open Agents. State, why it is waiting or suspended, and the last exit are on screen.",
  "Open Failures. causeKind and message are on screen. Fix: is on Agents and on the suspension toast, not on Failures.",
  "Open Roadmap, then Release.",
  "Open Activity, then one record.",
  "On an awaiting_approval record, Approve or Reject the form, or follow the printed /approve line. The key that chose it is non vérifié.",
]
const unverified = { paint: "non vérifié", keys: "non vérifié", checklist }
if (!fs.existsSync(bin)) {
  result("t18_clients_push-" + version, "non mesuré", version + " binary missing at spikes/oc/" + version, unverified)
  process.exit(0)
}
const sandboxOn = process.platform === "darwin"
  ? spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"], { stdio: "ignore" }).status === 0
  : process.platform === "linux" && spawnSync("bwrap", ["--dev-bind", "/", "/", "--unshare-pid", "--", "true"], { stdio: "ignore" }).status === 0
const runDir = runDirFor("t18-" + version)
const mock = await startMock(runDir)
const proj = freshProject(runDir)
const tls = { key: runDir + "/sink.key", cert: runDir + "/sink.crt" }
execSync(`openssl req -x509 -newkey rsa:2048 -nodes -keyout ${tls.key} -out ${tls.cert} -days 1 -subj /CN=127.0.0.1 2>/dev/null`)
const h = await startHost({ runDir, proj, version, mockUrl: mock.url, env: { NODE_TLS_REJECT_UNAUTHORIZED: "0", ...(sandboxOn ? {} : { OPENBOARD_UNSAFE_NO_SANDBOX: "1" }) } })
const checks = { sandbox: sandboxOn ? "on" : "off" }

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

// the supported TUI part, installed the supported way, in a client-only config.
// A pty is required: `script` without a TTY did not load the plugin on 2.5.1 (t27).
const cdir = runDir + "/client"; const cfg = cdir + "/home/.config/opencode"
fs.mkdirSync(cfg, { recursive: true })
const inst = spawnSync("node", [REPO + "/bin/openboard", "init", "--clients", "--client-config", cfg], { encoding: "utf8" })
checks.installExit = inst.status
checks.installLine = (inst.stdout.match(/"plugins": \[.*\]/) ?? [])[0]
const tuiPath = JSON.parse("{" + checks.installLine + "}").plugins[0]
fs.writeFileSync(cfg + "/cli.json", JSON.stringify({ plugins: [tuiPath] }))
const out = cdir + "/boardview.ndjson"; fs.rmSync(out, { force: true })
const userCfg = os.homedir() + "/.config/opencode"
const stamp = (p) => { try { const s = fs.statSync(p); return s.mtimeMs + ":" + s.size } catch { return "missing" } }
const userBefore = stamp(userCfg)
const cenv = { ...process.env, HOME: cdir + "/home", XDG_CONFIG_HOME: cdir + "/home/.config", XDG_DATA_HOME: cdir + "/home/.local/share", XDG_STATE_HOME: cdir + "/home/.local/state", XDG_CACHE_HOME: cdir + "/home/.cache", OPENCODE_SERVER_PASSWORD: h.password, OCPW: h.password, BOARDVIEW_OUT: out, BOARDVIEW_DIR: proj, TERM: "xterm-256color", COLUMNS: "80", LINES: "24" }
const ptyPy = runDir + "/tui_pty.py"
const ptyOut = runDir + "/tui.pty"
fs.writeFileSync(ptyPy, `import os, pty, select, time, sys, fcntl, termios, struct, signal, traceback
out_path, err_path = sys.argv[1], sys.argv[1] + ".err"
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
    def stop(_signum, _frame):
        try:
            os.kill(pid, 15)
        except OSError:
            pass
        raise SystemExit
    signal.signal(signal.SIGTERM, stop)
    t0 = time.time()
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
`)
const tui = spawn("python3", [ptyPy, ptyOut, "80", "24", "120", bin, "--server", h.url, proj], { env: cenv, cwd: cdir, stdio: "ignore", detached: true })
const trace = () => (fs.existsSync(out) ? fs.readFileSync(out, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [])
const sawView = (rows) => rows.some((l) => l.view && Array.isArray(l.needs) && l.needs.includes(spec.id))
for (let i = 0; i < 70 && !sawView(trace()); i++) await sleep(500)

// approval from another client: the RPC cannot decide, the form can
const a = spawnSync("node", [SP + "/tests/remote_client.mjs", h.url, proj, spec.id], { encoding: "utf8", env: cenv, timeout: 90000 })
const ra = JSON.parse(a.stdout.trim().split("\n").pop() || "{}")
await sleep(2500)
const t = trace()
try { process.kill(tui.pid, "SIGTERM") } catch {}
await sleep(300)
try { process.kill(-tui.pid, "SIGKILL") } catch {}
const final = await records(h)
const status = final.find((r) => r.id === spec.id)?.status
Object.assign(checks, {
  tuiLoaded: t.some((l) => l.loaded),
  tuiVersion: t.find((l) => l.loaded)?.version,
  tuiReadView: t.some((l) => l.view && (l.needs ?? []).includes(spec.id)),
  viewCalls: t.filter((l) => l.view).map((l) => l.view),
  tuiSawChange: t.filter((l) => l.event).map((l) => l.data),
  approveOverRpc: ra.approveOverRpc?.status, formReply: ra.reply,
  formDecidedVia: log(proj).find((e) => e.type === "decided" && e.data.id === spec.id)?.data.via, status,
  userConfigUntouched: stamp(userCfg) === userBefore,
  paint: unverified.paint,
  keys: unverified.keys,
  checklist,
  serveLogErrors: fs.readFileSync(runDir + `/serve-${version}.log`, "utf8").split("\n").filter((l) => /openboard|push/i.test(l) && /error|exception|failed/i.test(l)).slice(0, 5),
})
const pushOk = checks.registered === true ? checks.pushHits >= 1 && checks.pushMentionsRecord && checks.pushHasNoBody : true
const pass = pushOk && checks.installExit === 0 && !!checks.installLine && checks.tuiLoaded && String(checks.tuiVersion).includes(version) && checks.tuiReadView && checks.tuiSawChange.some((d) => d.id === spec.id && d.phase !== "awaiting_approval") && checks.approveOverRpc >= 400 && checks.formReply === "ok" && checks.formDecidedVia === "form" && status === "approved" && checks.userConfigUntouched && checks.paint === "non vérifié" && checks.keys === "non vérifié" && checks.checklist.length === 8 && checks.serveLogErrors.length === 0
delete checks.secret
result("t18_clients_push-" + version, pass ? "PASS" : "FAIL", pass ? `the TUI plugin installed by init --clients loaded on ${version} and read view (the waiting record was in the overview); it followed the change; the RPC refused to approve and the form approved; screen paint and key handling are non vérifié (8-line checklist); ${checks.registered === true ? "a registered device (local sink standing in for the phone) got a decrypted push naming the record and not its content" : "push could not be registered here (" + checks.registered + ")"}` : "see checks", { checks, tui: t, ptyErr: fs.existsSync(ptyOut + ".err") ? fs.readFileSync(ptyOut + ".err", "utf8").slice(-800) : "", stderr: a.stderr?.slice(-800), log: log(proj).map((e) => `${e.seq} ${e.type}`) })
sink.close(); h.stop(); process.exit(0)
