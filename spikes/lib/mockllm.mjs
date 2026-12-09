// Scripted OpenAI-compatible chat endpoint. The last user message holds the script:
//   CALL <tool> <json-args>     emit one tool call, then echo the tool result as text
//   STALL <ms>                  wait before answering (crash tests)
import http from "node:http"
import fs from "node:fs"
const port = Number(process.argv[2] || 0)
const logFile = process.argv[3] || "/dev/null"
let n = 0
const text = (m) => typeof m.content === "string" ? m.content : (m.content || []).map((p) => p.text || "").join("")
http.createServer((req, res) => {
  let body = ""
  req.on("data", (c) => (body += c))
  req.on("end", async () => {
    if (req.url.endsWith("/models")) return res.end(JSON.stringify({ data: [{ id: "m1", object: "model" }] }))
    let j = {}
    try { j = JSON.parse(body) } catch {}
    const msgs = j.messages || []
    const tools = (j.tools || []).map((t) => t.function?.name)
    const last = msgs[msgs.length - 1] || {}
    const lastUser = [...msgs].reverse().find((m) => m.role === "user") || {}
    const script = text(lastUser)
    const id = `r${++n}`
    if (n === 1) fs.writeFileSync(logFile + ".tools.json", JSON.stringify(j.tools, null, 1))
    let out
    const stall = script.match(/STALL (\d+)/)
    if (last.role === "tool") out = { text: "RESULT: " + text(last) }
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
