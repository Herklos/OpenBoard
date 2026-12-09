// Scripted OpenAI-compatible chat endpoint. The last user message holds the script:
//   CALL <tool> <json-args>     emit one tool call, then echo the tool result as text
//   STALL <ms>                  wait before answering (crash tests)
//   "OpenBoard runner. You are the <role> role."  a worker loop for the OB6 runner: board_claim, then board_submit (with
//                               passing evidence) or board_verify accept, then board_claim again; stops after two "none"
import http from "node:http"
import fs from "node:fs"
const port = Number(process.argv[2] || 0)
const logFile = process.argv[3] || "/dev/null"
const errPath = logFile.replace(/mockllm\.ndjson$/, "mock-errors.json")
let errCursor = 0
let errSticky = null
let errStickyAt = 0
function runnerError(script, msgs) {
  if (!/OpenBoard runner\. You are the/.test(script)) return
  const start = msgs.findLastIndex((m) => m.role === "user" && /OpenBoard runner\. You are the/.test(text(m)))
  if (start >= 0 && msgs.slice(start + 1).some((m) => m.role === "assistant" || m.role === "tool")) return
  let list = []
  try { list = JSON.parse(fs.readFileSync(errPath, "utf8")) } catch { return }
  if (!Array.isArray(list) || !list.length) return
  const now = Date.now()
  // Retries of the same session are dense. A new runner session arrives only after the backoff gap.
  if (errSticky && now - errStickyAt < 20000) { errStickyAt = now; return errSticky }
  if (errCursor >= list.length) return
  errSticky = list[errCursor++]
  errStickyAt = now
  return errSticky
}
let n = 0
const text = (m) => typeof m.content === "string" ? m.content : (m.content || []).map((p) => p.text || "").join("")
const toolText = (m) => typeof m.content === "string" ? m.content : JSON.stringify(m.content)
/** Stateless: everything is read back from the message history after the prompt. */
function runnerStep(msgs) {
  const start = msgs.findLastIndex((m) => m.role === "user")
  const calls = msgs.slice(start + 1).filter((m) => m.role === "assistant" && m.tool_calls)
  const results = msgs.slice(start + 1).filter((m) => m.role === "tool")
  const name = (m) => calls.flatMap((c) => c.tool_calls).find((t) => t.id === m.tool_call_id)?.function?.name
  const last = results[results.length - 1]
  const tool = (n, a) => ({ tool: { name: n, args: JSON.stringify(a) } })
  if (!last || calls.length > 16) return last ? { text: "stopping" } : tool("board_claim", {})
  const claims = results.filter((m) => name(m) === "board_claim")
  if (name(last) !== "board_claim") return tool("board_claim", {})
  const body = toolText(last)
  if (/"none"\s*:\s*true/.test(body)) {
    const tail = claims.slice(-2)
    return tail.length === 2 && tail.every((m) => /"none"\s*:\s*true/.test(toolText(m))) ? { text: "nothing left" } : tool("board_claim", {})
  }
  const id = /"id"\s*:\s*"([^"]+)"/.exec(body)?.[1]
  if (!id) return tool("board_claim", {})
  if (/"you_are_verifying"\s*:\s*true/.test(body)) return tool("board_verify", { id, verdict: "accept" })
  return tool("board_submit", { id, summary: "done by the runner", evidence: { check: "npm test", exit_code: 0 } })
}
http.createServer((req, res) => {
  let body = ""
  req.on("data", (c) => (body += c))
  req.on("end", async () => {
    if (req.url.endsWith("/models")) return res.end(JSON.stringify({ data: [{ id: "m1", object: "model" }] }))
    const probe = /[?&]probe=(\d+)/.exec(req.url || "")
    if (probe) {
      const status = Number(probe[1])
      const code = status === 402 ? "insufficient_quota" : status === 429 ? "rate_limit_exceeded" : "server_error"
      res.writeHead(status, { "content-type": "application/json" })
      return res.end(JSON.stringify({ error: { code, message: "probe " + status } }))
    }
    let j = {}
    try { j = JSON.parse(body) } catch {}
    const msgs = j.messages || []
    const tools = (j.tools || []).map((t) => t.function?.name)
    const last = msgs[msgs.length - 1] || {}
    const lastUser = [...msgs].reverse().find((m) => m.role === "user") || {}
    const script = text(lastUser)
    const id = `r${++n}`
    const runner = /OpenBoard runner\. You are the (\w+) role/.exec(script)
    const httpError = runnerError(script, msgs)
    if (httpError) {
      res.writeHead(httpError.status || 500, { "content-type": "application/json" })
      return res.end(JSON.stringify({ error: { code: httpError.code || "server_error", message: httpError.message || "error" } }))
    }
    if (n === 1 && (j.tools || []).length) fs.writeFileSync(logFile + ".tools.json", JSON.stringify(j.tools, null, 1))
    let out
    const stall = script.match(/STALL (\d+)/)
    if (runner) out = runnerStep(msgs)
    else if (last.role === "tool") out = { text: "RESULT: " + text(last) }
    else {
      const m = script.match(/CALL (\S+) (\{.*\})/)
      if (m && tools.length) {
        const name = tools.find((t) => t === m[1] || t.endsWith("_" + m[1]) || t.endsWith("." + m[1])) || m[1]
        out = { tool: { name, args: m[2] } }
      } else out = { text: "ok" }
    }
    fs.appendFileSync(logFile, JSON.stringify({ id, t: Date.now(), model: j.model, tools, lastRole: last.role, script: script.slice(0, 300), out }) + "\n")
    if (stall && last.role !== "tool") await new Promise((r) => setTimeout(r, Number(stall[1])))
    const chunk = (delta, finish) => ({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })
    const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
    if (!j.stream) {
      const message = out.tool ? { role: "assistant", content: null, tool_calls: [{ id: "call_" + id, type: "function", function: { name: out.tool.name, arguments: out.tool.args } }] } : { role: "assistant", content: out.text }
      res.setHeader("content-type", "application/json")
      return res.end(JSON.stringify({ id, object: "chat.completion", created: 0, model: j.model, choices: [{ index: 0, message, finish_reason: out.tool ? "tool_calls" : "stop" }], usage }))
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
    const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`)
    if (out.tool) {
      send(chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call_" + id, type: "function", function: { name: out.tool.name, arguments: "" } }] }, null))
      send(chunk({ tool_calls: [{ index: 0, function: { arguments: out.tool.args } }] }, null))
      send(chunk({}, "tool_calls"))
    } else {
      send(chunk({ role: "assistant", content: out.text }, null))
      send(chunk({}, "stop"))
    }
    send({ id, object: "chat.completion.chunk", created: 0, model: j.model, choices: [], usage })
    res.end("data: [DONE]\n\n")
  })
}).listen(port, "0.0.0.0", function () { console.log("mockllm " + this.address().port) })
