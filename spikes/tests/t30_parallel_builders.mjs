import { spawnSync } from "node:child_process"
import fs from "node:fs"
import { parse, stringify } from "yaml"
import { REPO, runDirFor, startMock, freshProject, startHost, approvedTask, session, call, records, log, sleep, result } from "../lib/h.mjs"

const version = process.argv[2] || "2.5.0"
const runDir = runDirFor("t30-" + version)
const mock = await startMock(runDir)
const proj = freshProject(runDir)
const configPath = proj + "/.board/config.yaml"
const config = parse(fs.readFileSync(configPath, "utf8"))
config.roles.builder.isolation = "worktree"
config.runner = {
  enabled: false,
  max_concurrent: 3,
  max_per_role: 2,
  idle_stop_seconds: 30,
  triggers: [{ kind: "task" }],
}
fs.writeFileSync(configPath, stringify(config))
delete process.env.OPENBOARD_RUNNER
const h = await startHost({ runDir, proj, version, mockUrl: mock.url, env: { OPENBOARD_SWEEP_MS: "1000" } })
const titles = ["parallel first", "parallel second"]
const first = await approvedTask(h, titles[0])
const planner = (await session(h, "planner")).id
const held = await call(h, planner, "board_claim", {})
if (held.json()?.id !== first.spec.id) throw new Error(held.text)
const second = await approvedTask(h, titles[1])
const released = await call(h, planner, "board_release", { id: first.spec.id })
if (released.status !== "completed") throw new Error(released.text)
const ids = [first.task.id, second.task.id]
config.runner.enabled = true
fs.writeFileSync(configPath, stringify(config))

let done = false
let events
const deadline = Date.now() + 90000
do {
  await sleep(500)
  const rows = await records(h)
  done = ids.every((id) => rows.some((row) => row.id === id && row.status === "done"))
  events = log(proj)
} while (Date.now() < deadline && !(done && events.filter(({ type }) => type === "runner_started").every(({ data }) =>
  events.some((event) => event.type === "runner_stopped" && event.data.session === data.session))))

const runner = events.filter(({ type }) => type.startsWith("runner_"))
const worktrees = events.filter(({ type }) => type.startsWith("worktree_"))
const claims = events.filter(({ type, data }) => type === "claimed" && (ids.includes(data.id) || data.lease.role === "builder"))
const starts = runner.filter(({ type, data }) => type === "runner_started" && data.role === "builder")
const stops = starts.map(({ data }) => runner.find((event) => event.type === "runner_stopped" && event.data.session === data.session))
const overlap = starts.length === 2 && stops.every((event) => event && event.seq > starts[1].seq)
const created = worktrees.filter(({ type }) => type === "worktree_created")
const isolated = created.length === 2 && new Set(created.map(({ data }) => data.path)).size === 2 &&
  ids.every((id, i) => created.some(({ data }) => data.id === id && data.branch === `board/${id}-${titles[i].replace(" ", "-")}`))
const builderClaims = claims.filter(({ data }) => data.lease.role === "builder")
const distinct = builderClaims.length === 2 && ids.every((id) => builderClaims.some(({ data }) => data.id === id)) &&
  starts.every(({ data }) => builderClaims.some((event) => event.data.lease.session === data.session))
const claimResults = await Promise.all(starts.map(async ({ data }) => {
  const messages = await h.client.session.context({ sessionID: data.session })
  return messages.flatMap((message) => message.content ?? [])
    .filter((part) => part.type === "tool" && part.name === "board_claim")
    .map(({ state }) => {
      if (state.status !== "completed") return { status: state.status, error: state.error }
      const { id, none, depends_on, error } = JSON.parse(state.content[0].text)
      return { status: state.status, id, none, depends_on, error }
    })
}))
const cleanClaims = claimResults.every((results, i) => {
  const claimed = builderClaims.find(({ data }) => data.lease.session === starts[i].data.session)
  return results[0]?.id === claimed?.data.id && results[0]?.depends_on?.length === 0 &&
    results.every(({ status, error }, j) => (status === "completed" && !error) ||
      (error?.type === "aborted" && j === results.length - 1 && stops[i]?.data.reason === "claim_none"))
})
const verify = spawnSync(process.execPath, [`${REPO}/bin/openboard`, "verify"], { cwd: proj, encoding: "utf8" })
h.stop()
const pass = done && overlap && isolated && distinct && cleanClaims &&
  !runner.some(({ type, data }) => type === "runner_stopped" && data.outcome === "failed") &&
  verify.status === 0 && /projections ok/.test(verify.stdout)
result("t30_parallel_builders-" + version, pass ? "PASS" : "FAIL",
  "two overlapping builder sessions complete independent tasks in distinct worktrees with distinct leases and clean projections",
  { ids, done, overlap, isolated, distinct, cleanClaims, runner, worktrees, claims, claimResults, verify: verify.stdout.trim() })
process.exit(pass ? 0 : 1)
