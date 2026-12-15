import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

const seen = new Set<string>()

function newestSource(srcDir: string): number {
  let max = 0
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx") || entry.name === "app.css") {
        const mtime = statSync(path).mtimeMs
        if (mtime > max) max = mtime
      }
    }
  }
  walk(srcDir)
  return max
}

export function staleWarning(root: string): string | undefined {
  const srcDir = join(root, "src")
  if (!existsSync(srcDir)) return
  const cli = join(root, "dist", "cli.js")
  const cliTime = existsSync(cli) ? statSync(cli).mtimeMs : 0
  if (newestSource(srcDir) <= cliTime) return
  const built = cliTime ? new Date(cliTime).toISOString() : "unknown"
  return `warning: dist/ is older than src/ (built ${built}). Run: npm run build`
}

export function warnIfStale(root: string, err: { write: (chunk: string) => void }): void {
  if (seen.has(root)) return
  seen.add(root)
  const msg = staleWarning(root)
  if (msg) err.write(`${msg}\n`)
}

export function doctorBuild(root: string): { level: "ok" | "warn"; detail: string } {
  const warning = staleWarning(root)
  if (warning) return { level: "warn", detail: "dist/ older than src/ — npm run build" }
  let meta: { built_at?: unknown; git_head?: unknown; git_dirty?: unknown } = {}
  try { meta = JSON.parse(readFileSync(join(root, "dist", "BUILD.json"), "utf8")) } catch { /* missing stamp */ }
  if (meta.git_dirty === true) return { level: "warn", detail: "built from a dirty tree" }
  const cli = join(root, "dist", "cli.js")
  const when = typeof meta.built_at === "string" && meta.built_at ? meta.built_at.slice(0, 40) : existsSync(cli) ? statSync(cli).mtime.toISOString() : "unknown"
  const head = (typeof meta.git_head === "string" && meta.git_head ? meta.git_head : "unknown").slice(0, 12)
  return { level: "ok", detail: `built ${when}, ${head}` }
}
