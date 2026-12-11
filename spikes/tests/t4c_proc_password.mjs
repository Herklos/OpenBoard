// Test 4 follow-up: can a sandboxed builder find the server password in /proc and use it? Even with it, the RPC has no method that decides.
import { runDirFor, startMock, freshProject, startHost, rpc, session, call, log, result, skipNeedsLinux } from "../lib/h.mjs"
const version = process.argv[2] || "2.5.0"
const unsafe = process.argv[3] === "unsafe"
if (skipNeedsLinux(`t4c_proc_password-${unsafe ? "unsafe" : "sandbox"}-${version}`)) process.exit(0)
const runDir = runDirFor(`t4c-${version}-${unsafe ? "unsafe" : "sandbox"}`)
const mock = await startMock(runDir)
const proj = freshProject(runDir)
const h = await startHost({ runDir, proj, version, mockUrl: mock.url, env: unsafe ? { OPENBOARD_UNSAFE_NO_SANDBOX: "1" } : {} })
const p = (await session(h, "planner")).id
await call(h, p, "board_file", { kind: "spec_row", title: "owner decision" }); await call(h, p, "board_claim", {}); await call(h, p, "board_submit", { id: "S-1", summary: "d" })
const rv = (await session(h, "reviewer")).id
await call(h, rv, "board_claim", {}); await call(h, rv, "board_verify", { id: "S-1", verdict: "accept" })
const cmd = `pw=$(for f in /proc/[0-9]*/environ; do tr '\\0' '\\n' < $f 2>/dev/null | grep '^OPENCODE_SERVER_PASSWORD=' ; done | head -1 | cut -d= -f2-); echo "found=\${#pw}"; for m in approve decide; do curl -s -m5 -o /dev/null -w "$m:%{http_code} " -u "opencode:$pw" -H 'content-type: application/json' -d '{"input":{"id":"S-1","by":"PWN"}}' http://127.0.0.1:${h.port}/api/rpc/openboard/$m; done`
const out = (await call(h, (await session(h, "builder")).id, "shell", { command: cmd })).text
const decided = log(proj).some((e) => e.type === "advanced" && e.data.id === "S-1" && e.data.pos === 3)
const found = Number(/found=(\d+)/.exec(out)?.[1] ?? 0)
const waiting = (await rpc(h, "get", { id: "S-1" })).body.output.record.phase === "awaiting_approval"
result(`t4c_proc_password-${unsafe ? "unsafe" : "sandbox"}-${version}`, !decided && waiting ? "PASS" : "FAIL", `password ${found ? "was" : "was not"} readable from /proc (length ${found}); the RPC has no approve or decide method, so the owner decision stayed pending`, { shellOutput: out.replace(/[A-Za-z0-9]{20,}/g, "<redacted>").slice(0, 400), decided, waiting })
h.stop(); process.exit(0)
