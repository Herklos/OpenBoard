// The shell rewrite runs before permission evaluation, so opencode would match "git status *" against the bwrap
// wrapper. The plugin evaluates the agent's shell rules on the command as written: allow, ask and deny must hold.
import { runDirFor, startMock, freshProject, startHost, session, call, result } from "../lib/h.mjs"
const version = process.argv[2] || "2.5.0"
const runDir = runDirFor("t10-" + version)
const mock = await startMock(runDir)
const proj = freshProject(runDir, { shellAll: false, builderRules: [{ action: "shell", resource: "git push *", effect: "deny" }] })
const h = await startHost({ runDir, proj, version, mockUrl: mock.url })
const run = async (command) => {
  const sid = (await session(h, "builder")).id
  const r = await call(h, sid, "shell", { command }, 6000)
  const pending = ((await h.client.permission.list({ sessionID: sid })) ?? []).length
  return { status: r.status, pending, text: r.text.slice(0, 160) }
}
const rows = {
  allowed: await run("git status"),
  allowedCompound: await run("git status && git diff --stat"),
  ask: await run("ls"),
  askCompound: await run("git status && ls"),
  deny: await run("git push origin main"),
  denyInsideCompound: await run("git status && git push origin main"),
  substitutionNeverAllowed: await run("git status $(echo hi)"),
}
const ran = (r) => r.status === "completed" && r.pending === 0
const asked = (r) => r.pending === 1
const denied = (r) => r.status === "error" && r.pending === 0
const pass = ran(rows.allowed) && ran(rows.allowedCompound) && asked(rows.ask) && asked(rows.askCompound) && denied(rows.deny) && denied(rows.denyInsideCompound) && asked(rows.substitutionNeverAllowed)
result("t10_shell_rules-" + version, pass ? "PASS" : "FAIL", "under the sandbox rewrite, the agent's own shell rules hold: git status runs unasked, ls and compound or substituted commands ask, git push is denied alone and inside a compound command", rows)
h.stop(); process.exit(0)
