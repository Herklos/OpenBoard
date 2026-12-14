// Runs conformance/*.json against a fresh board. No network, no writes outside a temp directory.
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { stringify } from "yaml"
import { loadConfig } from "../src/config.ts"
import { Board, stepLabel, type Actor, type BoardRecord } from "../src/store.ts"
import { OWNER_ONLY, OWNER_TOOLS, TOOLS, runTool, type ToolDef } from "../src/tools.ts"

type Expect = { ok: true; result?: Record<string, unknown> } | { error: string }
type Call = { as: { agent: string; session: string; model: string }; tool: string; input?: unknown; expect: Expect }
type Advance = { advance_minutes: number }
export type Step = Advance | Call
export type Scenario = {
  name: string
  description: string
  tags: string[]
  /** Optional approvals block written into the scenario board before the first step. */
  approvals?: unknown
  steps: Step[]
  final?: { count?: number; records: Record<string, Partial<{ status: string; phase: string; step: string; tags: string[]; reason: string }>> }
  /** Extra domain folders copied onto the fresh board, besides engineering and projects. */
  domains?: string[]
}
export type ScenarioResult = { name: string; ok: boolean; failure?: string }

const tools = new Map<string, ToolDef>([...TOOLS, ...OWNER_TOOLS].map((tool) => [tool.name, tool]))

function openBoard(now: () => Date, approvals?: unknown, extra: string[] = []): { dir: string; board: Board } {
  const dir = mkdtempSync(join(tmpdir(), "openboard-conf-"))
  mkdirSync(join(dir, "log"), { recursive: true })
  const boardDir = join(dir, "b")
  cpSync(new URL("../templates/board", import.meta.url).pathname, boardDir, { recursive: true })
  mkdirSync(join(boardDir, "domains"), { recursive: true })
  for (const domain of [...new Set(["engineering", "projects", "growth", "ops", ...extra])]) {
    const root = new URL(`../templates/domains/${domain}`, import.meta.url).pathname
    cpSync(join(root, "workflows"), join(boardDir, "workflows"), { recursive: true })
  }
  for (const domain of [...new Set(["engineering", "projects", ...extra])]) {
    const root = new URL(`../templates/domains/${domain}`, import.meta.url).pathname
    cpSync(join(root, "domain.yaml"), join(boardDir, "domains", `${domain}.yaml`))
  }
  if (approvals !== undefined) {
    const cfg = join(boardDir, "config.yaml")
    const text = readFileSync(cfg, "utf8")
    const pad = text.endsWith("\n") ? "" : "\n"
    writeFileSync(cfg, `${text}${pad}approvals:\n${stringify(approvals).replace(/^/gm, "  ")}`)
  }
  return { dir, board: Board.open(join(dir, "log", "events.ndjson"), loadConfig(boardDir), now) }
}

function isAdvance(step: Step): step is Advance {
  return Object.hasOwn(step, "advance_minutes")
}

/** `expected` matches `actual` when every key is present and matches the same way. Arrays and scalars compare equal. */
function subset(expected: unknown, actual: unknown): boolean {
  if (expected && typeof expected === "object" && !Array.isArray(expected)) {
    if (!actual || typeof actual !== "object" || Array.isArray(actual)) return false
    const got = actual as Record<string, unknown>
    return Object.entries(expected as Record<string, unknown>).every(([key, value]) => Object.hasOwn(got, key) && subset(value, got[key]))
  }
  return JSON.stringify(expected) === JSON.stringify(actual)
}

function observed(record: BoardRecord) {
  return {
    status: record.status,
    phase: record.run.phase,
    step: stepLabel(record.flow[record.run.pos]),
    tags: record.tags,
    reason: record.run.reason,
  }
}

/** One scenario, one temp board, then the temp directory is removed. */
export function runScenario(scenario: Scenario): ScenarioResult {
  let clock = Date.parse("2026-01-01T00:00:00Z")
  const { dir, board } = openBoard(() => new Date(clock), scenario.approvals, scenario.domains ?? [])
  const fail = (failure: string): ScenarioResult => ({ name: scenario.name, ok: false, failure })
  try {
    for (let i = 0; i < scenario.steps.length; i++) {
      const step = scenario.steps[i]!
      const where = `step ${i + 1}`
      if (isAdvance(step)) {
        clock += step.advance_minutes * 60_000
        continue
      }
      const def = tools.get(step.tool)
      if (!def) return fail(`${where}: unknown tool ${step.tool}`)
      const who: Actor = { session: step.as.session, model: step.as.model, agent: step.as.agent }
      let ok = false
      let error: string | undefined
      let text = ""
      // Same gate as src/plugin.ts: an owner-only tool never reaches the engine for another agent.
      if (OWNER_ONLY.has(step.tool) && step.as.agent !== "owner") {
        error = "owner_only"
      } else {
        try {
          const result = runTool(def, board, who, step.input)
          ok = result.ok
          text = result.text
          if (!result.ok) error = (JSON.parse(result.text) as { error?: string }).error
        } catch (e) {
          return fail(`${where}: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      if ("ok" in step.expect) {
        if (!ok) return fail(`${where}: ${step.tool} refused with ${error ?? "an error"}`)
        if (step.expect.result) {
          let parsed: unknown
          try { parsed = JSON.parse(text) } catch { return fail(`${where}: ${step.tool} result is not JSON`) }
          if (!subset(step.expect.result, parsed))
            return fail(`${where}: ${step.tool} result ${text} does not include ${JSON.stringify(step.expect.result)}`)
        }
      } else if (error !== step.expect.error) {
        return fail(`${where}: ${step.tool} expected error ${step.expect.error}, got ${ok ? "ok" : error ?? "an error"}`)
      }
    }
    if (scenario.final?.count !== undefined && board.records().length !== scenario.final.count)
      return fail(`final: ${board.records().length} records, expected ${scenario.final.count}`)
    for (const [id, want] of Object.entries(scenario.final?.records ?? {})) {
      let record: BoardRecord
      try { record = board.get(id) } catch { return fail(`final: record ${id} is missing`) }
      const got = observed(record)
      for (const key of Object.keys(want) as (keyof typeof want)[]) {
        const actual = got[key]
        const expected = want[key]
        if (JSON.stringify(actual) !== JSON.stringify(expected))
          return fail(`final: ${id}.${key} is ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`)
      }
    }
    return { name: scenario.name, ok: true }
  } finally {
    board.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Every `*.json` in `dir`, sorted by file name. */
export function runAll(dir: string): ScenarioResult[] {
  return readdirSync(dir).filter((name) => name.endsWith(".json")).sort()
    .map((name) => runScenario(JSON.parse(readFileSync(join(dir, name), "utf8")) as Scenario))
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (invoked) {
  const results = runAll(new URL(".", import.meta.url).pathname)
  let passed = 0
  for (const result of results) {
    if (result.ok) { passed++; console.log(`ok ${result.name}`) }
    else console.log(`FAIL ${result.name}: ${result.failure}`)
  }
  const failed = results.length - passed
  console.log(`${results.length} scenarios, ${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}
