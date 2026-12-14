import { cpSync, readdirSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const repo = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), ".."))
const from = join(repo, "templates/domains/engineering/skills")
const to = join(repo, ".opencode/skills")
for (const name of readdirSync(from, { withFileTypes: true })) {
  if (!name.isDirectory()) continue
  cpSync(join(from, name.name), join(to, name.name), { recursive: true })
}
