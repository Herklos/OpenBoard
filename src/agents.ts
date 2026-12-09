// The model an agent runs with, read from its .opencode/agents/<name>.md frontmatter.
// First-spike shortcut: the claim records the model the agent file declares. Spike test: read the live session's model instead.
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parse } from "yaml"

export function declaredModel(projectDir: string, agent: string): string | undefined {
  const p = join(projectDir, ".opencode", "agents", `${agent}.md`)
  if (!existsSync(p)) return undefined
  const m = /^---\n([\s\S]*?)\n---/.exec(readFileSync(p, "utf8"))
  const fm = m ? (parse(m[1]!) as { model?: string } | null) : null
  return fm?.model
}
