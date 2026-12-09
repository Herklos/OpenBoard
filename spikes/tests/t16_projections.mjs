// OB5 on a live opencode: the plugin writes BOARD.md, records/*.md and the snapshot after each commit; deleting them and
// running `openboard rebuild` restores the same bytes; `openboard verify` reports an edited projection and fixes nothing;
// a restart from the snapshot keeps working.
import { REPO, runDirFor, startMock, freshProject, startHost, session, call, records, log, result } from "../lib/h.mjs"
import { execSync, spawnSync } from "node:child_process"
import fs from "node:fs"
const version = process.argv[2] || "2.5.0"
const runDir = runDirFor("t16-" + version)
const mock = await startMock(runDir)
const proj = freshProject(runDir)
const cli = (...args) => { const r = spawnSync(process.execPath, [`${REPO}/bin/openboard`, ...args], { cwd: proj, encoding: "utf8" }); return { code: r.status, out: r.stdout + r.stderr } }
const tree = () => Object.fromEntries(["BOARD.md", ...["records", "state"].flatMap((d) => fs.existsSync(`${proj}/.board/${d}`) ? fs.readdirSync(`${proj}/.board/${d}`).filter((f) => f !== "status.json").map((f) => `${d}/${f}`) : [])].filter((f) => fs.existsSync(`${proj}/.board/${f}`)).map((f) => [f, fs.readFileSync(`${proj}/.board/${f}`, "utf8")]))
let h = await startHost({ runDir, proj, version, mockUrl: mock.url })
const p = (await session(h, "planner")).id
const spec = (await call(h, p, "board_file", { kind: "spec_row", title: 'Retries: "bounded"\n---\nid: HACKED', body: "# not a heading of ours" })).json()
await call(h, p, "board_claim", {})
await call(h, p, "board_submit", { id: spec.id, summary: "draft" })
const r = (await session(h, "reviewer")).id
await call(h, r, "board_claim", {})
await call(h, r, "board_verify", { id: spec.id, verdict: "accept" })
const live = tree()
const events = log(proj)
const snapshot = JSON.parse(live["state/snapshot.json"] ?? "{}")
h.stop()
const board = live["BOARD.md"] ?? "", rec = live[`records/${spec.id}.md`] ?? ""
const shown = board.indexOf("Needs you") >= 0 && board.indexOf("Needs you") < board.indexOf("## Records") && board.includes(spec.id) && /\*\*accepted\*\*/.test(rec) && /\*\*submitted\*\*/.test(rec) && (rec.match(/^---$/gm) ?? []).length === 2
const snapped = snapshot.seq === events.length && snapshot.hash === events.at(-1).hash
const before = fs.readFileSync(proj + "/.board/log/events.ndjson")
for (const d of ["records", "state"]) fs.rmSync(`${proj}/.board/${d}`, { recursive: true, force: true })
fs.rmSync(`${proj}/.board/BOARD.md`)
const rebuilt = cli("rebuild")
const same = JSON.stringify(tree()) === JSON.stringify(live)
const okVerify = cli("verify")
fs.appendFileSync(`${proj}/.board/records/${spec.id}.md`, "edited\n")
const edited = fs.readFileSync(`${proj}/.board/records/${spec.id}.md`, "utf8")
const badVerify = cli("verify")
const untouched = fs.readFileSync(`${proj}/.board/records/${spec.id}.md`, "utf8") === edited && before.equals(fs.readFileSync(proj + "/.board/log/events.ndjson"))
cli("rebuild")
h = await startHost({ runDir, proj, version, mockUrl: mock.url, port: h.port, password: h.password })
const again = (await records(h)).length
const p2 = (await session(h, "planner")).id
const second = (await call(h, p2, "board_file", { kind: "spec_row", title: "after the restart" })).json()
const afterRestart = fs.existsSync(`${proj}/.board/records/${second?.id}.md`) && JSON.parse(fs.readFileSync(`${proj}/.board/state/snapshot.json`, "utf8")).seq === log(proj).length
h.stop()
const pass = shown && snapped && rebuilt.code === 0 && same && okVerify.code === 0 && /projections ok/.test(okVerify.out) && badVerify.code === 1 && badVerify.out.includes(`records/${spec.id}.md`) && untouched && again === 1 && afterRestart
result("t16_projections-" + version, pass ? "PASS" : "FAIL", "the plugin wrote BOARD.md (Needs you first), the record file with its history and the snapshot after each commit, hostile title and body stayed data; rebuild after deleting them gave the same bytes; verify reported an edited projection without fixing it or touching the journal; the restart from the snapshot kept working and the next commit wrote the new record", { shown, snapped, rebuilt: rebuilt.out.trim(), same, okVerify: okVerify.out.trim(), badVerify: badVerify.out.trim(), untouched, again, afterRestart })
process.exit(0)
