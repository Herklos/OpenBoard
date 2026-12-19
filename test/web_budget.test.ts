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
  ] as const) {
    const bytes = Buffer.byteLength(pageAssets[path]!.body)
    assert.ok(bytes <= limit, `${path} is ${bytes} B (limit ${limit} B)`)
  }
  assert.ok(sum <= 397_843, `js chunks sum to ${sum} B (limit 397843 B)`)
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
  assert.ok(raw <= 1_350_000, `raw js is ${raw} B`)
  assert.ok(gzipped <= 360_000, `gzipped js is ${gzipped} B`)
})
