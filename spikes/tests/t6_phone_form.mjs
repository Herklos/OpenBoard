// Test 6 (HTTP client standing in for a phone): the approval form arrives, does not survive a restart, and the plugin
// re-issues it from the log; a reply after the restart approves. Run with graceful for SIGTERM instead of kill -9.
import { runDirFor, startMock, freshProject, startHost, awaitingSpec, records, log, result, sleep, OpenCode } from "../lib/h.mjs"
import fs from "node:fs"
const version = process.argv[2] || "2.5.0"
const graceful = process.argv[3] === "graceful"
const runDir = runDirFor("t6-" + version + (graceful ? "-graceful" : ""))
const mock = await startMock(runDir)
const proj = freshProject(runDir)
fs.appendFileSync(proj + "/.board/config.yaml", "\nrunner:\n  enabled: false\n")
let h = await startHost({ runDir, proj, version, mockUrl: mock.url })
const { port, password } = h
const phone = () => OpenCode.make({ baseUrl: h.url, headers: h.headers })
const loc = { location: { directory: proj } }
const seen = []
const ac = new AbortController()
void (async () => { try { for await (const e of phone().event.subscribe({ types: ["form.created", "form.replied", "form.cancelled"], signal: ac.signal })) seen.push({ type: e.type, id: e.data?.id ?? e.data?.form?.id, title: e.data?.title ?? e.data?.form?.title }) } catch {} })()
await sleep(800)
const spec = await awaitingSpec(h)
await sleep(1000)
const formsBefore = (await phone().form.list(loc)).data.filter((x) => String(x.title).includes(spec.id))
if (graceful) { process.kill(-h.proc.pid, "SIGTERM"); await sleep(3000) } else h.stop()
ac.abort(); await sleep(500)
h = await startHost({ runDir, proj, version, mockUrl: mock.url, port, password })
await sleep(1500)
const formsWhileReader = (await phone().form.list(loc)).data.filter((x) => String(x.title).includes(spec.id))
const inbox = proj + "/.board/inbox"
fs.mkdirSync(inbox, { recursive: true })
const item = { version: 1, id: "0123456789abcdef", created_at: new Date().toISOString(), by: { user: "spike" }, action: "runner_stop", args: {} }
fs.writeFileSync(inbox + "/20261211T000000000Z-0123456789abcdef.json", JSON.stringify(item) + "\n")
let formsAfter = []
const woke = Date.now()
while (Date.now() - woke < 20000) {
  formsAfter = (await phone().form.list(loc)).data.filter((x) => String(x.title).includes(spec.id))
  if (formsAfter.length) break
  await sleep(250)
}
const native = formsAfter.some((x) => formsBefore.some((b) => b.id === x.id))
const f = formsAfter[0]
const reply = f ? await phone().session.form.reply({ sessionID: f.sessionID, formID: f.id, answer: { approve: true } }).then(() => "ok", (e) => String(e)) : "form gone"
await sleep(1500)
const rec = (await records(h)).find((r) => r.id === spec.id)
const via = log(proj).find((e) => e.type === "decided" && e.data.id === spec.id)?.data.via
const checks = { formEventArrived: seen.some((s) => s.type === "form.created" && String(s.title).includes(spec.id)), formListedBeforeStop: formsBefore.length === 1, readerDidNotReconcile: formsWhileReader.length === 0, nativeFormSurvivedRestart: native, reissuedFormAfterWriter: !native && formsAfter.length === 1, stop: graceful ? "SIGTERM" : "SIGKILL", replyAfterRestart: reply, status: rec.status, decidedVia: via }
const pass = checks.formEventArrived && checks.formListedBeforeStop && checks.readerDidNotReconcile && checks.reissuedFormAfterWriter && reply === "ok" && rec.status === "approved" && via === "form"
result("t6_phone_form-" + version + (graceful ? "-graceful" : ""), pass ? "PASS" : "FAIL", `form.created event received; the native form ${native ? "survived" : "did not survive"} the restart; the plugin re-issued it from the log and a reply after the restart approved the record`, { checks, seen, formsBefore, formsAfter })
h.stop(); process.exit(0)
