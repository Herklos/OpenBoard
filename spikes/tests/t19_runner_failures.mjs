// OB11: a scripted model returns 429, then 500, then does the work. The cause is on runner_stopped,
// the gap grows, and the runner continues by itself. Triggers keep the planner split_tasks session (OB20) from taking the scripted errors. A separate board samples HTTP 402.
import { REPO, runDirFor, startMock, freshProject, startHost, approvedTask, records, log, sleep, result } from "../lib/h.mjs"
import { spawnSync } from "node:child_process"
import fs from "node:fs"

const version = process.argv[2] || "2.5.0"
const runDir = runDirFor("t19-" + version)
const mock = await startMock(runDir)
const env = { OPENBOARD_SWEEP_MS: "1000" }
const enable = (proj) => {
  const cfg = proj + "/.board/config.yaml"
  fs.writeFileSync(cfg, fs.readFileSync(cfg, "utf8").replace(/\nrunner:[\s\S]*?(?=\n\S|$)/, "") + "\nrunner:\n  enabled: true\n  max_concurrent: 1\n  max_per_role: 1\n  idle_stop_seconds: 90\n  max_sessions_per_day: 20\n  triggers:\n    - { kind: task, step: builder.implement }\n    - { kind: task, step: reviewer.verify }\n")
}
const fails = (proj) => log(proj).filter((e) => e.type === "runner_stopped" && e.data?.outcome === "failed")
// Ceiling only: the deadline bounds the wait for runner_stopped, runner_suspended or a done record. Pass still requires the causes, the gaps and status done.
const FIRST_FAIL_CEILING_MS = 90000
const SECOND_FAIL_CEILING_MS = 180000
const DONE_CEILING_MS = 240000
const waitJournal = (proj, pred, ceilingMs) => new Promise((resolve) => {
  const file = proj + "/.board/log/events.ndjson"
  let settled = false
  let busy = false
  let again = false
  const finish = (value) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    try { watcher?.close() } catch {}
    resolve(value)
  }
  const check = async () => {
    if (settled) return
    if (busy) { again = true; return }
    busy = true
    let ok = false
    try { ok = await pred() } catch {}
    busy = false
    if (settled) return
    if (ok) finish(true)
    else if (again) { again = false; check() }
  }
  let watcher
  try { watcher = fs.watch(file, () => { check() }) } catch {}
  const timer = setTimeout(async () => { await check(); finish(false) }, ceilingMs)
  check()
})
const waitFails = (proj, n, ceilingMs) => waitJournal(proj, () => fails(proj).length >= n, ceilingMs)
const dumpSession = async (h, sid) => {
  const one = async (fn) => { try { return await fn() } catch (e) { return { thrown: String(e?.message || e) } } }
  return {
    get: await one(() => h.client.session.get({ sessionID: sid, location: { directory: h.proj } })),
    context: await one(() => h.client.session.context({ sessionID: sid, location: { directory: h.proj } })),
  }
}

const probes = {}
for (const status of [429, 402, 500]) {
  const r = await fetch(mock.url.replace(/\/v1$/, "") + "/v1/chat/completions?probe=" + status, { method: "POST", body: "{}" })
  probes[status] = { status: r.status, body: await r.text() }
}

const sampleDir = runDir + "/sample-402"
fs.mkdirSync(sampleDir, { recursive: true })
fs.writeFileSync(runDir + "/mock-errors.json", JSON.stringify([{ status: 402, code: "insufficient_quota", message: "payment required" }]))
const proj402 = freshProject(sampleDir)
enable(proj402)
let h402 = await startHost({ runDir: sampleDir, proj: proj402, version, mockUrl: mock.url, env })
await approvedTask(h402, "quota sample")
const saw402 = await waitFails(proj402, 1, FIRST_FAIL_CEILING_MS)
const ev402 = fails(proj402)[0]
const api402 = ev402 ? await dumpSession(h402, ev402.data.session) : null
fs.writeFileSync(runDir + "/api-402.json", JSON.stringify({ cause: ev402?.data?.cause, api: api402 }, null, 2).slice(0, 200000))
h402.stop()
try { process.kill(-mock.proc.pid, "SIGKILL") } catch {}
await sleep(300)
const mock2 = await startMock(runDir)

fs.writeFileSync(runDir + "/mock-errors.json", JSON.stringify([
  { status: 429, code: "rate_limit_exceeded", message: "slow down" },
  { status: 500, code: "server_error", message: "boom" },
]))
const proj = freshProject(runDir)
enable(proj)
let h = await startHost({ runDir, proj, version, mockUrl: mock2.url, env })
const { task } = await approvedTask(h, "then it works")
const saw429 = await waitFails(proj, 1, FIRST_FAIL_CEILING_MS)
const ev429 = fails(proj)[0]
const api429 = ev429 ? await dumpSession(h, ev429.data.session) : null
fs.writeFileSync(runDir + "/api-429.json", JSON.stringify({ cause: ev429?.data?.cause, api: api429 }, null, 2).slice(0, 200000))
const saw500 = await waitFails(proj, 2, SECOND_FAIL_CEILING_MS)
const ev500 = fails(proj)[1]
const api500 = ev500 ? await dumpSession(h, ev500.data.session) : null
fs.writeFileSync(runDir + "/api-500.json", JSON.stringify({ cause: ev500?.data?.cause, api: api500 }, null, 2).slice(0, 200000))
const done = await waitJournal(proj, async () => {
  const row = (await records(h)).find((r) => r.id === task.id)
  return row?.status === "done"
}, DONE_CEILING_MS)
const stopped = fails(proj).filter((e) => e.data?.role === "builder")
const starts = log(proj).filter((e) => e.type === "runner_started" && e.data?.role === "builder")
const gap = (a, b) => a && b ? Date.parse(b.ts) - Date.parse(a.ts) : -1
const gap1 = gap(stopped[0], starts[1])
const gap2 = gap(stopped[1], starts[2])
const causes = stopped.slice(0, 2).map((e) => e.data.cause)
h.stop()
const cli = (...a) => spawnSync(process.execPath, [`${REPO}/bin/openboard`, ...a], { cwd: proj, encoding: "utf8" })
const status = cli("status")
const tail = cli("tail", "--once", "-n", "20")
fs.writeFileSync(runDir + "/status.txt", status.stdout || "")
fs.writeFileSync(runDir + "/tail.txt", tail.stdout || "")
const pass = saw402 && ev402?.data?.cause?.kind === "quota" && ev402?.data?.cause?.status === 402
  && saw429 && saw500 && done
  && causes[0]?.kind === "quota" && causes[0]?.status === 429
  && causes[1]?.kind === "provider_error" && causes[1]?.status === 500
  && gap1 >= 25000 && gap2 >= 90000
  && status.status === 0 && /Runner:/.test(status.stdout)
  && tail.status === 0 && /runner /.test(tail.stdout)
result("t19_runner_failures-" + version, pass ? "PASS" : "FAIL", "429 then 500 are on runner_stopped, the wait grows, then the record reaches done with no resume command; 402 is quota", { saw402, causes, gap1, gap2, done, probes, status: (status.stdout || "").trim(), tail: (tail.stdout || "").trim() })
process.exit(0)
