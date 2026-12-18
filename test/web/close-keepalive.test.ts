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
  const sockets: net.Socket[] = []
  let timer: NodeJS.Timeout | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      http.get({ host: "127.0.0.1", port: web.port, path: "/", agent }, (res) => {
        res.resume()
        res.on("end", resolve)
      }).on("error", reject)
    })
    for (const partial of [false, true]) {
      const socket = net.connect(web.port, "127.0.0.1")
      sockets.push(socket)
      await new Promise<void>((resolve, reject) => { socket.on("connect", resolve); socket.on("error", reject) })
      if (partial) socket.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${web.port}\r\n`)
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
    const kept = Object.values(agent.freeSockets).flat()
    assert.equal(kept.length, 1, "keep-alive socket retained by the agent")
    assert.equal(kept[0]!.destroyed, false)
    const started = Date.now()
    const closed = await Promise.race([
      web.close().then(() => true),
      new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 2000) }),
    ])
    assert.ok(closed, `close() still pending after ${Date.now() - started} ms`)
  } finally {
    clearTimeout(timer)
    agent.destroy()
    for (const socket of sockets) socket.destroy()
    await web.close()
  }
})
