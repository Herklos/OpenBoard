import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const LIMIT_FILES = 15
const LIMIT_SOURCE = 400
const LIMIT_TEST = 600
const SCOPES = ["src", "test", "scripts", "clients", "apps", "packages"]
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/
const SKIP_DIRS = new Set(["fixtures", "evidence", "node_modules", "dist", "spikes", ".expo"])
const SOURCE = /\.(tsx?|jsx?|mjs|cjs|css|sh)$/
const root = process.cwd()
const baselinePath = join(root, "scripts/size-baseline.json")
const write = process.argv.includes("--write-baseline")

const generated = (name) => name === "generated.ts" || name === "generated.js" || name.endsWith(".generated.ts") || name.endsWith(".generated.js")

const lineCount = (file) => {
  const text = readFileSync(file, "utf8")
  if (text.length === 0) return 0
  const parts = text.split("\n")
  return text.endsWith("\n") ? parts.length - 1 : parts.length
}

const scan = () => {
  const violations = {}
  const walk = (dir, rel) => {
    let count = 0
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (ent.isSymbolicLink()) continue
      const child = rel ? `${rel}/${ent.name}` : ent.name
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue
        walk(join(dir, ent.name), child)
        continue
      }
      if (!ent.isFile() || generated(ent.name)) continue
      count++
      if (!SOURCE.test(ent.name)) continue
      const lines = lineCount(join(dir, ent.name))
      const limit = TEST_FILE.test(ent.name) || child.startsWith("test/") ? LIMIT_TEST : LIMIT_SOURCE
      if (lines > limit) violations[child] = { lines }
    }
    if (rel && count > LIMIT_FILES) violations[rel] = { files: count }
  }
  for (const scope of SCOPES) {
    const dir = join(root, scope)
    if (existsSync(dir)) walk(dir, scope)
  }
  return violations
}

const keyOf = (entry) => (entry && typeof entry.lines === "number" ? "lines" : entry && typeof entry.files === "number" ? "files" : "")

const readBaseline = () => existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, "utf8")) : null

const fail = (lines) => {
  for (const line of lines) process.stderr.write(`check-size: ${line}\n`)
  process.exit(1)
}

const current = scan()
const baseline = readBaseline()

if (write) {
  if (!baseline) {
    const sorted = Object.fromEntries(Object.entries(current).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    writeFileSync(baselinePath, JSON.stringify(sorted, null, 2) + "\n")
    process.stdout.write(`check-size: wrote ${Object.keys(sorted).length} entries\n`)
    process.exit(0)
  }
  const problems = []
  const next = {}
  for (const [path, entry] of Object.entries(current)) {
    const key = keyOf(entry)
    const prev = baseline[path]
    if (!prev || keyOf(prev) !== key) problems.push(`--write-baseline refuses to add ${path}`)
    else if (entry[key] > prev[key]) problems.push(`--write-baseline refuses to raise ${path} from ${prev[key]} to ${entry[key]}`)
    else next[path] = { [key]: entry[key] }
  }
  if (problems.length) fail(problems)
  const sorted = Object.fromEntries(Object.entries(next).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
  writeFileSync(baselinePath, JSON.stringify(sorted, null, 2) + "\n")
  process.stdout.write(`check-size: wrote ${Object.keys(sorted).length} entries\n`)
  process.exit(0)
}

const problems = []
const allowed = baseline ?? {}
for (const [path, entry] of Object.entries(current)) {
  const key = keyOf(entry)
  const prev = allowed[path]
  if (!prev || keyOf(prev) !== key) problems.push(`${path} has ${entry[key]} ${key}, over the limit`)
  else if (entry[key] > prev[key]) problems.push(`${path} has ${entry[key]} ${key}, worse than the baseline ${prev[key]}`)
}
for (const path of Object.keys(allowed)) {
  const prev = allowed[path]
  const entry = current[path]
  const key = keyOf(prev)
  if (!entry || keyOf(entry) !== key) problems.push(`${path} is within the limit; remove it from scripts/size-baseline.json`)
}
if (problems.length) fail(problems.sort())
