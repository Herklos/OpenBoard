// Test 7: a second machine attached to the host shows the same board and follows it; the owner decision there
// goes through the approval form, because the RPC has no method that decides (second argument: client version).
import { runDirFor, startMock, freshProject, startHost, awaitingSpec, records, log, result, sleep, SP, skipNeedsLinux } from "../lib/h.mjs"
import { execSync, spawnSync } from "node:child_process"
import fs from "node:fs"
const version = process.argv[2] || "2.5.0"
const cversion = process.argv[3] || version
const tag = version + (cversion !== version ? "-client" + cversion : "")
if (skipNeedsLinux("t7_second_machine-" + tag)) process.exit(0)
const runDir = runDirFor("t7-" + tag)
execSync(SP + "/lib/netns.sh up")
const mock = await startMock(runDir)
const proj = freshProject(runDir)
const h = await startHost({ runDir, proj, version, hostname: "10.77.0.1", mockUrl: mock.url })
const s1 = await awaitingSpec(h, "needs approval via remote form reply")
const s2 = await awaitingSpec(h, "needs approval via nobody")

// client side: own netns (no host loopback), own HOME, project dir hidden by a tmpfs in a private mount ns
const cdir = runDir + "/client"; fs.mkdirSync(cdir + "/home/.config/opencode", { recursive: true })
const inNs = (cmd) => spawnSync("sudo", ["ip", "netns", "exec", "obspike", "unshare", "-m", "sh", "-c",
  `mount -t tmpfs tmpfs ${proj} && exec sudo -u ${process.env.USER || "box"} env HOME=${cdir}/home XDG_CONFIG_HOME=${cdir}/home/.config XDG_DATA_HOME=${cdir}/home/.local/share XDG_STATE_HOME=${cdir}/home/.local/state OCPW=${h.password} OPENCODE_SERVER_PASSWORD=${h.password} PATH=${process.env.PATH} ${cmd}`], { encoding: "utf8", timeout: 90000 })
const iso = inNs(`sh -c 'ls ${proj} | wc -l; (curl -s -m2 -o /dev/null -w %{http_code} http://127.0.0.1:${h.port}/api/info || echo noloopback); echo; curl -s -m3 -o /dev/null -w %{http_code} http://10.77.0.1:${h.port}/api/info'`)
const a = inNs(`node ${SP}/tests/remote_client.mjs http://10.77.0.1:${h.port} ${proj} ${s1.id}`)
const ra = JSON.parse(a.stdout.trim().split("\n").pop() || "{}")

// TUI client with a client-only cli.json plugin
fs.writeFileSync(cdir + "/home/.config/opencode/cli.json", JSON.stringify({ plugins: [SP + "/client-plugin/boardview"] }))
const out = cdir + "/boardview.ndjson"; fs.rmSync(out, { force: true })
const bin = `${SP}/oc/${cversion}/node_modules/.bin/opencode`
const tui = inNs(`env BOARDVIEW_OUT=${out} BOARDVIEW_DIR=${proj} TERM=xterm-256color timeout 40 script -qfec "${bin} --server http://10.77.0.1:${h.port} ${proj}" ${cdir}/tui.typescript`)
const tuiLines = fs.existsSync(out) ? fs.readFileSync(out, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []
await sleep(500)
const final = await records(h)
const st = (id) => final.find((r) => r.id === id)?.status
const checks = {
  isolation: iso.stdout.trim().split("\n"),
  remoteSawBoard: (ra.before?.records ?? []).length === 2,
  approveOverRpc: ra.approveOverRpc,
  formReply: ra.reply,
  formDecidedVia: log(proj).find((e) => e.type === "decided" && e.data.id === s1.id)?.data.via,
  statuses: { [s1.id]: st(s1.id), [s2.id]: st(s2.id) },
  remoteGotChangedEvents: (ra.events ?? []).length,
  tuiLoaded: tuiLines.some((l) => l.loaded),
  tuiWaitingForYou: tuiLines.find((l) => l.list)?.list?.records?.length,
}
const pass = checks.remoteSawBoard && checks.approveOverRpc?.status >= 400 && checks.formReply === "ok" && checks.formDecidedVia === "form" && st(s1.id) === "approved" && st(s2.id) !== "approved" && checks.remoteGotChangedEvents >= 1 && checks.tuiLoaded && checks.tuiWaitingForYou >= 1
result("t7_second_machine-" + tag, pass ? "PASS" : "FAIL", pass ? "remote client (other netns, no shared loopback, project dir hidden) listed the board and got changed events over the read-only RPC, could not approve over RPC, approved through the approval form; a client-only TUI plugin showed what waits for the owner" : "see checks", { checks, remote: ra, tui: tuiLines, tuiErr: tui.stderr?.slice(-1500), aErr: a.stderr?.slice(-1500), log: log(proj).map((e) => `${e.seq} ${e.type}`) })
h.stop(); process.exit(0)
