import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import http from "node:http"
import { join } from "node:path"
import { test } from "node:test"
import { built, tmpProject } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")

function call(port: number, path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method: "GET", headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end()
  })
}

test("the build emits the app and /next redirects to it", async () => {
  const dist = built()
  for (const name of ["index.html", "app.js", "app.css"]) assert.ok(existsSync(join(dist, name)), name)
  const { pageAssets } = await import("../src/web/generated.ts")
  for (const path of ["/", "/app.js", "/app.css"]) assert.ok(pageAssets[path], path)
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  try {
    const page = await call(web.port, "/")
    assert.equal(page.status, 200)
    assert.match(page.headers["content-type"] ?? "", /text\/html/)
    assert.equal(page.headers["content-security-policy"], "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'")
    assert.match(page.body, /src="\/app\.js"/)
    assert.match(page.body, /href="\/app\.css"/)
    assert.match(page.body, /src="\/theme\.js"/)
    assert.doesNotMatch(page.body, /<script(?![^>]*\ssrc=)/)
    assert.doesNotMatch(page.body, /fonts\.google|@font-face/)
    const script = await call(web.port, "/app.js")
    const css = await call(web.port, "/app.css")
    assert.equal(script.status, 200)
    assert.match(script.headers["content-type"] ?? "", /javascript/)
    assert.equal(css.status, 200)
    assert.match(css.headers["content-type"] ?? "", /text\/css/)
    assert.equal(script.headers["content-security-policy"], page.headers["content-security-policy"])
    const api = await call(web.port, "/api/snapshot")
    assert.equal(api.status, 401)
    const next = await call(web.port, "/next")
    assert.equal(next.status, 302)
    assert.equal(next.headers.location, "/")
    const leaked = await call(web.port, "/?token=abc")
    assert.equal(leaked.status, 401)
  } finally {
    await web.close()
  }
})
