import { spawnSync } from "node:child_process"
import { appendFileSync } from "node:fs"
import { REPO, runDirFor, freshProject, startMock, startHost, warm, rpc, approvedTask, records, log, sleep, result } from "../lib/h.mjs"

const version = process.argv[2] || "2.5.0"
const name = "t31_two_repos-" + version
const runDir = runDirFor("t31-" + version)
const runDir2 = runDirFor("t31-" + version + "-second")
const data = { projects: [] }
let stage = "prepare fixtures"
let h

async function inspect(host, title, { task, spec }) {
  const deadline = Date.now() + 90_000
  let listed
  do {
    listed = await records(host)
    if (listed.some((r) => r.id === task.id && r.title === title && r.status === "done")) break
    await sleep(500)
  } while (Date.now() < deadline)

  const events = log(host.proj)
  const filed = events.filter((e) => e.type === "filed").map(({ data }) => ({ id: data.id, title: data.title }))
  const starts = events.filter((e) => e.type === "runner_started").map((e) => e.data)
  const claims = events.filter((e) => e.type === "claimed" && e.data.id === task.id).map((e) => e.data)
  const pid = events.find((e) => e.type === "server_started")?.data.pid
  const verify = spawnSync(process.execPath, [REPO + "/bin/openboard", "verify"], { cwd: host.proj, encoding: "utf8" })
  const checks = {
    sameServer: pid === host.proc.pid,
    onlyOwnRecords: filed.length === 2
      && filed.some((r) => r.id === spec.id && r.title === title + " spec")
      && filed.some((r) => r.id === task.id && r.title === title),
    done: listed.some((r) => r.id === task.id && r.title === title && r.status === "done"),
    runnerClaims: ["builder", "reviewer"].every((role) => starts.some((start) =>
      start.role === role && claims.some(({ lease }) => lease.session === start.session))),
    verified: verify.status === 0 && /projections ok/.test(verify.stdout),
  }
  return { title, pid, checks, filed, starts, claims, verify: verify.stdout.trim(), verifyError: verify.stderr.trim() }
}

let failure
try {
  delete process.env.OPENBOARD_RUNNER
  const proj = freshProject(runDir)
  const proj2 = freshProject(runDir2)
  for (const project of [proj, proj2]) {
    appendFileSync(project + "/.board/config.yaml", "\nrunner:\n  enabled: true\n  triggers:\n    - { kind: task }\n")
  }
  const mock = await startMock(runDir)
  stage = "start server in first location"
  h = await startHost({ runDir, proj, version, mockUrl: mock.url, env: { OPENBOARD_SWEEP_MS: "1000" } })
  data.serverPid = h.proc.pid
  const second = { ...h, proj: proj2 }
  stage = "load second location on the same server"
  await warm(second)
  const list = await rpc(second, "list")
  if (list.status !== 200 || !Array.isArray(list.body?.output?.records)) {
    throw new Error(`OpenBoard list returned HTTP ${list.status}: ${JSON.stringify(list.body)}`)
  }

  const projects = [[h, "first repository task"], [second, "second repository task"]]
  const filed = []
  for (const [host, title] of projects) {
    stage = `file ${title}`
    const work = await approvedTask(host, title)
    if (!work.task?.id) throw new Error("board_file did not return a task")
    filed.push(work)
  }
  stage = "check both journals and projections"
  data.projects = await Promise.all(projects.map(([host, title], i) => inspect(host, title, filed[i])))
  failure = data.projects.flatMap(({ title, checks }) =>
    Object.keys(checks).filter((key) => !checks[key]).map((key) => `${title}: ${key}`)).join(", ")
} catch (error) {
  failure = `${stage}: ${error.message}`
} finally {
  h?.stop()
}
result(name, failure ? "FAIL" : "PASS", failure || "One opencode server ran a builder and reviewer for each location. Both tasks reached done, each journal contained only its own records, and both projections verified.", data)
process.exit(failure ? 1 : 0)
