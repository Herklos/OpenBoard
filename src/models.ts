import { execFile, execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** opencode lists one provider/model per line. Anything else means the catalog is unknown. */
export function parseModels(text: string): Set<string> | undefined {
  const ids = text.split("\n").map((line) => line.trim()).filter((line) => /^[^\s/]+\/\S+$/.test(line))
  return ids.length ? new Set(ids) : undefined
}

// Run outside the project: opencode loads project plugins, and a plugin can write to the board.
const options = (env: NodeJS.ProcessEnv) => ({ cwd: tmpdir(), timeout: 8000, killSignal: "SIGKILL" as const, env, encoding: "utf8" as const })

export function modelsOfferedSync(bin: string, env: NodeJS.ProcessEnv): Set<string> | undefined {
  try { return parseModels(execFileSync(bin, ["models"], { ...options(env), stdio: ["ignore", "pipe", "ignore"] })) } catch { return }
}

export function modelsOffered(bin: string, env: NodeJS.ProcessEnv): Promise<Set<string> | undefined> {
  return new Promise((resolve) => execFile(bin, ["models"], options(env), (error, out) => resolve(error ? undefined : parseModels(out))))
}

export function modelProblem(model: string | undefined, offered: Set<string> | undefined): string | undefined {
  return model && offered && !offered.has(model) ? `${model} is not offered by opencode` : undefined
}

/** A project that adds its own providers has models the global catalog cannot list. */
export function projectDefinesProviders(root: string): boolean {
  return ["opencode.json", "opencode.jsonc", ".opencode/opencode.json", ".opencode/opencode.jsonc"].some((name) => {
    const file = join(root, name)
    try { return existsSync(file) && /"provider"\s*:/.test(readFileSync(file, "utf8")) } catch { return false }
  })
}

export const modelFix = (role: string) => `set another model: in .opencode/agents/${role}.md (opencode models lists them)`

/** One sentence per role whose model the installed opencode does not list. Empty when the catalog is unknown. */
export function missingModels(root: string, models: Record<string, string | undefined>, bin: string, env: NodeJS.ProcessEnv): string[] {
  if (projectDefinesProviders(root)) return []
  const offered = modelsOfferedSync(bin, env)
  return Object.entries(models).flatMap(([role, model]) => {
    const problem = modelProblem(model, offered)
    return problem ? [`role ${role}: ${problem}; ${modelFix(role)}`] : []
  })
}
