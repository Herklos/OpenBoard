import assert from "node:assert/strict"
import http from "node:http"
import { gunzipSync } from "node:zlib"
import { test } from "node:test"
import type { AddressInfo } from "node:net"
import { serveExpo } from "../../src/web/expo/serve.ts"
import type { ExpoBundle } from "../../src/web/expo/assets.ts"
import { attachChromePage, built, findChrome, openChromeSession, tmpProject } from "./../helpers.ts"

const { startWeb } = await import("../../src/web/server.ts")

function call(port: number, path: string, method = "GET", headers: Record<string, string> = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }))
    })
    req.on("error", reject)
    req.end()
  })
}

function hashedCsp(header: string | string[] | undefined) {
  const directives = String(header ?? "").split(";").map((part) => part.trim())
  const directive = (name: string) => directives.find((part) => part === name || part.startsWith(`${name} `)) ?? ""
  const scriptSrc = directive("script-src")
  const styleSrc = directive("style-src")
  assert.match(scriptSrc, /'sha256-/)
  assert.doesNotMatch(scriptSrc, /'unsafe-inline'/)
  assert.doesNotMatch(scriptSrc, /'unsafe-eval'/)
  assert.match(styleSrc, /'sha256-/)
  assert.doesNotMatch(styleSrc, /'unsafe-inline'/)
  assert.equal(directive("style-src-attr"), "style-src-attr 'unsafe-inline'")
}

function entryScript(html: string) {
  const src = /<script[^>]*\ssrc="([^"]+)"/.exec(html)?.[1]
  assert.ok(src, "html has a script src")
  const path = src.startsWith("/x/") ? src : src.startsWith("/") ? `/x${src}` : `/x/${src.replace(/^\.\//, "")}`
  assert.match(path, /^\/x\/_expo\/static\/js\/web\//)
  return path
}

let port = 0
let close = async () => {}

test.before(async () => {
  built()
  const project = tmpProject()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  port = web.port
  close = () => web.close()
})

test.after(async () => { await close() })

test("GET /x redirects to /x/", async () => {
  const res = await call(port, "/x")
  assert.equal(res.status, 302)
  assert.equal(res.headers.location, "/x/")
})

test("GET /x/ returns hashed HTML", async () => {
  const res = await call(port, "/x/")
  assert.equal(res.status, 200)
  assert.match(String(res.headers["content-type"] ?? ""), /html/)
  assert.match(res.body.toString("utf8"), /OpenBoard/)
  assert.equal(res.headers["cache-control"], "no-store")
  hashedCsp(res.headers["content-security-policy"])
})

test("direct GET to /x/product/{signals,decisions,context} returns HTTP 200", async () => {
  for (const path of ["/x/product/signals", "/x/product/decisions", "/x/product/context"]) {
    const res = await call(port, path)
    assert.equal(res.status, 200, `${path} should return 200`)
    assert.match(String(res.headers["content-type"] ?? ""), /html/)
    hashedCsp(res.headers["content-security-policy"])
  }
  const missing = await call(port, "/x/product/does-not-exist")
  assert.equal(missing.status, 404)
})

test("HEAD /x/ returns an empty body and a positive length", async () => {
  const res = await call(port, "/x/", "HEAD")
  assert.equal(res.status, 200)
  assert.equal(res.body.length, 0)
  assert.ok(Number(res.headers["content-length"]) > 0)
})

test("the entry script is immutable and gzipped", async () => {
  const page = await call(port, "/x/")
  const path = entryScript(page.body.toString("utf8"))
  const plain = await call(port, path)
  assert.equal(plain.status, 200)
  assert.match(String(plain.headers["content-type"] ?? ""), /javascript/)
  assert.match(String(plain.headers["cache-control"] ?? ""), /immutable/)
  assert.equal(plain.headers["vary"], "Accept-Encoding")
  const gzipped = await call(port, path, "GET", { "accept-encoding": "gzip" })
  assert.equal(gzipped.status, 200)
  assert.equal(gzipped.headers["content-encoding"], "gzip")
  const source = gunzipSync(gzipped.body).toString("utf8")
  assert.match(source, /\S/)
  assert.match(String(gzipped.headers["cache-control"] ?? ""), /immutable/)
})

test("GET /x/no-such-route is a hashed 404", async () => {
  const res = await call(port, "/x/no-such-route")
  assert.equal(res.status, 404)
  assert.match(String(res.headers["content-type"] ?? ""), /html/)
  hashedCsp(res.headers["content-security-policy"])
})

function listen(load: () => ExpoBundle | null) {
  return new Promise<{ port: number; close: () => Promise<void> }>((resolve) => {
    const server = http.createServer((req, res) => { serveExpo(req, res, req.url ?? "/", load) })
    server.listen(0, "127.0.0.1", () => {
      resolve({ port: (server.address() as AddressInfo).port, close: () => new Promise((done) => server.close(() => done())) })
    })
  })
}

test("a missing bundle is 503 and gzip;q=0 stays uncompressed", async () => {
  const missing = await listen(() => null)
  try {
    const res = await call(missing.port, "/x/")
    assert.equal(res.status, 503)
    assert.equal(res.body.toString("utf8"), "Expo bundle not built")
  } finally {
    await missing.close()
  }
  const body = "x".repeat(1200)
  const bundle: ExpoBundle = { inputHash: "t", csp: { scriptHashes: [], styleHashes: [] }, assets: { "/app.js": { type: "text/javascript; charset=utf-8", encoding: "utf8", body } } }
  const served = await listen(() => bundle)
  try {
    for (const encoding of ["gzip;q=0", "gzip;q=0.0"]) {
      const res = await call(served.port, "/x/app.js", "GET", { "accept-encoding": encoding })
      assert.equal(res.status, 200)
      assert.equal(res.headers["content-encoding"], undefined)
      assert.equal(res.body.toString("utf8"), body)
      assert.equal(res.headers["vary"], "Accept-Encoding")
    }
    const gzipped = await call(served.port, "/x/app.js", "GET", { "accept-encoding": "gzip;q=0, identity" })
    assert.equal(gzipped.headers["content-encoding"], undefined)
  } finally {
    await served.close()
  }
})

test("headless Chrome renders /x/ with no console or CSP errors", { skip: findChrome() ? false : "no Chrome" }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const page = await attachChromePage(browser, "expo-serve")
  const { ws, send, read } = await openChromeSession(page.webSocketDebuggerUrl, page.close)
  const problems: string[] = []
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { method?: string; params?: { type?: string; args?: { value?: unknown; description?: string }[]; exceptionDetails?: { text?: string; exception?: { description?: string } }; entry?: { level?: string; text?: string } } }
    if (message.method === "Runtime.consoleAPICalled" && message.params?.type === "error") problems.push(message.params.args?.map((arg) => String(arg.value ?? arg.description ?? "")).join(" ") || "console error")
    if (message.method === "Runtime.exceptionThrown") problems.push(message.params?.exceptionDetails?.exception?.description || message.params?.exceptionDetails?.text || "exception")
    if (message.method === "Log.entryAdded" && message.params?.entry?.level === "error") problems.push(message.params.entry.text ?? "log error")
  })
  try {
    await send("Log.enable")
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `addEventListener("securitypolicyviolation", (e) => { (window.__csp = window.__csp || []).push(e.violatedDirective + " " + e.blockedURI) })` })
    await send("Page.navigate", { url: `http://127.0.0.1:${port}/x/` })
    const deadline = Date.now() + 20_000
    let text = ""
    while (Date.now() < deadline) {
      text = String(await read("document.body ? document.body.innerText : ''") ?? "")
      if (text.includes("OpenBoard")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.match(text, /OpenBoard/)
    const violations = await read("window.__csp || []")
    assert.deepEqual(violations, [])
    assert.deepEqual(problems, [])
  } finally {
    ws.close()
    await page.close()
  }
})
