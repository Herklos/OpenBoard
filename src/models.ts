import { execFile, execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"

/** opencode lists one provider/model per line. Anything else means the catalog is unknown. */
export function parseModels(text: string): Set<string> | undefined {
  const ids = text.split("\n").map((line) => line.trim()).filter((line) => /^[^\s/]+\/\S+$/.test(line))
  return ids.length ? new Set(ids) : undefined
}

// Run outside the project: opencode loads project plugins, and a plugin can write to the board.
const options = (env: NodeJS.ProcessEnv) => ({ cwd: tmpdir(), timeout: 8000, killSignal: "SIGKILL" as const, env, encoding: "utf8" as const })

function catalogBin(bin: string): string {
  return !isAbsolute(bin) && (bin.includes("/") || bin.includes("\\")) ? resolve(bin) : bin
}

export function modelsOfferedSync(bin: string, env: NodeJS.ProcessEnv): Set<string> | undefined {
  try { return parseModels(execFileSync(catalogBin(bin), ["models"], { ...options(env), stdio: ["ignore", "pipe", "ignore"] })) } catch { return }
}

export function modelsOfferedFromEnv(env: NodeJS.ProcessEnv): Set<string> | undefined {
  return modelsOfferedSync(env.OPENBOARD_OPENCODE_BIN || "opencode", env)
}

export function modelsOffered(bin: string, env: NodeJS.ProcessEnv): Promise<Set<string> | undefined> {
  return new Promise((done) => execFile(catalogBin(bin), ["models"], options(env), (error, out) => done(error ? undefined : parseModels(out))))
}

export function modelProblem(model: string | undefined, offered: Set<string> | undefined): string | undefined {
  return model && offered && !offered.has(model) ? `${model} is not offered by opencode` : undefined
}

/** Drop // and block comments so a commented "provider" key is not a definition. */
export function jsoncCode(text: string): string {
  let out = ""
  let i = 0
  let quote = ""
  while (i < text.length) {
    const c = text[i]!
    const n = text[i + 1]
    if (quote) {
      out += c
      if (c === "\\") { out += n ?? ""; i += 2; continue }
      if (c === quote) quote = ""
      i++
      continue
    }
    if (c === '"' || c === "'") { quote = c; out += c; i++; continue }
    if (c === "/" && n === "/") { while (i < text.length && text[i] !== "\n") i++; continue }
    if (c === "/" && n === "*") { i += 2; while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++; i += 2; continue }
    out += c
    i++
  }
  return out
}

/** A project that adds its own providers has models the global catalog cannot list. */
export function projectDefinesProviders(root: string): boolean {
  return ["opencode.json", "opencode.jsonc", ".opencode/opencode.json", ".opencode/opencode.jsonc"].some((name) => {
    const file = join(root, name)
    try {
      if (!existsSync(file)) return false
      const value = JSON.parse(jsoncCode(readFileSync(file, "utf8")))
      return !!value && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, "provider")
    } catch { return false }
  })
}

export const modelFix = (role: string) => `set another model: in .opencode/agents/${role}.md, then run \`opencode reload\`; the role resumes by itself once the model changes`

/** One sentence per role whose model the installed opencode does not list. Empty when the catalog is unknown. */
export function missingModels(root: string, models: Record<string, string | undefined>, bin: string, env: NodeJS.ProcessEnv): string[] {
  if (projectDefinesProviders(root)) return []
  const offered = modelsOfferedSync(bin, env)
  return Object.entries(models).flatMap(([role, model]) => {
    const problem = modelProblem(model, offered)
    return problem ? [`role ${role}: ${problem}; ${modelFix(role)}`] : []
  })
}
