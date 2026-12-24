import assert from "node:assert/strict"
import http from "node:http"
import { join } from "node:path"
import { brotliDecompressSync, gunzipSync } from "node:zlib"
import { test } from "node:test"
import type { AddressInfo } from "node:net"
import { loadConfig } from "../../src/config.ts"
import { Board } from "../../src/store.ts"
import { serveExpo, xRedirectPath } from "../../src/web/expo/serve.ts"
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
  assert.match(src, /^\/_expo\/static\/js\/web\//)
  return src
}

let port = 0
let token = ""
let cardId = ""
let close = async () => {}

test.before(async () => {
  built()
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  cardId = board.file({ kind: "spec_row", title: "Signal redirect check" }, "planner").id
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  port = web.port
  token = web.token
  close = () => web.close()
})

test.after(async () => { await close() })

test("GET / serves Expo web export with hashed CSP", async () => {
  const res = await call(port, "/")
  assert.equal(res.status, 200)
  assert.match(String(res.headers["content-type"] ?? ""), /html/)
  const html = res.body.toString("utf8")
  assert.match(html, /OpenBoard/)
  entryScript(html)
  assert.equal(res.headers["cache-control"], "no-store")
  hashedCsp(res.headers["content-security-policy"])
})

test("GET /legacy and /legacy/ serve Preact UI with Preact CSP", async () => {
  for (const path of ["/legacy", "/legacy/"]) {
    const res = await call(port, path)
    assert.equal(res.status, 200, path)
    assert.match(String(res.headers["content-type"] ?? ""), /html/)
    assert.equal(res.headers["cache-control"], "no-store")
    assert.equal(res.headers["content-security-policy"], "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'")
    const html = res.body.toString("utf8")
    assert.match(html, /src="\/app\.js"/)
    assert.match(html, /href="\/app\.css"/)
    assert.match(html, /src="\/theme\.js"/)
  }
  const legacyJs = await call(port, "/legacy/app.js")
  assert.equal(legacyJs.status, 200)
  assert.match(String(legacyJs.headers["content-type"] ?? ""), /javascript/)
})

test("xRedirectPath keeps exported Expo routes and blocks protocol-relative targets", () => {
  assert.equal(xRedirectPath("/x"), "/")
  assert.equal(xRedirectPath("/x/"), "/")
  assert.equal(xRedirectPath("/x/activity"), "/activity")
  assert.equal(xRedirectPath("/x/product"), "/product")
  assert.equal(xRedirectPath("/x/home"), "/home")
  assert.equal(xRedirectPath("/x/no-such-route"), "/")
  assert.equal(xRedirectPath("/x//evil.com"), "/")
  assert.equal(xRedirectPath("/x/..%2f.."), "/")
})

test("GET /x, /x/, and /x/* preserve exported routes and reject open redirects", async () => {
  for (const [from, to] of [
    ["/x", "/"],
    ["/x/", "/"],
    ["/x/board", "/board"],
    ["/x/home", "/home"],
    ["/x/activity?range=7d", "/activity?range=7d"],
    ["/x/agents", "/agents"],
    ["/x/product", "/product"],
    ["/x/settings", "/settings"],
    ["/x/stats", "/stats"],
    ["/x/needs", "/needs"],
    ["/x/product/signals", "/product/signals"],
    ["/x/no-such-route", "/"],
    ["/x//evil.com", "/"],
    ["/x/board?view=roadmap", "/board?view=roadmap"],
    ["/x//evil.com?a=1", "/?a=1"],
  ] as const) {
    const res = await call(port, from)
    assert.equal(res.status, 302, from)
    assert.equal(res.headers.location, to, from)
    assert.equal(res.headers["cache-control"], "no-store")
  }
})

test("GET /next?view=roadmap redirects to /?view=roadmap", async () => {
  const res = await call(port, "/next?view=roadmap")
  assert.equal(res.status, 302)
  assert.equal(res.headers.location, "/?view=roadmap")
})

test("direct GET to exported Expo routes returns HTTP 200 and /api stays 401", async () => {
  for (const path of ["/board", "/needs", "/activity", "/agents", "/settings", "/stats", "/product/signals", "/product/decisions", "/product/context"]) {
    const res = await call(port, path)
    assert.equal(res.status, 200, `${path} should return 200`)
    assert.match(String(res.headers["content-type"] ?? ""), /html/)
    hashedCsp(res.headers["content-security-policy"])
  }
  const missing = await call(port, "/product/does-not-exist")
  assert.equal(missing.status, 404)
  const api = await call(port, "/api/snapshot")
  assert.equal(api.status, 401)
})

test("HEAD / returns an empty body and a positive length", async () => {
  const res = await call(port, "/", "HEAD")
  assert.equal(res.status, 200)
  assert.equal(res.body.length, 0)
  assert.ok(Number(res.headers["content-length"]) > 0)
})

test("the entry script is immutable and supports br and gzip", async () => {
  const page = await call(port, "/")
  const path = entryScript(page.body.toString("utf8"))
  const plain = await call(port, path)
  assert.equal(plain.status, 200)
  assert.match(String(plain.headers["content-type"] ?? ""), /javascript/)
  assert.match(String(plain.headers["cache-control"] ?? ""), /immutable/)
  assert.equal(plain.headers["vary"], "Accept-Encoding")
  const gzipped = await call(port, path, "GET", { "accept-encoding": "gzip" })
  assert.equal(gzipped.status, 200)
  assert.equal(gzipped.headers["content-encoding"], "gzip")
  assert.equal(gunzipSync(gzipped.body).toString("utf8"), plain.body.toString("utf8"))
  const brotli = await call(port, path, "GET", { "accept-encoding": "br, gzip" })
  assert.equal(brotli.status, 200)
  assert.equal(brotli.headers["content-encoding"], "br")
  assert.equal(brotliDecompressSync(brotli.body).toString("utf8"), plain.body.toString("utf8"))
  assert.match(String(brotli.headers["cache-control"] ?? ""), /immutable/)
})

test("GET /no-such-route is a hashed 404", async () => {
  const res = await call(port, "/no-such-route")
  assert.equal(res.status, 404)
  assert.match(String(res.headers["content-type"] ?? ""), /html/)
  hashedCsp(res.headers["content-security-policy"])
})

function listen(load: () => ExpoBundle | null) {
  return new Promise<{ port: number; close: () => Promise<void> }>((resolve) => {
    const server = http.createServer((req, res) => { serveExpo(req, res, (req.url ?? "/").split("?")[0]!, load) })
    server.listen(0, "127.0.0.1", () => {
      resolve({ port: (server.address() as AddressInfo).port, close: () => new Promise((done) => server.close(() => done())) })
    })
  })
}

test("a missing bundle is 503 and q=0 encodings stay uncompressed", async () => {
  const missing = await listen(() => null)
  try {
    const res = await call(missing.port, "/")
    assert.equal(res.status, 503)
    assert.equal(res.body.toString("utf8"), "Expo bundle not built")
  } finally {
    await missing.close()
  }
  const body = "x".repeat(1200)
  const bundle: ExpoBundle = { inputHash: "t", csp: { scriptHashes: [], styleHashes: [] }, assets: { "/app.js": { type: "text/javascript; charset=utf-8", encoding: "utf8", body } } }
  const served = await listen(() => bundle)
  try {
    for (const encoding of ["gzip;q=0", "gzip;q=0.0", "br;q=0, gzip;q=0"]) {
      const res = await call(served.port, "/app.js", "GET", { "accept-encoding": encoding })
      assert.equal(res.status, 200)
      assert.equal(res.headers["content-encoding"], undefined)
      assert.equal(res.body.toString("utf8"), body)
      assert.equal(res.headers["vary"], "Accept-Encoding")
    }
    const gzipped = await call(served.port, "/app.js", "GET", { "accept-encoding": "br;q=0, gzip" })
    assert.equal(gzipped.headers["content-encoding"], "gzip")
    const star = await call(served.port, "/app.js", "GET", { "accept-encoding": "*;q=1, identity;q=0" })
    assert.equal(star.status, 200)
    assert.equal(star.headers["content-encoding"], "br")
    assert.equal(brotliDecompressSync(star.body).toString("utf8"), body)
    const preferGzip = await call(served.port, "/app.js", "GET", { "accept-encoding": "gzip;q=0.9, br;q=0.1, identity;q=0" })
    assert.equal(preferGzip.headers["content-encoding"], "gzip")
    const rejected = await call(served.port, "/app.js", "GET", { "accept-encoding": "br;q=0, gzip;q=0, identity;q=0" })
    assert.equal(rejected.status, 406)
  } finally {
    await served.close()
  }
})

test("binary image assets negotiate identity when the client accepts br or gzip", async () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64").toString("base64")
  const bundle: ExpoBundle = {
    inputHash: "img",
    csp: { scriptHashes: [], styleHashes: [] },
    assets: { "/icon.png": { type: "image/png", encoding: "base64", body: png } },
  }
  const served = await listen(() => bundle)
  try {
    const withBr = await call(served.port, "/icon.png", "GET", { "accept-encoding": "br, gzip" })
    assert.equal(withBr.status, 200)
    assert.equal(withBr.headers["content-encoding"], undefined)
    assert.equal(withBr.headers["vary"], undefined)
    assert.equal(withBr.body.equals(Buffer.from(png, "base64")), true)
    const identityOnly = await call(served.port, "/icon.png", "GET", { "accept-encoding": "identity" })
    assert.equal(identityOnly.status, 200)
    const rejected = await call(served.port, "/icon.png", "GET", { "accept-encoding": "identity;q=0" })
    assert.equal(rejected.status, 406)
    const brOnlyRejected = await call(served.port, "/icon.png", "GET", { "accept-encoding": "br, gzip, identity;q=0" })
    assert.equal(brOnlyRejected.status, 406)
  } finally {
    await served.close()
  }
})

test("GET /legacy/board serves the Preact page and a tiny asset refuses identity", async () => {
  const { serveLegacy } = await import("../../src/web/expo/serve.ts")
  const { pageAssets } = await import("../../src/web/generated.ts")
  const chunks: Buffer[] = []
  let status = 0
  const res = {
    writeHead(code: number) { status = code },
    end(body?: Buffer | string) { if (body) chunks.push(Buffer.isBuffer(body) ? body : Buffer.from(body)) },
  }
  assert.equal(serveLegacy(res as never, "/legacy/board", pageAssets, (_res, code, body) => { status = code; chunks.push(Buffer.from(body)) }), true)
  assert.equal(status, 200)
  assert.match(Buffer.concat(chunks).toString("utf8"), /src="\/app\.js"/)
  const tiny = "x".repeat(40)
  const bundle: ExpoBundle = { inputHash: "tiny", csp: { scriptHashes: [], styleHashes: [] }, assets: { "/tiny.js": { type: "text/javascript; charset=utf-8", encoding: "utf8", body: tiny } } }
  const served = await listen(() => bundle)
  try {
    const rejected = await call(served.port, "/tiny.js", "GET", { "accept-encoding": "identity;q=0" })
    assert.equal(rejected.status, 406)
    const gzipped = await call(served.port, "/tiny.js", "GET", { "accept-encoding": "gzip, identity;q=0" })
    assert.equal(gzipped.status, 200)
    assert.equal(gzipped.headers["content-encoding"], "gzip")
  } finally {
    await served.close()
  }
})

test("headless Chrome renders / (Expo) and /legacy (Preact) with no console or CSP errors", { skip: findChrome() ? false : "no Chrome" }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const page = await attachChromePage(browser, "expo-serve")
  const { ws, send, read } = await openChromeSession(page.webSocketDebuggerUrl, page.close)
  const problems: string[] = []
  const inflight = new Set<string>()
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { method?: string; params?: { type?: string; requestId?: string; args?: { value?: unknown; description?: string }[]; exceptionDetails?: { text?: string; exception?: { description?: string } }; entry?: { level?: string; text?: string } } }
    const requestId = message.params?.requestId
    if (message.method === "Network.requestWillBeSent" && message.params?.type === "Script" && requestId) inflight.add(requestId)
    if ((message.method === "Network.loadingFinished" || message.method === "Network.loadingFailed") && requestId) inflight.delete(requestId)
    if (message.method === "Runtime.consoleAPICalled" && message.params?.type === "error") problems.push(message.params.args?.map((arg) => String(arg.value ?? arg.description ?? "")).join(" ") || "console error")
    if (message.method === "Runtime.exceptionThrown") problems.push(message.params?.exceptionDetails?.exception?.description || message.params?.exceptionDetails?.text || "exception")
    if (message.method === "Log.entryAdded" && message.params?.entry?.level === "error") problems.push(message.params.entry.text ?? "log error")
  })
  try {
    const go = async (url: string) => {
      const deadline = Date.now() + 20_000
      let idleAt = 0
      while (Date.now() < deadline) {
        if (inflight.size === 0) {
          if (idleAt === 0) idleAt = Date.now()
          if (Date.now() - idleAt >= 300) break
        } else idleAt = 0
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      await send("Page.navigate", { url })
    }
    await send("Log.enable")
    await send("Network.enable")
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `addEventListener("securitypolicyviolation", (e) => { (window.__csp = window.__csp || []).push(e.violatedDirective + " " + e.blockedURI) })` })
    await send("Page.navigate", { url: `http://127.0.0.1:${port}/#t=${token}` })
    const deadline = Date.now() + 20_000
    let text = ""
    while (Date.now() < deadline) {
      text = String(await read("document.body ? document.body.innerText : ''") ?? "")
      if (text.includes("OpenBoard") && await read("Boolean(document.querySelector('[data-testid=app-shell]'))")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.match(text, /OpenBoard/)
    assert.equal(await read("Boolean(document.querySelector('[data-testid=app-shell]'))"), true)
    assert.deepEqual(await read("window.__csp || []"), [])

    await go(`http://127.0.0.1:${port}/x/product?filter=recent&filter=queued&p=%252F`)
    const productDeadline = Date.now() + 20_000
    while (Date.now() < productDeadline) {
      if (await read("location.pathname === '/product/signals' && Boolean(document.querySelector('h1'))")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(await read("location.pathname"), "/product/signals")
    assert.equal(await read("location.search"), "?filter=recent&filter=queued&p=%252F")

    await go(`http://127.0.0.1:${port}/product#t=${token}&dscreen=context`)
    const ctxDeadline = Date.now() + 20_000
    while (Date.now() < ctxDeadline) {
      if (await read("location.pathname === '/product/context' && Boolean(document.querySelector('h1'))")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(await read("location.pathname"), "/product/context")

    await go(`http://127.0.0.1:${port}/product?filter=&filter=queued#t=${token}&record=${cardId}`)
    const recDeadline = Date.now() + 20_000
    while (Date.now() < recDeadline) {
      if (await read("location.pathname === '/product/signals' && Boolean(document.querySelector('.drawer')) && Boolean(document.querySelector('h1'))")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(await read("location.pathname"), "/product/signals")
    assert.deepEqual(await read("new URLSearchParams(location.search).getAll('filter')"), ["", "queued"])
    assert.equal(await read("new URLSearchParams(location.search).get('card')"), cardId)
    assert.equal(await read("Boolean(document.querySelector('.drawer'))"), true)

    await go(`http://127.0.0.1:${port}/product/signals?filter=recent&filter=queued`)
    const sigDeadline = Date.now() + 20_000
    while (Date.now() < sigDeadline) {
      if (await read("location.pathname === '/product/signals' && !document.querySelector('.drawer') && Boolean(document.querySelector('[data-testid=app-shell]'))")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    await read(`location.hash = "#record=${cardId}"; true`)
    const sameDeadline = Date.now() + 20_000
    while (Date.now() < sameDeadline) {
      if (await read("Boolean(document.querySelector('.drawer'))")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.deepEqual(await read("new URLSearchParams(location.search).getAll('filter')"), ["recent", "queued"])
    assert.equal(await read("new URLSearchParams(location.search).get('card')"), cardId)

    for (const [hash, expectedPath] of [[ `#screen=home&record=${cardId}`, "/home" ], [ `#/settings&card=${cardId}`, "/settings" ]] as const) {
      await go(`http://127.0.0.1:${port}/${hash}`)
      const d = Date.now() + 20_000
      while (Date.now() < d) {
        if (await read(`location.pathname === ${JSON.stringify(expectedPath)} && Boolean(document.querySelector('.drawer'))`)) break
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      assert.equal(await read("location.pathname"), expectedPath)
      assert.equal(await read("Boolean(document.querySelector('.drawer'))"), true)
    }

    await go(`http://127.0.0.1:${port}/#/stats&card=${cardId}`)
    const statsDeadline = Date.now() + 20_000
    while (Date.now() < statsDeadline) {
      if (await read("location.pathname === '/stats' && Boolean(document.querySelector('.drawer'))")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(await read("location.pathname"), "/stats")
    assert.equal(await read("Boolean(document.querySelector('.drawer'))"), true)

    await go(`http://127.0.0.1:${port}/legacy#t=${token}`)
    const legacyDeadline = Date.now() + 20_000
    while (Date.now() < legacyDeadline) {
      if (await read("Boolean(document.querySelector('#app .shell, #app .board'))")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(await read("Boolean(document.querySelector('#app .shell, #app .board'))"), true)
    assert.deepEqual(await read("window.__csp || []"), [])

    await send("Page.addScriptToEvaluateOnNewDocument", { source: `Object.defineProperty(window, "sessionStorage", { configurable: true, get() { throw new DOMException("blocked", "SecurityError") } })` })
    await go(`http://127.0.0.1:${port}/product#t=${token}`)
    const memDeadline = Date.now() + 20_000
    while (Date.now() < memDeadline) {
      if (await read("location.pathname === '/product/signals' && (document.body.innerText.includes('Connected') || /Connected/.test(document.querySelector('[data-testid=instance-switcher]')?.getAttribute('aria-label') || ''))")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(await read("location.pathname"), "/product/signals")
    assert.equal(await read("(document.body.innerText.includes('Connected') || /Connected/.test(document.querySelector('[data-testid=instance-switcher]')?.getAttribute('aria-label') || ''))"), true)
    assert.equal(await read("document.body.innerText.includes('Expired')"), false)
    assert.equal(await read("document.body.innerText.includes('This link has expired')"), false)

    await go(`http://127.0.0.1:${port}/#t=${token}`)
    const rootMemDeadline = Date.now() + 20_000
    while (Date.now() < rootMemDeadline) {
      if (await read("(document.body.innerText.includes('Connected') || /Connected/.test(document.querySelector('[data-testid=instance-switcher]')?.getAttribute('aria-label') || '')) && document.querySelectorAll('.bcard').length >= 1")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(await read("(document.body.innerText.includes('Connected') || /Connected/.test(document.querySelector('[data-testid=instance-switcher]')?.getAttribute('aria-label') || ''))"), true)
    assert.equal(await read("document.body.innerText.includes('Expired')"), false)
    assert.deepEqual(problems, [])
  } finally {
    ws.close()
    await page.close()
  }
})
