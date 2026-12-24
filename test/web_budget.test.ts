import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import http from "node:http"
import { join } from "node:path"
import { test } from "node:test"
import { gzipSync } from "node:zlib"
import { built, tmpProject } from "./helpers.ts"

test("built browser assets fit the byte budget", async () => {
  built()
  const { pageAssets } = await import("../src/web/generated.ts")
  let sum = 0
  for (const [path, asset] of Object.entries(pageAssets)) {
    if (path.endsWith(".js") && path !== "/theme.js") sum += Buffer.byteLength(asset.body)
  }
  for (const [path, limit] of [
    ["/app.css", 93_922],
    ["/app.js", 117_469],
    ["/log.css", 6_000],
  ] as const) {
    const bytes = Buffer.byteLength(pageAssets[path]!.body)
    assert.ok(bytes <= limit, `${path} is ${bytes} B (limit ${limit} B)`)
  }
  const appJs = pageAssets["/app.js"]!.body
  const logChunk = Object.entries(pageAssets).find(([, asset]) => asset.body.includes("openboard-log-view"))
  assert.ok(logChunk, "log chunk carries the openboard-log-view marker")
  const staticOf = (body: string) => [...body.matchAll(/(?:from|import)["'](?:\.\/|\/)?(chunk-[A-Z0-9]+\.js)["']/g)].map((match) => match[1]!)
  const linked = (body: string) => [...body.matchAll(/["'](?:\.\/|\/)?(chunk-[A-Z0-9]+\.js)["']/g)].map((match) => match[1]!)
  const reach = (start: string, read: (body: string) => string[]) => {
    const seen = new Set<string>()
    const stack = [start]
    while (stack.length) {
      const name = stack.pop()!
      if (!name || seen.has(name)) continue
      seen.add(name)
      const body = name === "app.js" ? appJs : pageAssets[`/${name}`]?.body
      if (body) for (const dep of read(body)) stack.push(dep)
    }
    return seen
  }
  const fromApp = reach("app.js", staticOf)
  const logName = logChunk[0].replace(/^\//, "")
  const logRoots = Object.entries(pageAssets)
    .filter(([path, asset]) => path.endsWith(".js") && !fromApp.has(path.replace(/^\//, "")) && (asset.body.includes("openboard-log-view") || asset.body.includes("/log.css")))
    .map(([path]) => path.replace(/^\//, ""))
  assert.ok(logRoots.includes(logName), "log view chunk is a log root")
  assert.equal(fromApp.has(logName), false, "/app.js statically imports the log chunk")
  for (const name of logRoots) assert.equal(fromApp.has(name), false, `/app.js statically imports ${name}`)
  for (const name of fromApp) {
    const body = name === "app.js" ? appJs : pageAssets[`/${name}`]?.body ?? ""
    for (const marker of ["openboard-log-view", "Web search", "Log copied.", "Thought for", "Updating todos"]) {
      assert.equal(body.includes(marker), false, `${name} contains ${marker}`)
    }
  }
  const fromLog = new Set<string>()
  for (const root of logRoots) for (const name of reach(root, linked)) fromLog.add(name)
  const logMark = /openboard-log-view|Web search|Log copied\.|Thought for|Updating todos/
  let logBytes = 0
  for (const name of fromLog) {
    const body = pageAssets[`/${name}`]!.body
    const sharedStartup = name !== logName && fromApp.has(name) && !logMark.test(body)
    if (sharedStartup) continue
    logBytes += Buffer.byteLength(body)
  }
  let startup = 0
  for (const name of fromApp) startup += Buffer.byteLength(name === "app.js" ? appJs : pageAssets[`/${name}`]?.body ?? "")
  assert.ok(startup <= 270_877, `startup js is ${startup} B (limit 270877 B)`)
  // Locked combined lazy chunk budget for entry + log-view.
  assert.ok(logBytes <= 19_099, `log chunk is ${logBytes} B (limit 19099 B)`)
  assert.ok(sum <= 417_128, `js chunks sum to ${sum} B (limit 417128 B)`)
})

function call(port: number, path: string): Promise<{ status: number; type: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method: "GET", headers: { host: `127.0.0.1:${port}` } }, (res) => {
      res.resume()
      res.on("end", () => resolve({ status: res.statusCode ?? 0, type: String(res.headers["content-type"] ?? "") }))
    })
    req.on("error", reject)
    req.end()
  })
}

test("every built chunk is in the page asset table and the server returns it", async () => {
  const dist = built()
  const { pageAssets } = await import("../src/web/generated.ts")
  const chunks = readdirSync(dist).filter((name) => /^chunk-[A-Z0-9]+\.js$/.test(name))
  assert.ok(chunks.length >= 1, "the build emits at least one lazy chunk")
  const bodies = [pageAssets["/app.js"]!.body, ...chunks.map((name) => pageAssets[`/${name}`]!.body)]
  const wanted = new Set<string>()
  for (const body of bodies) {
    for (const match of body.matchAll(/["'](?:\.\/|\/)(chunk-[A-Z0-9]+\.js)["']/g)) wanted.add(match[1]!)
  }
  assert.ok(wanted.size >= 1, "app.js loads a chunk")
  for (const name of chunks) {
    assert.equal(pageAssets[`/${name}`]!.type, "text/javascript; charset=utf-8")
    assert.equal(pageAssets[`/${name}`]!.body, readFileSync(join(dist, name), "utf8"))
    assert.ok(wanted.has(name), `${name} is referenced`)
  }
  for (const name of wanted) assert.ok(pageAssets[`/${name}`], name)
  const { startWeb } = await import("../src/web/server.ts")
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  try {
    for (const name of wanted) {
      const res = await call(web.port, `/${name}`)
      assert.equal(res.status, 200, name)
      assert.match(res.type, /javascript/)
    }
  } finally {
    await web.close()
  }
})

test("built Expo web assets fit the byte budget", () => {
  const dist = built()
  const manifest = JSON.parse(readFileSync(join(dist, "expo-app.json"), "utf8")) as {
    csp: unknown
    assets: Record<string, { encoding?: string; body: string } | string>
  }
  assert.ok(manifest.assets["/index.html"])
  assert.ok(manifest.assets["/+not-found.html"])
  let raw = 0
  let gzipped = 0
  let scripts = 0
  for (const [path, asset] of Object.entries(manifest.assets)) {
    if (!path.endsWith(".js")) continue
    const body = typeof asset === "string" ? asset : asset.body
    const encoding = typeof asset === "string" ? "utf8" : asset.encoding === "base64" ? "base64" : "utf8"
    assert.equal(typeof body, "string")
    const bytes = Buffer.from(body, encoding)
    raw += bytes.length
    gzipped += gzipSync(bytes).length
    scripts += 1
  }
  assert.ok(scripts >= 1)
  assert.ok(raw <= 1_380_000, `raw js is ${raw} B`)
  assert.ok(gzipped <= 400_000, `gzipped js is ${gzipped} B`)
})
