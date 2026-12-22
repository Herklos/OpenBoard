import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../../../src/config.ts"
import { SB_ARGS, SB_PROFILE } from "../../../src/sandbox.ts"
import { Board } from "../../../src/store.ts"
import { attachChromePage, openChromeSession, tmpProject, waitForMounted } from "../../helpers.ts"

const { startWeb } = await import("../../../src/web/server.ts")

function findChrome(): string | undefined {
  const candidates = [process.env.CHROME, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter((p): p is string => Boolean(p))
  return candidates.find((p) => existsSync(p))
}

function seedPendingSpec(proj: { dir: string; log: string }, title: string): string {
  const board = Board.open(proj.log, loadConfig(join(proj.dir, ".board")))
  try {
    const spec = board.file({ kind: "spec_row", title }, "planner")
    board.claim("planner", { session: "s-plan", model: "openai/gpt", agent: "planner" }, spec.id)
    board.submit("s-plan", spec.id, { summary: `Draft for ${title}` })
    board.claim("reviewer", { session: "s-crit", model: "xai/grok", agent: "reviewer" }, spec.id)
    board.verify("s-crit", spec.id, { verdict: "accept" })
    return spec.id
  } finally {
    board.close()
  }
}

async function pairRemoteToken(remotePort: number, pairToken: string, origin: string, access: "read" | "decide"): Promise<{ id: string; token: string; fingerprint: string }> {
  const startRes = await fetch(`http://127.0.0.1:${remotePort}/api/pair/start`, {
    method: "POST",
    headers: { Authorization: `Bearer ${pairToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ access }),
  })
  assert.equal(startRes.status, 200)
  const started = await startRes.json() as { code: string; fingerprint: string }
  const redeemRes = await fetch(`http://127.0.0.1:${remotePort}/api/pair/exchange`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ code: started.code, device_name: "Chrome test browser", platform: "web", origin, expected_fingerprint: started.fingerprint }),
  })
  assert.equal(redeemRes.status, 200)
  const redeemed = await redeemRes.json() as { token: string; instance: { id: string } }
  return { id: redeemed.instance.id, token: redeemed.token, fingerprint: started.fingerprint }
}

test("merged Needs me shows multi-instance items, instance filter chips, read-only over http reason, and revoked banner", async (t) => {
  const chrome = findChrome()
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) { t.skip("sandbox not usable"); return }
  if (!chrome) { t.skip("no Chrome"); return }

  const projA = tmpProject()
  const projB = tmpProject()
  const projC = tmpProject()
  assert.equal(projA.cli(["init"]).code, 0)
  assert.equal(projB.cli(["init"]).code, 0)
  assert.equal(projC.cli(["init"]).code, 0)
  const specA = seedPendingSpec(projA, "Local approval alpha")
  const specB = seedPendingSpec(projB, "Remote approval beta")
  const specC = seedPendingSpec(projC, "Read box approval gamma")

  const webA = await startWeb({ root: projA.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => webA.close())
  const webB = await startWeb({ root: projB.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => webB.close())
  const webC = await startWeb({ root: projC.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => webC.close())

  const originA = `http://127.0.0.1:${webA.port}`
  const pairedB = await pairRemoteToken(webB.port, webB.pairToken, originA, "decide")
  const pairedRead = await pairRemoteToken(webC.port, webC.pairToken, originA, "read")

  const page = await attachChromePage(chrome, "a12-merged-needs")
  const session = await openChromeSession(page.webSocketDebuggerUrl, page.close)
  try {
  await session.send("Page.navigate", { url: `${originA}/#t=${webA.token}&screen=needs` })
  const booted = await waitForMounted(session, `document.body.innerText.includes("Local approval alpha")`, { timeout: 20_000 })
  if (!booted) {
    const diag = await session.read(`JSON.stringify({ href: location.href, text: document.body.innerText.slice(0, 600) })`)
    assert.fail(`Initial needs page did not show Local approval alpha: ${diag}`)
  }

  const idB = pairedB.id
  const idC = pairedRead.id
  const remotes = [
      {
        id: idB,
        name: "Laptop",
        tag: "LP",
        kind: "remote",
        baseUrl: `http://127.0.0.1:${webB.port}`,
        host: `127.0.0.1:${webB.port}`,
        https: false,
        scope: "decide",
        allowHttpDecisions: false,
        version: "0.12.6",
        fingerprint: pairedB.fingerprint,
        misses: 0,
      },
      {
        id: idC,
        name: "Read box",
        tag: "RB",
        kind: "remote",
        baseUrl: `http://127.0.0.1:${webC.port}`,
        host: `127.0.0.1:${webC.port}`,
        https: false,
        scope: "read",
        allowHttpDecisions: true,
        version: "0.12.6",
        fingerprint: pairedRead.fingerprint,
        misses: 0,
      },
    {
      id: "nuc",
      name: "Old NUC",
      tag: "NC",
      kind: "remote",
      baseUrl: "http://127.0.0.1:9",
      host: "127.0.0.1:9",
      https: false,
      scope: "decide",
      allowHttpDecisions: false,
      version: "0.12.6",
      misses: 0,
    },
  ]
  const credentials = {
    [idB]: { token: pairedB.token, baseUrl: `http://127.0.0.1:${webB.port}`, fingerprint: pairedB.fingerprint },
    [idC]: { token: pairedRead.token, baseUrl: `http://127.0.0.1:${webC.port}`, fingerprint: pairedRead.fingerprint },
    nuc: { token: "obd_dead", baseUrl: "http://127.0.0.1:9", fingerprint: "", ended: "revoked" },
  }

  await session.read(`localStorage.setItem("ob.instances.v1", ${JSON.stringify(JSON.stringify({ remotes }))}); sessionStorage.setItem("ob.instance.tokens.v1", ${JSON.stringify(JSON.stringify(credentials))})`)
  await session.send("Page.navigate", { url: `${originA}/#t=${webA.token}&screen=needs` })

  const mergedLoaded = await waitForMounted(
    session,
    `document.body.innerText.includes("Needs me") && document.body.innerText.includes("Local approval alpha") && document.body.innerText.includes("Remote approval beta") && document.body.innerText.includes("Read box approval gamma") && document.body.innerText.includes("Read-only · reached over http")`,
    { timeout: 20_000 },
  )
  if (!mergedLoaded) {
    const diag = await session.read(`JSON.stringify({ href: location.href, text: document.body.innerText.slice(0, 1200) })`)
    assert.fail(`Merged needs page did not load expected items: ${diag}`)
  }

  const state = JSON.parse(await session.read(`JSON.stringify({
    text: document.body.innerText,
    hasChips: Boolean(document.querySelector('[data-testid="instance-filter-chips"]')),
    hasAllChip: Boolean(document.querySelector('[data-testid="instance-chip-all"]')),
    hasLpChip: Boolean(document.querySelector('[data-testid="instance-chip-${idB}"]')),
    hasRevokedBanner: Boolean(document.querySelector('[data-testid="excluded-instance-nuc"]')),
    localActions: document.querySelectorAll('[data-testid="need-local-${specA}"] [data-need-action]').length,
    remoteActions: document.querySelectorAll('[data-testid="need-${idB}-${specB}"] [data-need-action], [data-testid="need-${idC}-${specC}"] [data-need-action]').length,
    remoteReadonly: [
      document.querySelector('[data-testid="need-readonly-${idB}-${specB}"]')?.textContent || "",
      document.querySelector('[data-testid="need-readonly-${idC}-${specC}"]')?.textContent || "",
    ],
  })`)) as {
    text: string
    hasChips: boolean
    hasAllChip: boolean
    hasLpChip: boolean
    hasRevokedBanner: boolean
    localActions: number
    remoteActions: number
    remoteReadonly: string[]
  }

  assert.equal(state.hasChips, true)
  assert.equal(state.hasAllChip, true)
  assert.equal(state.hasLpChip, true)
  assert.equal(state.hasRevokedBanner, true)
  assert.match(state.text, /Needs me/)
  assert.match(state.text, /Old NUC isn't included: this browser's access was revoked./)
  assert.match(state.text, /Pair again/)
  assert.ok(state.localActions >= 1, "local writable card should have decision actions")
  assert.equal(state.remoteActions, 0, "remote http read-only card must not show decision actions")
  assert.ok(state.remoteReadonly.includes("Read-only · reached over http"), `expected http read-only reason, got ${JSON.stringify(state.remoteReadonly)}`)
  assert.ok(state.remoteReadonly.includes("Read-only · read-only access"), `expected scope read-only reason, got ${JSON.stringify(state.remoteReadonly)}`)

  // Filter by Laptop chip -> shows only Remote approval beta + instance read-only banner
  await session.read(`document.querySelector('[data-testid="instance-chip-${idB}"]').click()`)
  assert.equal(
    await waitForMounted(
      session,
      `!document.body.innerText.includes("Local approval alpha") && document.body.innerText.includes("Remote approval beta") && Boolean(document.querySelector('[data-testid="instance-readonly-banner"]'))`,
      { timeout: 10_000 },
    ),
    true,
  )

  // Click All chip -> restores both items
  await session.read(`document.querySelector('[data-testid="instance-chip-all"]').click()`)
  assert.equal(
    await waitForMounted(
      session,
      `document.body.innerText.includes("Local approval alpha") && document.body.innerText.includes("Remote approval beta")`,
      { timeout: 10_000 },
    ),
    true,
  )
  } finally {
    session.ws.close()
    await page.close()
  }
})
