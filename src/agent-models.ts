import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parse } from "yaml"

export function configuredAgentNames(roles: readonly string[]): string[] {
  return [...new Set([...roles, "primary"])]
}

export function referencedProviders(root: string, roles: readonly string[]): string[] {
  const providers: string[] = []
  for (const model of Object.values(readAgentModels(root, configuredAgentNames(roles)))) {
    const provider = model?.split("/")[0]
    if (provider && !providers.includes(provider)) providers.push(provider)
  }
  return providers
}

export function readAgentModels(root: string, roles: string[]): Record<string, string | undefined> {
  const models: Record<string, string | undefined> = {}
  for (const role of roles) {
    const file = join(root, ".opencode/agents", `${role}.md`)
    if (!existsSync(file)) { models[role] = undefined; continue }
    try {
      const front = /^---\n([\s\S]*?)\n---/.exec(readFileSync(file, "utf8"))
      const model = front ? parse(front[1]).model : undefined
      models[role] = typeof model === "string" && model.includes("/") ? model : undefined
    } catch { models[role] = undefined }
  }
  return models
}
