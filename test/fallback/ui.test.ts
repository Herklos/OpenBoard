import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { CLASS_LIMITS, loadConfig, type RunnerConfig } from "../../src/config.ts"
import { suspensionFacts } from "../../src/fallback/bits.ts"
import { acquireLock } from "../../src/lock.ts"
import { Runner } from "../../src/runner.ts"
import { SB_ARGS, SB_PROFILE } from "../../src/sandbox.ts"
import { Board } from "../../src/store.ts"
import { bannerButtonPlan, bannerLine2, buildSwitchList, chainWithPrevious, collapsedOtherModels, effectiveRoleModel, fallbackCountsForRows, fallbackCountsFromSources, fallbackLinkText, fallbackYamlPreview, familyPill, otherFamilySuggestions, overrideUntil, resumeButtonFaces, roleAddFieldId, roleDisclosureId, sameFamilyWarning, switchArrowClaimsKey, switchLoadAlert, switchShownModel, triedMeta, untilClock } from "../../src/web/app/fallback/model.ts"
import { findChrome, readyTask, tmpBoard, tmpProject } from "../helpers.ts"
import { openChrome } from "../ui/chrome-page.ts"

const axeSource = readFileSync(new URL("../../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")
const now = new Date("2026-12-09T12:00:00.000Z")
const CATALOG = ["anthropic/claude-sonnet-4-5", "anthropic/claude-opus-4-1", "openai/gpt-5", "openai/gpt-5-codex", "google/gemini-2.5-pro", "google/gemini-2.5-flash"]

test("fallback link copy and family pills follow the artifact", () => {
  assert.equal(fallbackLinkText(0), "No fallbacks ›")
  assert.equal(fallbackLinkText(1), "+1 fallback ›")
  assert.equal(fallbackLinkText(2), "+2 fallbacks ›")
  const rules = [{ contains: "gpt", family: "openai" }]
  assert.equal(familyPill("azure/gpt-5", rules), "openai")
  assert.equal(familyPill("custom/local", rules, "?"), "?custom")
})

test("buildSwitchList orders fallbacks, then other models, then unusable rows", () => {
  const listed = buildSwitchList({
    role: "builder",
    current: "anthropic/claude-sonnet-4-5",
    fallbacks: ["openai/gpt-5-codex", "google/gemini-2.5-pro"],
    catalog: CATALOG,
    paused: [{ provider: "anthropic", until: "17:02", cause: "quota" }],
  })
  assert.deepEqual(listed.rows.map((row) => row.model), [
    "openai/gpt-5-codex", "google/gemini-2.5-pro", "openai/gpt-5", "google/gemini-2.5-flash", "anthropic/claude-opus-4-1",
  ])
  const paused = listed.rows.at(-1)
  assert.equal(paused?.disabled, true)
  assert.equal(paused?.reason, "anthropic paused until 17:02")
  const auth = buildSwitchList({
    role: "builder", current: "anthropic/claude-sonnet-4-5", fallbacks: ["google/gemini-2.5-pro"], catalog: CATALOG,
    authFailed: ["openai"],
  })
  const openai = auth.rows.filter((row) => row.model.startsWith("openai/"))
  assert.equal(openai.every((row) => row.disabled && row.reason === "openai login failed"), true)
  assert.equal(auth.rows.findIndex((row) => row.model === "google/gemini-2.5-pro") < auth.rows.findIndex((row) => row.disabled), true)
  const families = {
    "anthropic/claude-sonnet-4-5": "anthropic",
    "anthropic/claude-opus-4-1": "anthropic",
    "openai/gpt-5": "gpt",
    "openai/gpt-5-codex": "gpt",
    "azure/gpt-5": "gpt",
    "google/gemini-2.5-pro": "google",
    "google/gemini-2.5-flash": "google",
  }
  const family = buildSwitchList({
    role: "reviewer", current: "google/gemini-2.5-pro", fallbacks: ["openai/gpt-5", "azure/gpt-5"], catalog: [...CATALOG, "azure/gpt-5"],
    independentOf: { role: "builder", model: "openai/gpt-5-codex" },
    families,
  })
  const blocked = family.rows.find((row) => row.model === "azure/gpt-5")
  assert.equal(blocked?.disabled, true)
  assert.equal(blocked?.reason, "Same family as builder (gpt): can't review its cards")
  assert.equal(family.rows.find((row) => row.model === "openai/gpt-5")?.disabled, true)
  assert.equal(family.rows.find((row) => row.model === "anthropic/claude-opus-4-1")?.disabled, false)
  assert.equal(sameFamilyWarning("azure/gpt-5", "builder", "openai/gpt-5-codex", families), "Same family as builder (gpt): skipped on cards builder made with it.")
  assert.equal(sameFamilyWarning("google/gemini-2.5-pro", "builder", "openai/gpt-5-codex", families), "")
  assert.equal(sameFamilyWarning("custom/one", "builder", "custom/two", {}), "Same family as builder (unknown:custom): skipped on cards builder made with it.")
  assert.deepEqual(chainWithPrevious("anthropic/claude-sonnet-4-5", ["openai/gpt-5-codex", "anthropic/claude-sonnet-4-5"], "google/gemini-2.5-pro"), ["anthropic/claude-sonnet-4-5", "openai/gpt-5-codex"])
  const filtered = buildSwitchList({
    role: "builder", current: "anthropic/claude-sonnet-4-5", fallbacks: ["openai/gpt-5-codex", "google/gemini-2.5-pro"], catalog: CATALOG, filter: "gemini",
  })
  assert.deepEqual(filtered.rows.map((row) => row.model), ["google/gemini-2.5-pro", "google/gemini-2.5-flash"])
  const custom = buildSwitchList({
    role: "builder", current: "anthropic/claude-sonnet-4-5", fallbacks: [], catalog: CATALOG, filter: "mistral/devstral-medium",
  })
  assert.equal(custom.custom?.model, "mistral/devstral-medium")
  assert.match(custom.custom?.reason ?? "", /Not in opencode models/)
  const rules = [
    { contains: "claude", family: "anthropic" },
    { contains: "gpt", family: "openai" },
    { contains: "gemini", family: "google" },
  ]
  const typed = buildSwitchList({
    role: "reviewer", current: "google/gemini-2.5-pro", fallbacks: [], catalog: CATALOG,
    independentOf: { role: "builder", model: "openai/gpt-5-codex" },
    families: rules, filter: "acme/hidden-gpt",
  })
  assert.equal(typed.custom?.disabled, true)
  assert.equal(typed.custom?.reason, "Same family as builder (openai): can't review its cards")
  const otherTyped = buildSwitchList({
    role: "reviewer", current: "google/gemini-2.5-pro", fallbacks: [], catalog: CATALOG,
    independentOf: { role: "builder", model: "openai/gpt-5-codex" },
    families: rules, filter: "acme/local-thing",
  })
  assert.equal(otherTyped.custom?.disabled, undefined)
  assert.match(otherTyped.custom?.reason ?? "", /Not in opencode models/)
  assert.equal(sameFamilyWarning("acme/hidden-gpt", "builder", "openai/gpt-5-codex", rules), "Same family as builder (openai): skipped on cards builder made with it.")
  assert.equal(sameFamilyWarning("acme/local-thing", "builder", "openai/gpt-5-codex", rules), "")
})

test("effectiveRoleModel prefers a live override of the independent role", () => {
  const roles = [
    { name: "builder", model: "anthropic/claude-sonnet-4-5" },
    { name: "reviewer", model: "google/gemini-2.5-pro" },
  ]
  const overrides = [{ role: "builder", model: "openai/gpt-5" }]
  assert.equal(effectiveRoleModel("builder", roles, overrides), "openai/gpt-5")
  assert.equal(effectiveRoleModel("reviewer", roles, []), "google/gemini-2.5-pro")
  assert.equal(effectiveRoleModel("missing", roles, []), "")
  const at = "2026-12-09T16:58:00.000Z"
  assert.equal(triedMeta(at), `tried ${untilClock(at)} · failed`)
  assert.equal(triedMeta("16:58"), "tried 16:58 · failed")
  assert.equal(triedMeta(undefined), "tried · failed")
})

test("a real runner_fallback note supplies triedFallbacks", async () => {
  const t = tmpBoard(() => now)
  readyTask(t)
  const limits = { enabled: true, max_concurrent: 1, max_per_role: 1, max_sessions_per_day: 20, breaker: { max_failures_per_day: 10 }, max_steps_per_session: 30, idle_stop_seconds: 120, global_steps: true, global_idle: true, class_limits: CLASS_LIMITS, triggers: [], require_configured_model: true } as RunnerConfig
  const runner = new Runner({
    board: t.board, boardDir: join(t.dir, "b"), now: () => now, sandbox: "on", env: { OPENBOARD_RUNNER: "1" }, config: () => limits, modelOf: async () => "anthropic/claude-sonnet-4-5",
    client: { async create() { return "ses-1" }, async prompt() {}, async wait() {}, async interrupt() {} },
  })
  await runner.startBody("builder", undefined, undefined, undefined, { models: ["openai/gpt-5-codex"], tried: ["anthropic/claude-sonnet-4-5"], counted: true }, { kind: "quota", message: "quota" })
  const noted = t.board.events.find((event) => event.type === "runner_fallback")
  assert.equal(noted?.data.model, "openai/gpt-5-codex")
  assert.deepEqual(suspensionFacts(t.board.events, "builder", "quota").triedFallbacks, [{ model: "openai/gpt-5-codex", at: noted?.ts, kind: "quota" }])
  t.board.close()
})

test("Make default docs seed the previous model as the first fallback", () => {
  const operating = readFileSync(new URL("../../docs/OPERATING.md", import.meta.url), "utf8")
  const changelog = readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8")
  assert.match(operating, /Make default[\s\S]{0,400}roles\.<role>\.providers[\s\S]{0,200}chainWithPrevious/)
  assert.match(changelog, /Make default[\s\S]{0,300}first fallback/)
})

test("runner_model_override writes setAt on the live override", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const until = "2026-12-09T18:00:00.000Z"
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")), () => now)
  board.note("runner_suspended", { role: "builder", failures: 1, until, level: 1, reason: "quota", cause: { kind: "quota", message: "quota" } })
  const { deposit, drainInbox } = await import("../../src/inbox.ts")
  deposit(join(project.dir, ".board"), "runner_resume", { role: "builder", model: "openai/gpt-5-codex" })
  await drainInbox(board, join(project.dir, ".board"))
  assert.equal(board.runner.overrides?.builder?.setAt, board.events.find((event) => event.type === "runner_model_override")?.ts)
  board.close()
})

test("the Agents until pill looks up an override once", () => {
  assert.equal(overrideUntil([{ role: "builder", until: "2026-12-09T17:02:00.000Z" }], "builder"), "2026-12-09T17:02:00.000Z")
  const source = readFileSync(new URL("../../src/web/app/agents.tsx", import.meta.url), "utf8")
  assert.equal(source.includes("overrides.find"), false)
  assert.equal((source.match(/overrideUntil\(/g) ?? []).length, 2)
})
test("switchShownModel prefers the live override over the agent model", () => {
  const roles = [{ name: "builder", model: "anthropic/claude-sonnet-4-5" }]
  const overrides = [{ role: "builder", model: "openai/gpt-5" }]
  assert.equal(switchShownModel("builder", roles, overrides, "anthropic/claude-sonnet-4-5"), "openai/gpt-5")
  assert.equal(switchShownModel("builder", roles, [], "openai/gpt-5-codex"), "anthropic/claude-sonnet-4-5")
  assert.equal(switchShownModel("builder", [], [], "openai/gpt-5-codex"), "openai/gpt-5-codex")
})

test("bannerButtonPlan says Resume all when more than one role is suspended", () => {
  const many = bannerButtonPlan({ cause: "quota", role: "builder", cardId: "T-5", parked: false, roles: ["builder", "reviewer"] })
  assert.equal(many.ghost, "Resume all")
  const idle = bannerButtonPlan({ cause: "idle", role: "builder", cardId: "T-5", parked: false, roles: ["builder", "reviewer"] })
  assert.equal(idle.ghost, "Resume all")
  const parked = bannerButtonPlan({ cause: "idle", role: "builder", cardId: "T-5", parked: true, roles: ["builder", "reviewer"] })
  assert.equal(parked.primary, "Resume all")
  const one = bannerButtonPlan({ cause: "idle", role: "builder", cardId: "", parked: false, roles: ["builder"] })
  assert.equal(one.primary, "Resume builder")
})

test("bannerButtonPlan promotes Switch model when the provider is the cause", () => {
  for (const cause of ["quota", "auth", "provider_error", "model_unavailable"]) {
    const plan = bannerButtonPlan({ cause, role: "builder", cardId: "T-5", parked: false })
    assert.equal(plan.primary, "Switch model ▾")
    assert.equal(plan.secondary, null)
    assert.equal(plan.ghost, "Resume builder")
  }
  for (const cause of ["idle", "no_progress"]) {
    const plan = bannerButtonPlan({ cause, role: "reviewer", cardId: "T-5", parked: false })
    assert.equal(plan.primary, "Inspect T-5")
    assert.equal(plan.secondary, "Switch model ▾")
    assert.equal(plan.ghost, "Resume reviewer")
  }
  const parked = bannerButtonPlan({ cause: "idle", role: "builder", cardId: "T-5", parked: true })
  assert.equal(parked.primary, "Resume builder")
  assert.equal(parked.secondary, "Switch model ▾")
  assert.equal(parked.ghost, "Inspect T-5")
  for (const cause of ["idle", "no_progress"]) {
    const bare = bannerButtonPlan({ cause, role: "builder", cardId: "", parked: false })
    assert.equal(bare.primary, "Resume builder")
    assert.equal(bare.secondary, "Switch model ▾")
    assert.equal(bare.primary.startsWith("Inspect"), false)
    assert.equal(bare.ghost.startsWith("Inspect"), false)
  }
})

test("bannerLine2 leaves parked idle and no_progress to the parked note", () => {
  const idle = bannerLine2({ cause: "idle", role: "builder", model: "anthropic/claude-sonnet-4-5", cardId: "T-5" })
  assert.equal(idle?.text, "Last error: idle on claude-sonnet-4-5. Resuming now would run T-5 again.")
  assert.equal(idle?.addLink, false)
  assert.equal(bannerLine2({ cause: "idle", role: "builder", model: "anthropic/claude-sonnet-4-5", cardId: "T-5", parked: true }), null)
  assert.equal(bannerLine2({ cause: "no_progress", role: "builder", model: "anthropic/claude-sonnet-4-5", cardId: "T-5", parked: true }), null)
  const still = bannerLine2({ cause: "no_progress", role: "builder", model: "anthropic/claude-sonnet-4-5", cardId: "T-5", parked: false })
  assert.match(still?.text ?? "", /Resuming now would run T-5 again/)
  const quota = bannerLine2({ cause: "quota", role: "builder", provider: "anthropic", cardId: "T-5", parked: true, fallbackCount: 2, triedCount: 1 })
  assert.match(quota?.text ?? "", /1 of 2 fallbacks failed/)
})

test("collapsed other models are the first five of the usable-then-disabled list", () => {
  const catalog = ["a/1", "b/1", "c/1", "d/1", "e/1", "f/1", "paused/one", "paused/two"]
  const listed = buildSwitchList({
    role: "builder",
    current: "a/1",
    fallbacks: [],
    catalog,
    paused: [{ provider: "paused", until: "17:02" }],
  })
  const sorted = listed.rows.filter((row) => row.section === "other")
  assert.deepEqual(sorted.map((row) => row.model), ["b/1", "c/1", "d/1", "e/1", "f/1", "paused/one", "paused/two"])
  assert.equal(sorted.at(-1)?.disabled, true)
  const closed = collapsedOtherModels(sorted, false, false)
  assert.deepEqual(closed.map((row) => row.model), sorted.slice(0, 5).map((row) => row.model))
  assert.equal(closed.some((row) => row.disabled), false)
  assert.deepEqual(collapsedOtherModels(sorted, true, false).map((row) => row.model), sorted.map((row) => row.model))
  assert.deepEqual(collapsedOtherModels(sorted, false, true).map((row) => row.model), sorted.map((row) => row.model))
})

test("switch arrows move the model only while the filter combobox is focused", () => {
  assert.equal(switchArrowClaimsKey("ArrowDown", true), true)
  assert.equal(switchArrowClaimsKey("ArrowUp", true), true)
  assert.equal(switchArrowClaimsKey("ArrowDown", false), false)
  assert.equal(switchArrowClaimsKey("ArrowUp", false), false)
  assert.equal(switchArrowClaimsKey("Enter", true), false)
})

test("empty-state suggestions dedupe by model family", () => {
  const rules = [{ contains: "gpt", family: "openai" }, { contains: "gemini", family: "google" }]
  const chips = otherFamilySuggestions(
    ["azure/gpt-5", "openai/gpt-5-codex", "google/gemini-2.5-pro", "google/gemini-2.5-flash"],
    [],
    rules,
  )
  assert.deepEqual(chips, ["azure/gpt-5", "google/gemini-2.5-pro"])
  assert.deepEqual(otherFamilySuggestions(["openai/gpt-5", "google/gemini-2.5-pro"], ["openai/gpt-5"], rules), ["google/gemini-2.5-pro"])
})

test("fallbackYamlPreview renders the default chain and a role chain", () => {
  const yaml = fallbackYamlPreview({
    providers: ["openai/gpt-5-codex", "google/gemini-2.5-pro"],
    roles: { reviewer: ["google/gemini-2.5-pro", "anthropic/claude-opus-4-1"] },
  })
  assert.match(yaml, /^providers:\n {2}- openai\/gpt-5-codex\n {2}- google\/gemini-2\.5-pro\n/)
  assert.match(yaml, /roles:\n {2}reviewer:\n {4}providers:\n {6}- google\/gemini-2\.5-pro\n {6}- anthropic\/claude-opus-4-1\n/)
  const empty = fallbackYamlPreview({ providers: [] })
  assert.match(empty, /providers/)
  assert.equal(empty.includes("reviewer:"), false)
})

test("failed fallback counts stay hidden and a loaded zero still says none", () => {
  assert.equal(fallbackCountsForRows(null), null)
  assert.equal(fallbackCountsForRows({}), null)
  assert.deepEqual(fallbackCountsForRows({ builder: 0 }), { builder: 0 })
  const agents = readFileSync(new URL("../../src/web/app/agents.tsx", import.meta.url), "utf8")
  assert.equal(agents.includes("setCounts({})"), false)
  assert.match(agents, /fallbackCountsForRows/)
  assert.match(agents, /fallbackCountsFromSources/)
  assert.equal(agents.includes("next.builder = global.length"), false)
})

test("agents fallback counts hide when settings fails and still count chains when models fails", () => {
  const settings = {
    values: {
      providers: ["openai/gpt-5", "google/gemini-2.5-pro"],
      "roles.reviewer.providers": ["google/gemini-2.5-pro"],
    },
    models: { builder: { model: "anthropic/claude-sonnet-4-5" }, reviewer: {} },
  }
  assert.equal(fallbackCountsFromSources(null, { roles: { builder: { providers: ["openai/gpt-5"] } } }), null)
  assert.deepEqual(fallbackCountsFromSources(settings, null), { builder: 2, reviewer: 1 })
  assert.deepEqual(fallbackCountsForRows(fallbackCountsFromSources(settings, null)), { builder: 2, reviewer: 1 })
  assert.deepEqual(fallbackCountsFromSources(settings, {}), { builder: 2, reviewer: 1 })
  assert.equal(fallbackCountsFromSources({ values: { providers: ["openai/gpt-5", "google/gemini-2.5-pro"] } }, {}), null)
  assert.deepEqual(fallbackCountsFromSources(
    { values: { "roles.builder.model": "anthropic/claude-sonnet-4-5" }, models: {} },
    { roles: { reviewer: { providers: ["openai/gpt-5"] } } },
  ), { builder: 0, reviewer: 1 })
})

test("own-chain focus is the add field and default-chain focus is the disclosure", () => {
  assert.equal(roleAddFieldId("reviewer"), "fallback-add-reviewer")
  assert.equal(roleDisclosureId("reviewer"), "fallback-role-btn-reviewer")
  assert.notEqual(roleAddFieldId("builder"), "fallback-role-builder")
  const card = readFileSync(new URL("../../src/web/app/fallback/settings-card.tsx", import.meta.url), "utf8")
  assert.match(card, /roleAddFieldId\(role\.name\)/)
  assert.match(card, /roleDisclosureId\(role\.name\)/)
  assert.equal(card.includes("`fallback-role-${role.name}`)>"), false)
})

test("resume actions keep the full label on desktop and Resume when narrow", () => {
  assert.deepEqual(resumeButtonFaces("Resume builder"), { long: "Resume builder", short: "Resume" })
  assert.deepEqual(resumeButtonFaces("Resume all"), { long: "Resume all", short: "Resume" })
  assert.equal(resumeButtonFaces("Inspect T-5"), null)
  assert.equal(resumeButtonFaces("Switch model ▾"), null)
  const strip = readFileSync(new URL("../../src/web/app/stall/strip.tsx", import.meta.url), "utf8")
  assert.match(strip, /stall-long/)
  assert.match(strip, /stall-short/)
  const css = readFileSync(new URL("../../src/web/app/styles/stall.css", import.meta.url), "utf8")
  assert.match(css, /\.stall-short \{ display: none/)
  assert.match(css, /max-width: 479px\)[\s\S]*\.stall-long \{ display: none[\s\S]*\.stall-short \{ display: inline/)
})

test("a failed switch load keeps the dialog and names the error", () => {
  assert.equal(switchLoadAlert(true), "Couldn't load models.")
  assert.equal(switchLoadAlert(false), "")
  const pop = readFileSync(new URL("../../src/web/app/fallback/switch-popover.tsx", import.meta.url), "utf8")
  assert.equal(/if \(!snap\) return null/.test(pop), false)
  assert.match(pop, /switchLoadAlert\(true\)/)
})

function skip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

test("switch model, fallback settings, agents link, phone sheet and axe", { skip: skip(findChrome(), process.env), timeout: 180_000 }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const configPath = join(project.dir, ".board/config.yaml")
  writeFileSync(configPath, readFileSync(configPath, "utf8").replace(
    "roles:\n",
    "providers:\n  - azure/gpt-5\n  - google/gemini-2.5-pro\nroles:\n",
  ))
  const until = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString()
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")), () => now)
  const card = readyTask({ dir: project.dir, logPath: project.log, board, reopen: () => board }, "quota card")
  board.note("runner_stopped", {
    role: "builder", session: "ses-1", outcome: "failed", reason: "quota", record: card, model: "anthropic/claude-sonnet-4-5",
    cause: { kind: "quota", message: "quota" },
  })
  board.note("runner_suspended", {
    role: "builder", failures: 1, until, level: 1, reason: "quota",
    cause: { kind: "quota", message: "quota", provider: "anthropic" },
  })
  board.close()
  const bin = join(project.dir, "models-bin")
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' ${CATALOG.join(" ")}\n`, { mode: 0o755 })
  const previousBin = process.env.OPENBOARD_OPENCODE_BIN
  process.env.OPENBOARD_OPENCODE_BIN = bin
  let lock = acquireLock(join(project.dir, ".board", "log"))
  const { startWeb } = await import("../../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser, "fallback-ui")
  const axe = async (label: string) => {
    const violations = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.map((item) => item.id))`) as string[]
    assert.deepEqual(violations, [], `${label} ${violations?.join("; ")}`)
  }
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}` })
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    assert.equal(await page.until(`Boolean(document.querySelector("#stall"))`), true)
    await page.read(axeSource)
    await page.read(`localStorage.setItem("openboard-scheme", "dark"); document.documentElement.dataset.theme = "dark"; true`)
    const primary = await page.read(`(() => {
      const button = document.querySelector("#stall .stall-acts .btn-accent")
      return button ? button.textContent.trim() : ""
    })()`) as string
    assert.equal(primary, "Switch model ▾")
    const banner = await page.read('document.querySelector("#stall")?.innerText || ""') as string
    assert.match(banner, /builder has 2 fallbacks/)
    assert.doesNotMatch(banner, /every fallback failed|has no fallback models/)
    await page.read(`document.querySelector("#stall .stall-acts .btn-accent").click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector("[data-switch-model] [aria-disabled='true']"))`), true)
    await axe("desktop dark")
    await page.read(`localStorage.setItem("openboard-scheme", "light"); document.documentElement.dataset.theme = "light"; true`)
    await axe("desktop light")
    await page.read(`localStorage.setItem("openboard-scheme", "dark"); document.documentElement.dataset.theme = "dark"`)
    const pop = await page.read(`(() => {
      const dialog = document.querySelector("[data-switch-model]")
      const options = [...dialog.querySelectorAll("[role=option]")]
      const last = options.at(-1)
      return { disabled: last?.getAttribute("aria-disabled"), reason: last?.innerText || "", count: options.length, scope: [...dialog.querySelectorAll(".sw-scope small")].map((node) => (node.textContent || "").trim()) }
    })()`) as { disabled: string | null; reason: string; count: number; scope: string[] }
    assert.equal(pop.disabled, "true")
    assert.match(pop.reason, /paused/)
    assert.ok(pop.count > 1 && /^Then back to /.test(pop.scope[0] ?? "") && /Sets builder's model\./.test(pop.scope[1] ?? ""))
    const rows = await page.read(`(() => {
      const dialog = document.querySelector("[data-switch-model]")
      const options = [...dialog.querySelectorAll("[role=option]")]
      const azure = options.find((node) => /azure\\/gpt-5/.test(node.textContent || ""))
      return {
        enabledDisabled: options.filter((node) => node.getAttribute("aria-disabled") !== "true").some((node) => node.hasAttribute("aria-disabled")),
        azurePill: [...options].find((node) => node.querySelector(".pill") && /gpt-5(?!-codex)/.test(node.textContent || ""))?.querySelector(".pill")?.textContent?.trim() || "",
      }
    })()`) as { enabledDisabled: boolean; azurePill: string }
    assert.equal(rows.enabledDisabled, false)
    assert.equal(rows.azurePill, "openai")
    await page.read(`(() => {
      const dialog = document.querySelector("[data-switch-model]")
      const option = [...dialog.querySelectorAll("[role=option]")].find((node) => node.getAttribute("aria-disabled") !== "true" && /gpt-5-codex/.test(node.textContent || ""))
      option.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      const until = dialog.querySelector("input[value=until], input[type=radio][value=until]")
      if (until) until.click()
      return true
    })()`)
    assert.equal(await page.until(`(document.querySelector("[data-switch-submit]")?.textContent || "").replace(/\\s+/g, " ").trim() === "Resume builder on openai/gpt-5-codex"`), true)
    const popLabel = await page.read(`(() => {
      const submit = document.querySelector("[data-switch-submit]")
      const label = (submit?.textContent || "").replace(/\\s+/g, " ").trim()
      submit?.click()
      return label
    })()`) as string
    assert.equal(popLabel, "Resume builder on openai/gpt-5-codex")
    assert.equal(await page.read(`document.querySelector("#stall")?.innerText?.includes("Resumed on")`), false)
    lock.release()
    const { drainInbox } = await import("../../src/inbox.ts")
    const applied = Board.open(project.log, loadConfig(join(project.dir, ".board")), () => now)
    for (let i = 0; i < 120 && !(existsSync(join(project.dir, ".board/inbox")) && readdirSync(join(project.dir, ".board/inbox")).some((name) => name.endsWith(".json"))); i++) await new Promise((resolve) => setTimeout(resolve, 50)); await drainInbox(applied, join(project.dir, ".board"))
    assert.equal(await page.until(`document.querySelector("#stall")?.innerText?.includes("Resumed on")`), true)
    assert.equal(await page.read(`document.querySelector("#stall")?.innerText?.includes("Saved offline")`), false)
    const override = applied.events.find((event) => event.type === "runner_model_override")
    assert.equal(override?.data.role, "builder")
    assert.equal(override?.data.model, "openai/gpt-5-codex")
    assert.equal(typeof override?.data.until, "string")
    applied.note("runner_suspended", {
      role: "builder", failures: 1, until, level: 1, reason: "quota",
      cause: { kind: "quota", message: "quota", provider: "anthropic" },
    })
    applied.close()
    lock = acquireLock(join(project.dir, ".board", "log"))

    assert.equal(await page.until('Boolean(document.querySelector("#switch-model"))'), true)
    await page.read('document.querySelector("#switch-model").click(); true')
    assert.equal(await page.until('Boolean(document.querySelector("[data-switch-model]"))'), true)
    await page.read('location.hash = "#/settings"; true')
    assert.equal(await page.until('Boolean(document.querySelector("[data-fallback-settings]"))'), true)
    assert.equal(await page.read('!document.querySelector("[data-switch-model]")'), true)
    await page.read('location.hash = "#/"; true')
    assert.equal(await page.until('Boolean(document.querySelector("#stall .stall-acts .btn-accent"))'), true)
    await page.read(`location.hash = "#/settings"; true`)
    assert.equal(await page.until(`Boolean(document.querySelector("[data-fallback-settings]"))`), true)
    const settings = await page.read(`document.querySelector("[data-fallback-settings]")?.innerText || ""`) as string
    assert.match(settings, /Default chain/i)
    assert.match(settings, /\bgpt-5\b[\s\S]*azure\s*·\s*Primary/)
    const chainRow = await page.read(`(() => { const row = document.querySelector("[data-fallback-settings] [data-model='azure/gpt-5']"); return { ok: Boolean(row), pill: row?.querySelector(".pill")?.textContent?.trim() || "" } })()`) as { ok: boolean; pill: string }
    assert.deepEqual(chainRow, { ok: true, pill: "openai" })
    await page.read(`(() => {
      const card = document.querySelector("[data-fallback-settings]")
      const input = card.querySelector("input[name='add-model'], [data-fallback-add]")
      const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set
      proto.call(input, "openai/gpt-5")
      input.dispatchEvent(new Event("input", { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }))
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }))
      return true
    })()`)
    assert.equal(await page.until(`Boolean(document.querySelector("[data-fallback-settings] [role=option][aria-selected='true']"))`), true)
    await page.read(`document.querySelector("[data-fallback-settings] [data-fallback-add-btn]")?.click(); true`)
    assert.equal(await page.until(`(() => { const row = document.querySelector("[data-fallback-settings] [data-model='openai/gpt-5-codex']"); return Boolean(row) && /gpt-5-codex/.test(row.innerText || "") && /openai/.test(row.innerText || "") })()`), true)
    await page.read(`(() => {
      const card = document.querySelector("[data-fallback-settings]")
      const input = card.querySelector("input[name='add-model'], [data-fallback-add]")
      const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set
      proto.call(input, "openai/gpt-5")
      input.dispatchEvent(new Event("input", { bubbles: true }))
      return true
    })()`)
    assert.equal(await page.until(`document.querySelector("[data-fallback-settings] input[name='add-model']")?.value === "openai/gpt-5"`), true)
    await page.read(`document.querySelector("[data-fallback-settings] [data-fallback-add-btn]")?.click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector("[data-fallback-settings] [data-model='openai/gpt-5']"))`), true)
    const ends = await page.read(`(() => {
      const rows = [...document.querySelectorAll("[data-fallback-settings] .fb-chain .fb-row[data-model]")]
      const first = rows[0]
      const last = rows.at(-1)
      return {
        up: first?.querySelector("[aria-label$=' up']")?.disabled === true,
        down: last?.querySelector("[aria-label$=' down']")?.disabled === true,
        both: rows.every((row) => row.querySelector("[aria-label$=' up']") && row.querySelector("[aria-label$=' down']")),
      }
    })()`) as { up: boolean; down: boolean; both: boolean }
    assert.equal(ends.up, true)
    assert.equal(ends.down, true)
    assert.equal(ends.both, true)
    const before = await page.read(`[...document.querySelectorAll("[data-fallback-settings] [data-model]")].map((node) => node.getAttribute("data-model"))`) as string[]
    await page.read(`([...document.querySelectorAll("[data-fallback-settings] [aria-label^='Move '][aria-label$=' down']")].find((node) => !node.disabled))?.click(); true`)
    const after = await page.read(`[...document.querySelectorAll("[data-fallback-settings] [data-model]")].map((node) => node.getAttribute("data-model"))`) as string[]
    assert.notDeepEqual(after, before)
    await page.read(`([...document.querySelectorAll("[data-fallback-settings] [aria-label^='Move '][aria-label$=' up']")].find((node) => !node.disabled))?.click(); true`)
    const removed = before[0]
    await page.read(`document.querySelector("[data-fallback-settings] [aria-label^='Remove ']")?.click(); true`)
    const left = await page.read(`[...document.querySelectorAll("[data-fallback-settings] [data-model]")].map((node) => node.getAttribute("data-model"))`) as string[]
    assert.equal(left.includes(removed), false)
    await page.read(`(() => {
      const card = document.querySelector("[data-fallback-settings]")
      const role = [...card.querySelectorAll("button")].find((node) => /reviewer/i.test(node.textContent || "") && node.getAttribute("aria-expanded") !== null)
      role?.click()
      return true
    })()`)
    assert.equal(await page.until(`[...document.querySelectorAll("[data-fallback-settings] button")].some((node) => /Use own chain/.test(node.textContent || ""))`), true)
    await page.read(`(() => { [...document.querySelectorAll("[data-fallback-settings] button")].find((node) => /Use own chain/.test(node.textContent || ""))?.click(); return true })()`)
    assert.equal(await page.until(`document.activeElement?.id === "fallback-add-reviewer"`), true)
    const copied = await page.read(`[...document.querySelectorAll("[data-fallback-role='reviewer'] [data-model]")].map((node) => node.getAttribute("data-model"))`) as string[]
    assert.deepEqual(copied, left)
    await page.read(`(() => {
      const card = document.querySelector("[data-fallback-settings]")
      const input = card.querySelector("[data-fallback-role='reviewer'] input, [data-fallback-add]")
      const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set
      proto.call(input, "openai/gpt-5")
      input.dispatchEvent(new Event("input", { bubbles: true }))
      card.querySelector("[data-fallback-role='reviewer'] [data-fallback-add-btn]")?.click()
      return true
    })()`)
    const warning = await page.read(`document.querySelector("[data-fallback-settings]")?.innerText || ""`) as string
    assert.match(warning, /different family|Same family/)
    const preview = await page.read(`document.querySelector("[data-fallback-yaml]")?.textContent || ""`) as string
    assert.match(preview, /providers:/)
    assert.match(preview, /roles:/)
    await page.read(`(() => { [...document.querySelectorAll("[data-fallback-role='reviewer'] button")].find((node) => /Use default chain/.test(node.textContent || ""))?.click(); return true })()`)
    assert.equal(await page.until(`document.activeElement?.id === "fallback-role-btn-reviewer"`), true)

    await page.read(`location.hash = "#/agents"; true`)
    assert.equal(await page.until(`Boolean(document.querySelector("[data-fallback-link]"))`), true)
    const link = await page.read(`(() => { const node = document.querySelector("[data-fallback-link][href*='role=builder']"); let box = node && node.parentElement; while (box && box.tagName !== "BUTTON" && box.getAttribute("role") !== "link") box = box.parentElement; return { text: (node && node.textContent || "").trim(), href: node ? node.getAttribute("href") || "" : "", nested: Boolean(box) } })()`) as { text: string; href: string; nested: boolean }
    assert.equal(link.nested, false)
    assert.match(link.text, /^\+\d+ fallbacks ›$/)
    await page.read(`document.querySelector("[data-fallback-link]").click(); true`)
    assert.equal(await page.until(`(location.hash.includes("focus=fallbacks") && location.hash.includes("role=builder")) || (location.pathname.includes("/settings") && location.search.includes("focus=fallbacks") && location.search.includes("role=builder"))`), true)

    await page.read(`document.documentElement.dataset.nav = "old"; true`)
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/?reload=1#t=${web.token}` })
    assert.equal(await page.until(`document.documentElement.dataset.nav !== "old" && Boolean(document.querySelector("#stall .stall-fallback"))`), true)
    const resumeFace = await page.read(`(() => {
      const button = [...document.querySelectorAll("#stall .stall-acts button")].find((node) => node.querySelector(".stall-short"))
      if (!button) return null
      const long = button.querySelector(".stall-long")
      const short = button.querySelector(".stall-short")
      return { text: button.innerText.trim(), long: long ? getComputedStyle(long).display : "", short: short ? getComputedStyle(short).display : "" }
    })()`) as { text: string; long: string; short: string } | null
    assert.equal(resumeFace?.text, "Resume")
    assert.equal(resumeFace?.long, "none")
    assert.notEqual(resumeFace?.short, "none")
    const fallbackLine = await page.read(`(() => {
      const line = document.querySelector("#stall .stall-fallback")
      if (!line) return { found: false, display: "", text: "" }
      const others = [...document.querySelectorAll("#stall .stall-also:not(.stall-fallback)")].map((node) => getComputedStyle(node).display)
      const link = line.querySelector("a.fb-link")
      return { found: true, display: getComputedStyle(line).display, text: line.innerText || "", link: link ? getComputedStyle(link).display : "", others }
    })()`) as { found: boolean; display: string; text: string; link: string; others: string[] }
    assert.equal(fallbackLine.found, true)
    assert.notEqual(fallbackLine.display, "none")
    assert.match(fallbackLine.text, /fallback/)
    if (fallbackLine.link) assert.notEqual(fallbackLine.link, "none")
    assert.ok(fallbackLine.others.every((display) => display === "none"))
    await page.read(axeSource)
    await page.read(`document.querySelector("#stall .stall-acts .btn-accent").click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector("[data-switch-model][aria-modal='true'] [role=option]"))`), true)
    const targets = await page.read(`(() => {
      const sheet = document.querySelector("[data-switch-model]")
      const options = [...sheet.querySelectorAll("[role=option]")].map((node) => node.getBoundingClientRect().height)
      const rest = [...sheet.querySelectorAll("button, input")].map((node) => node.getBoundingClientRect().height)
      return { options, rest }
    })()`) as { options: number[]; rest: number[] }
    assert.ok(targets.options.length > 0 && targets.options.every((height) => height >= 48))
    assert.ok(targets.rest.length > 0 && targets.rest.every((height) => height >= 44))
    await axe("mobile 390")
    await page.read(`document.querySelector("#switch-model")?.click(); true`)
    assert.equal(await page.until(`!document.querySelector("[data-switch-model]")`), true)
    await page.read(`(() => {
      const orig = window.fetch.bind(window)
      window.fetch = (input, init) => {
        const url = String(input && input.url || input)
        if (url.includes("/api/settings")) return Promise.reject(new Error("down"))
        return orig(input, init)
      }
      document.querySelector("#switch-model").click()
      return true
    })()`)
    assert.equal(await page.until(`document.querySelector("#switch-model")?.getAttribute("aria-expanded") === "true" && Boolean(document.querySelector("[data-switch-model] [role=alert]"))`), true)
    const failedSwitch = await page.read(`(() => ({ filter: document.activeElement?.getAttribute("placeholder") || "", alert: document.querySelector("[data-switch-model] [role=alert]")?.textContent || "" }))()`) as { filter: string; alert: string }
    assert.match(failedSwitch.filter, /Filter/)
    assert.match(failedSwitch.alert, /Couldn't load models/)
  } finally {
    await page.close()
    await web.close()
    lock.release()
    if (previousBin === undefined) delete process.env.OPENBOARD_OPENCODE_BIN
    else process.env.OPENBOARD_OPENCODE_BIN = previousBin
  }
})
