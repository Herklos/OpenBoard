import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { readAgentModels } from "../agent-models.ts"
import { familyOf, loadConfig, type Config } from "../config.ts"
import { overrideRows, pausedProviders } from "../fallback/bits.ts"
import { modelsOffered, modelsOfferedFromEnv } from "../models.ts"
import { readSettings } from "../settings.ts"
import { Board } from "../store.ts"

const CACHE_MS = 600_000
const catalogCache = new Map<string, { at: number; models: string[] | null }>()

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms)
    timer.unref?.()
    work.then((value) => { clearTimeout(timer); resolve(value) }, () => { clearTimeout(timer); resolve(undefined) })
  })
}

async function offeredModels(env: NodeJS.ProcessEnv): Promise<{ models: string[] | null; checkedAt: string }> {
  const bin = env.OPENBOARD_OPENCODE_BIN || "opencode"
  const now = Date.now()
  const hit = catalogCache.get(bin)
  if (hit && now - hit.at < CACHE_MS) return { models: hit.models, checkedAt: new Date(hit.at).toISOString() }
  const offered = await withTimeout(modelsOffered(bin, env), 8_000)
  const models = offered ? [...offered] : null
  const at = Date.now()
  catalogCache.set(bin, { at, models })
  return { models, checkedAt: new Date(at).toISOString() }
}

export function settingsPayload(root: string) {
  const templates = fileURLToPath(new URL("../../templates", import.meta.url))
  return readSettings(root, { templates, offered: modelsOfferedFromEnv(process.env) })
}

export async function modelsPayload(root: string, env: NodeJS.ProcessEnv, loadedConfig?: Config) {
  const boardDir = join(root, ".board")
  const config = loadedConfig ?? loadConfig(boardDir)
  const board = Board.openReadOnly(join(boardDir, "log", "events.ndjson"), config)
  try {
    const catalog = await offeredModels(env)
    const families: Record<string, string> = {}
    for (const model of catalog.models ?? []) families[model] = familyOf(model, config.families)
    const agentModels = readAgentModels(root, Object.keys(config.roles))
    const roles: Record<string, unknown> = {}
    for (const [name, role] of Object.entries(config.roles)) {
      const model = agentModels[name]
      roles[name] = {
        class: role.class,
        ...(role.description ? { description: role.description } : {}),
        ...(role.independent_of ? { independent_of: role.independent_of } : {}),
        ...(role.providers ? { providers: role.providers } : {}),
        ...(model ? { model, family: familyOf(model, config.families) } : {}),
      }
    }
    const nowMs = Date.now()
    return {
      models: catalog.models,
      families,
      familyRules: config.families.map((rule) => ({ contains: rule.contains, family: rule.family })),
      checkedAt: catalog.checkedAt,
      pausedProviders: pausedProviders(board.events, nowMs, board.runner.suspended),
      overrides: overrideRows(board.runner, nowMs),
      roles,
    }
  } finally { board.close() }
}
