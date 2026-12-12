// Domains on a live opencode: init installed `code`, board_file carries and checks `domain`, the CLI installs another
// domain without touching the journal, and the plugin writes the audit lines at its next start.
import { REPO, runDirFor, startMock, freshProject, startHost, session, call, log, result, sleep } from "../lib/h.mjs"
import { execSync } from "node:child_process"
import fs from "node:fs"
const version = process.argv[2] || "2.5.0"
const runDir = runDirFor("t12-" + version)
const mock = await startMock(runDir)
const proj = freshProject(runDir)
const audit = () => log(proj).filter((e) => e.type.startsWith("domain_")).map((e) => `${e.type}:${e.data.name}`)
const journal = () => fs.readFileSync(proj + "/.board/log/events.ndjson")
const waitAudit = async (pred) => {
  const t0 = Date.now()
  let seen = audit()
  while (Date.now() - t0 < 20000) {
    seen = audit()
    if (pred(seen)) return seen
    await sleep(200)
  }
  return seen
}
let h = await startHost({ runDir, proj, version, mockUrl: mock.url })
const p = (await session(h, "planner")).id
const filed = (await call(h, p, "board_file", { kind: "spec_row", title: "in code", domain: "engineering" })).json()
const first = await waitAudit((a) => a.includes("domain_installed:engineering"))
const refused = await call(h, p, "board_file", { kind: "spec_row", title: "x", domain: "ops" })
const before = journal()
const install = execSync(`node ${REPO}/bin/openboard domain install ops`, { cwd: proj }).toString()
const untouched = before.equals(journal())
h.stop()
h = await startHost({ runDir, proj, version, mockUrl: mock.url, port: h.port, password: h.password })
await call(h, (await session(h, "planner")).id, "board_claim", {})
const second = await waitAudit((a) => a.includes("domain_installed:ops"))
const listed = execSync(`node ${REPO}/bin/openboard domain list`, { cwd: proj }).toString()
h.stop()
const pass = first.join() === "domain_installed:engineering" && filed?.domain === "engineering" && refused.text.includes("unknown_domain") && untouched && second.join() === "domain_installed:engineering,domain_installed:ops" && /ops\s+skeleton\s+installed/.test(listed)
result("t15_domains-" + version, pass ? "PASS" : "FAIL", "init installed code and the plugin logged it; board_file carried the domain and refused an uninstalled one; the CLI install left the journal byte for byte identical; the next start logged domain_installed for ops", { first, filed: filed?.domain, refused: refused.text.slice(0, 200), untouched, second, install: install.split("\n")[0], listed })
process.exit(0)
