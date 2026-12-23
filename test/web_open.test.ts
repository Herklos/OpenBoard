import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { openUrl } from "../src/web/open.ts"
import { ROOT, tmpProject } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")
const help = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8")
const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8")
const operating = readFileSync(new URL("../docs/OPERATING.md", import.meta.url), "utf8")

test("openboard web --open is documented and accepted", () => {
  assert.match(help, /openboard web \[.*--open/)
  assert.match(readme, /--open/)
  assert.match(operating, /--open/)
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const unknown = p.cli(["web", "--openn"])
  assert.equal(unknown.code, 1)
  assert.match(unknown.out, /Unknown flag/)
  const upOpen = p.cli(["up", "--open", "--no-opencode"])
  assert.equal(upOpen.code, 1)
  assert.match(upOpen.out, /Unknown flag --open/)
  const sockOpen = p.cli(["web", "--socket", "/tmp/ob.sock", "--open"])
  assert.equal(sockOpen.code, 1)
  assert.match(sockOpen.out, /--socket and --open cannot be combined/)
})

test("startWeb --open calls the injectable opener with the fragment URL", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const opened: string[] = []
  const web = await startWeb({
    root: p.dir,
    host: "127.0.0.1",
    port: 0,
    open: true,
    opener: (url) => { opened.push(url) },
  })
  try {
    assert.equal(opened.length, 1)
    assert.equal(opened[0], web.url)
    assert.match(web.url, /#t=/)
  } finally {
    await web.close()
  }
})

test("openUrl failure warns with the URL and does not throw", async () => {
  const warnings: string[] = []
  await openUrl("http://127.0.0.1:9/#t=x", {
    opener: () => { throw new Error("no browser") },
    warn: (line) => warnings.push(line),
  })
  assert.equal(warnings.length, 1)
  assert.match(warnings[0]!, /http:\/\/127\.0\.0\.1:9\/#t=x/)
  assert.match(warnings[0]!, /warning:/i)
})

test("startWeb open failure warns and still returns the handle", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const warnings: string[] = []
  const web = await startWeb({
    root: p.dir,
    host: "127.0.0.1",
    port: 0,
    open: true,
    opener: () => { throw new Error("boom") },
    warn: (line) => warnings.push(line),
  })
  try {
    assert.ok(web.port > 0)
    assert.match(web.url, /#t=/)
    assert.equal(warnings.length, 1)
    assert.ok(warnings[0]!.includes(web.url))
  } finally {
    await web.close()
  }
})
