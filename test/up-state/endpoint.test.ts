import assert from "node:assert/strict"
import { mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { listenStable, upEndpoint } from "../../src/up-state/endpoint.ts"
import { tmp } from "../helpers.ts"

const setup = () => {
  const base = tmp()
  const repo = join(base, "repo")
  mkdirSync(repo)
  return { repo, env: { HOME: join(base, "home"), XDG_STATE_HOME: join(base, "state") } }
}
const busy = () => Object.assign(new Error("listen EADDRINUSE"), { code: "EADDRINUSE" })

test("upEndpoint keeps port and token per canonical repo outside the repo with private modes", async () => {
  const { repo, env } = setup()
  const first = upEndpoint(repo, env)
  assert.equal(first.port, 0)
  assert.ok(first.tokenFile.startsWith(join(env.XDG_STATE_HOME, "openboard", "up")))
  const h = await listenStable(first, async (port) => ({ port: port || 45123 }), () => {})
  assert.equal(h.port, 45123)
  const link = join(repo, "..", "link")
  symlinkSync(repo, link)
  const again = upEndpoint(link, env)
  assert.deepEqual({ port: again.port, tokenFile: again.tokenFile }, { port: 45123, tokenFile: first.tokenFile })
  const dir = join(env.XDG_STATE_HOME, "openboard", "up")
  assert.equal(statSync(dir).mode & 0o777, 0o700)
  for (const f of readdirSync(dir)) assert.equal(statSync(join(dir, f)).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(repo), [])
})

test("upEndpoint falls back to HOME state and ignores corrupt port files", () => {
  const { repo, env } = setup()
  const ep = upEndpoint(repo, { HOME: env.HOME })
  assert.ok(ep.tokenFile.startsWith(join(env.HOME, ".local", "state", "openboard", "up")))
  ep.save(5000)
  const file = readdirSync(join(env.HOME, ".local", "state", "openboard", "up")).find((f) => f.endsWith(".json"))!
  assert.match(readFileSync(join(env.HOME, ".local", "state", "openboard", "up", file), "utf8"), /"port":5000/)
  writeFileSync(join(env.HOME, ".local", "state", "openboard", "up", file), "{not json")
  assert.equal(upEndpoint(repo, { HOME: env.HOME }).port, 0)
})

test("listenStable falls back to a free port when the saved port is busy and saves the new port", async () => {
  const { repo, env } = setup()
  upEndpoint(repo, env).save(40001)
  const ep = upEndpoint(repo, env)
  const tried: number[] = []
  const notes: string[] = []
  const h = await listenStable(ep, async (port) => { tried.push(port); if (port === 40001) throw busy(); return { port: 40002 } }, (l) => notes.push(l))
  assert.deepEqual(tried, [40001, 0])
  assert.equal(h.port, 40002)
  assert.match(notes.join("\n"), /40001 is busy/)
  assert.equal(upEndpoint(repo, env).port, 40002)
})

test("listenStable rethrows non-busy errors", async () => {
  const { repo, env } = setup()
  await assert.rejects(listenStable(upEndpoint(repo, env), async () => { throw new Error("boom") }, () => {}), /boom/)
})
