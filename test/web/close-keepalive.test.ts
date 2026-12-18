import assert from "node:assert/strict"
import http from "node:http"
import net from "node:net"
import { test } from "node:test"
import { tmpProject } from "../helpers.ts"

const { startWeb } = await import("../../src/web/server.ts")

test("close() resolves promptly while keep-alive and unfinished connections are open", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
  await new Promise<void>((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: web.port, path: "/", agent }, (res) => {
      res.resume()
      res.on("end", resolve)
    }).on("error", reject)
  })
  const idle = net.connect(web.port, "127.0.0.1")
  await new Promise<void>((resolve, reject) => { idle.on("connect", resolve); idle.on("error", reject) })
  const partial = net.connect(web.port, "127.0.0.1")
  await new Promise<void>((resolve, reject) => { partial.on("connect", resolve); partial.on("error", reject) })
  partial.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${web.port}\r\n`)
  await new Promise((resolve) => setTimeout(resolve, 100))
  const started = Date.now()
  let timer: NodeJS.Timeout | undefined
  const closed = await Promise.race([
    web.close().then(() => true),
    new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 2000) }),
  ])
  clearTimeout(timer)
  const elapsed = Date.now() - started
  agent.destroy()
  idle.destroy()
  partial.destroy()
  await web.close()
  assert.ok(closed, `close() still pending after ${elapsed} ms`)
})
