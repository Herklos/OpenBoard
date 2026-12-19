import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export function unified(path: string, before: string, after: string): string {
  if (before === after) return ""
  const dir = mkdtempSync(join(tmpdir(), "ob-settings-diff-"))
  const left = join(dir, "a")
  const right = join(dir, "b")
  writeFileSync(left, before)
  writeFileSync(right, after)
  try {
    const run = spawnSync("diff", ["-u", "--label", `a/${path}`, "--label", `b/${path}`, left, right], { encoding: "utf8" })
    return run.stdout ?? ""
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
