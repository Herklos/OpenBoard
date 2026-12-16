import assert from "node:assert/strict"
import { test } from "node:test"
import { authMessage, checkCredential, credentialsFrom, type AuthFetch } from "../src/auth-check.ts"

const key = "sk-SENTINEL-do-not-print"

const hang: AuthFetch = (_url, init) => new Promise((_resolve, reject) => {
  init.signal.addEventListener("abort", () => reject(new Error(`aborted ${key}`)))
})

test("a models response of 200 is valid and the key stays out of the line", async () => {
  let seen = ""
  const fetchImpl: AuthFetch = async (url, init) => {
    seen = `${url} ${JSON.stringify(init.headers)}`
    return { status: 200 }
  }
  const verdict = await checkCredential({ provider: "openai", kind: "api", key }, fetchImpl)
  assert.equal(verdict, "valid")
  assert.match(seen, /api\.openai\.com\/v1\/models/)
  assert.equal(seen.includes(`Bearer ${key}`), true)
  const text = authMessage("openai", verdict).detail
  assert.equal(text.includes(key), false)
})

test("401 and 403 are rejected and name the login command", async () => {
  const fetchImpl: AuthFetch = async () => ({ status: 401 })
  const verdict = await checkCredential({ provider: "xai", kind: "api", key }, fetchImpl)
  assert.equal(verdict, "rejected")
  const line = authMessage("xai", verdict)
  assert.equal(line.level, "warn")
  assert.match(line.detail, /opencode auth login xai/)
  assert.equal(line.detail.includes(key), false)
  assert.equal(await checkCredential({ provider: "xai", kind: "api", key }, async () => ({ status: 403 })), "rejected")
})

test("HTTP 400 from the models list is a rejected key and the body is not printed", async () => {
  const body = `Incorrect API key provided ${key} invalid-argument`
  const logs: string[] = []
  const prev = console.log
  console.log = (...args: unknown[]) => { logs.push(args.map(String).join(" ")) }
  try {
    const fetchImpl: AuthFetch = async () => ({ status: 400, body })
    const verdict = await checkCredential({ provider: "xai", kind: "api", key }, fetchImpl)
    assert.equal(verdict, "rejected")
    const line = authMessage("xai", verdict)
    assert.equal(line.level, "warn")
    assert.match(line.detail, /opencode auth login xai/)
    assert.equal(line.detail.includes(key), false)
    assert.equal(line.detail.includes("invalid-argument"), false)
    assert.equal(line.detail.includes("Incorrect API key"), false)
    assert.equal(logs.join("\n").includes(body), false)
    assert.equal(logs.join("\n").includes(key), false)
  } finally {
    console.log = prev
  }
})

test("a fetch that does not finish is unreachable and the error text is dropped", async () => {
  const verdict = await checkCredential({ provider: "openai", kind: "api", key }, hang, 20)
  const line = authMessage("openai", verdict)
  assert.equal(verdict, "unreachable")
  assert.equal(line.level, "warn")
  assert.match(line.detail, /could not run/)
  assert.equal(line.detail.includes(key), false)
})

test("an oauth credential is unchecked and does not call fetch", async () => {
  let called = false
  const fetchImpl: AuthFetch = async () => { called = true; return { status: 200 } }
  const verdict = await checkCredential({ provider: "opencode", kind: "oauth" }, fetchImpl)
  assert.equal(verdict, "unchecked")
  assert.equal(called, false)
  assert.equal(authMessage("opencode", verdict).level, "info")
})

test("no stored credential is skipped; a stored key is kept for the check and never copied into the message", () => {
  const stored = credentialsFrom({
    auth: {
      openai: { type: "api", key },
      opencode: { type: "oauth", refresh: key },
      empty: "",
      blank: { type: "api", key: "" },
    },
    referenced: ["anthropic", "openai"],
    env: { ANTHROPIC_API_KEY: key },
    config: [{ provider: "groq", key, base: "https://example.test/v1" }],
  })
  assert.deepEqual(stored.map((item) => item.provider), ["openai", "opencode", "groq", "anthropic"])
  assert.equal(stored.find((item) => item.provider === "groq")?.base, "https://example.test/v1")
  assert.equal(stored.find((item) => item.provider === "opencode")?.kind, "oauth")
  assert.equal(stored.find((item) => item.provider === "anthropic")?.kind, "api")
  const rendered = stored.map((item) => authMessage(item.provider, item.kind === "oauth" ? "unchecked" : "valid").detail).join("\n")
  assert.equal(rendered.includes(key), false)
})
