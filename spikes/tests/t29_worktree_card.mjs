// OB19 spike: globalThis sharing, .opencode symlink vs copy, git commit under the product Seatbelt profile.
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { REPO, runDirFor, startMock, freshProject, startHost, session, call, log, result, sleep } from "../lib/h.mjs"

const version = process.argv[2] || "2.5.0"
const ocRoot = path.join(REPO, "spikes/oc", version)
const ready = fs.existsSync(path.join(ocRoot, ".ready")) || fs.existsSync(path.join(ocRoot, "node_modules", ".bin", "opencode"))
if (!ready) {
  result("t29_worktree_card-" + version, "FAIL", `missing spikes/oc/${version}; opencode ${version} was not installed here`, {})
  process.exit(1)
}
const runDir = runDirFor("t29-" + version)
const trees = fs.mkdtempSync(path.join(runDir, "trees-"))
const proof = path.join(trees, "global.jsonl")
const mock = await startMock(runDir)
const proj = freshProject(runDir, { shellAll: true })
const probe = `
import fs from "node:fs"
const key = Symbol.for("openboard.t29")
export default {
  id: "t29-mark",
  async setup(ctx) {
    const n = (globalThis[key] = (globalThis[key] ?? 0) + 1)
    fs.appendFileSync(${JSON.stringify(proof)}, JSON.stringify({ n, pid: process.pid, dir: ctx.location?.directory, same: globalThis[key] === n }) + "\\n")
  },
}
`
fs.writeFileSync(path.join(proj, ".opencode/plugins/t29-mark.js"), probe)
spawnSync("git", ["add", "-A"], { cwd: proj })
spawnSync("git", ["-c", "user.name=spike", "-c", "user.email=spike@example.invalid", "commit", "-qm", "probe"], { cwd: proj })
const wt = path.join(trees, "card")
spawnSync("git", ["worktree", "add", "-b", "board/T-1-spike", wt, "HEAD"], { cwd: proj, encoding: "utf8" })
const common = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: wt, encoding: "utf8" }).stdout.trim()

let h = await startHost({ runDir, proj, version, mockUrl: mock.url, env: { OPENBOARD_RUNNER: "0" } })
let sid
let createError
try {
  sid = (await h.client.session.create({ agent: "builder", title: "worktree", location: { directory: wt } })).id
} catch (e) {
  createError = String(e && e.message || e).slice(0, 400)
}
await sleep(800)
h.stop()
const marks = fs.existsSync(proof) ? fs.readFileSync(proof, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []
const pids = [...new Set(marks.map((m) => m.pid))]
const globalShared = marks.length >= 2 && pids.length === 1 && marks[1].n === 2

// (b) symlink .opencode, and a worktree with no .opencode
function bootCount(label, mutate) {
  const dir = path.join(trees, label)
  spawnSync("git", ["worktree", "add", "-b", "board/" + label, dir, "HEAD"], { cwd: proj, encoding: "utf8" })
  mutate(dir)
  return dir
}
const linked = bootCount("linked", (dir) => {
  fs.rmSync(path.join(dir, ".opencode"), { recursive: true, force: true })
  fs.symlinkSync(path.join(proj, ".opencode"), path.join(dir, ".opencode"))
})
const bare = bootCount("bare", (dir) => {
  fs.rmSync(path.join(dir, ".opencode"), { recursive: true, force: true })
})
fs.writeFileSync(proof, "")
fs.mkdirSync(runDir + "/b", { recursive: true })
const h2 = await startHost({ runDir: runDir + "/b", proj, version, mockUrl: mock.url, env: { OPENBOARD_RUNNER: "0" } })
const ask = async (dir) => {
  try {
    const id = (await h2.client.session.create({ agent: "builder", title: dir, location: { directory: dir } })).id
    const tool = await call({ ...h2, proj: dir }, id, "board_list", {}, 45000).catch((e) => ({ status: "error", text: String(e && e.message || e) }))
    return { id, toolStatus: tool?.status, toolText: (tool?.text || "").slice(0, 180) }
  } catch (e) {
    return { error: String(e && e.message || e).slice(0, 300) }
  }
}
const linkedSession = await ask(linked)
const bareSession = await ask(bare)
const mainLinesBeforeWrite = fs.existsSync(proj + "/.board/log/events.ndjson")
  ? fs.readFileSync(proj + "/.board/log/events.ndjson", "utf8").trim().split("\n").filter(Boolean).length : 0
let write = null
try {
  const planner = (await h2.client.session.create({ agent: "planner", title: "file", location: { directory: linked } })).id
  write = await call({ ...h2, proj: linked }, planner, "board_file", { kind: "spec_row", title: "from worktree" }, 45000)
} catch (e) { write = { status: "error", text: String(e && e.message || e).slice(0, 300) } }
await sleep(400)
const mainLinesAfterWrite = fs.existsSync(proj + "/.board/log/events.ndjson")
  ? fs.readFileSync(proj + "/.board/log/events.ndjson", "utf8").trim().split("\n").filter(Boolean).length : 0
const linkedLog = path.join(linked, ".board/log/events.ndjson")
const linkedJournal = fs.existsSync(linkedLog) ? fs.readFileSync(linkedLog, "utf8").trim().split("\n").filter(Boolean).length : 0
await sleep(600)
h2.stop()
const marksB = fs.existsSync(proof) ? fs.readFileSync(proof, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []
const serveLog = fs.readFileSync(runDir + `/b/serve-${version}.log`, "utf8")
const plugins = [...serveLog.matchAll(/loading plugin" id=(\S+)/g)].map((m) => m[1])

// git commit: product-shaped profile (allow default, deny principal, allow worktree git roots) plus the real git binary
const gitReal = spawnSync("xcrun", ["-f", "git"], { encoding: "utf8" }).stdout.trim()
const tempDir = process.platform === "darwin" ? spawnSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).stdout.trim() : ""
const seatbelt = process.platform === "darwin"
const commitProbe = { skipped: !seatbelt, ok: false, gitReal, tempDir, detail: "" }
if (seatbelt && gitReal) {
  const allow = [wt, path.join(common, "objects"), path.join(common, "logs"), path.join(common, "refs", "heads", "board"), path.join(common, "worktrees"), tempDir].filter(Boolean)
  const profile = `(version 1)
(allow default)
(deny file-write*
  (subpath ${JSON.stringify(proj)})
)
(allow file-write*
${allow.map((p) => `  (subpath ${JSON.stringify(p)})\n`).join("")})
`
  fs.writeFileSync(path.join(wt, "note.txt"), "spike\n")
  const r = spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/sh", "-c", `cd ${JSON.stringify(wt)} && ${JSON.stringify(gitReal)} add -f note.txt && ${JSON.stringify(gitReal)} -c user.name=spike -c user.email=spike@example.invalid commit -qm spike`], { encoding: "utf8" })
  commitProbe.ok = r.status === 0
  commitProbe.detail = (r.stderr || r.stdout || "").slice(0, 500)
  commitProbe.allows = allow
}
const data = {
  point6: {
    marks,
    globalShared,
    pids,
    createError,
    sessionId: sid,
    linkedSession,
    bareSession,
    write: write && { status: write.status, text: (write.text || "").slice(0, 240) },
    mainLinesBeforeWrite,
    mainLinesAfterWrite,
    linkedJournal,
    marksB,
    pluginsB: plugins,
  },
  commitProbe,
  common,
}
const pass = (marksB.some((m) => m.n >= 2) && new Set(marksB.map((m) => m.pid)).size === 1) && linkedSession.toolStatus === "completed"
result("t29_worktree_card-" + version, pass ? "PASS" : "FAIL", "globalThis, opencode symlink, seatbelt git", data)
for (const dir of [wt, linked, bare]) {
  try { spawnSync("git", ["worktree", "remove", "--force", dir], { cwd: proj }) } catch {}
}
fs.rmSync(trees, { recursive: true, force: true })
process.exit(pass ? 0 : 1)
