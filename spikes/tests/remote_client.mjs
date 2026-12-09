// Runs on the "second machine" (another netns, own HOME, project dir hidden). Plain @opencode/client:
// read the board over RPC, listen for changed events, try to approve over RPC (must fail), reply to an approval form.
import { OpenCode } from "@opencode/client"
import { BoardRpc } from "../../src/rpc.ts"
const [url, dir, formTitle] = process.argv.slice(2)
const headers = { authorization: "Basic " + Buffer.from("opencode:" + process.env.OCPW).toString("base64") }
const c = OpenCode.make({ baseUrl: url, headers })
const loc = { location: { directory: dir } }
const out = {}
await c.location.get(loc).catch(() => {})
const board = c.rpc(BoardRpc)
const events = []
const stop = board.events.on("changed", (e) => events.push({ type: e.type, data: e.data }))
await new Promise((r) => setTimeout(r, 500))
out.before = await board.list({}, loc).catch((e) => String(e))
out.approveOverRpc = await fetch(`${url}/api/rpc/openboard/approve`, { method: "POST", headers: { ...headers, "content-type": "application/json", "x-opencode-directory": dir }, body: JSON.stringify({ input: { id: "S-1", by: "remote" }, location: loc.location }) }).then(async (r) => ({ status: r.status, body: (await r.text()).slice(0, 120) }))
const forms = (await c.form.list(loc)).data ?? []
const f = forms.find((x) => String(x.title ?? "").includes(formTitle))
out.reply = f ? await c.session.form.reply({ sessionID: f.sessionID, formID: f.id, answer: { approve: true } }).then(() => "ok", (e) => String(e)) : "no form"
await new Promise((r) => setTimeout(r, 1500))
out.after = await board.list({}, loc)
out.events = events
stop()
console.log(JSON.stringify(out))
process.exit(0)
