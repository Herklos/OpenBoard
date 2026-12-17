import { lstatSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { loadConfig } from "../config.ts"
import { Board } from "../store.ts"
import { attachmentsDir } from "./store.ts"

const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000

function referenced(boardDir: string): Set<string> | undefined {
  const log = join(boardDir, "log", "events.ndjson")
  try {
    const board = Board.openReadOnly(log, loadConfig(boardDir))
    try {
      const shas = new Set<string>()
      for (const event of board.events) if (event.type === "attachment_added" && typeof event.data.sha256 === "string") shas.add(event.data.sha256)
      return shas
    } finally { board.close() }
  } catch { return undefined }
}

export function orphanBlobs(root: string, now: Date): string[] {
  const boardDir = join(root, ".board")
  const dir = attachmentsDir(boardDir)
  let entries
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return [] }
  const shas = referenced(boardDir)
  const old = now.getTime()
  const paths: string[] = []
  for (const entry of entries) {
    if (entry.name === ".tmp" && entry.isDirectory()) {
      let tmp: string[]
      try { tmp = readdirSync(join(dir, ".tmp")) } catch { continue }
      for (const name of tmp) {
        const full = join(dir, ".tmp", name)
        let st
        try { st = lstatSync(full) } catch { continue }
        if (!st.isSymbolicLink() && st.isFile() && old - st.mtimeMs > HOUR) paths.push(join(".board", "attachments", ".tmp", name))
      }
      continue
    }
    if (!shas || !entry.isFile() || entry.isSymbolicLink()) continue
    const sha = entry.name.split(".")[0] ?? ""
    if (!/^[a-f0-9]{64}$/.test(sha) || shas.has(sha)) continue
    let st
    try { st = lstatSync(join(dir, entry.name)) } catch { continue }
    if (old - st.mtimeMs > DAY) paths.push(join(".board", "attachments", entry.name))
  }
  return paths
}
