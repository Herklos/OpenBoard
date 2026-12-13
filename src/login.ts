import { spawn } from "node:child_process"
import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { loadConfig } from "./config.ts"
import { readLock } from "./lock.ts"
import { Board } from "./store.ts"

export type LoginMarker = { provider: string; at: string }
const markerFile = (boardDir: string) => join(boardDir, "state", "login-refreshed.json")

function readRefreshes(boardDir: string): LoginMarker[] {
  try {
    const marker = JSON.parse(readFileSync(markerFile(boardDir), "utf8"))
    const list = Array.isArray(marker?.refreshes) ? marker.refreshes : [marker]
    return list.filter((item: LoginMarker) => typeof item?.provider === "string" && typeof item.at === "string")
  } catch { return [] }
}

function withLoginLock(boardDir: string, body: () => void): void {
  mkdirSync(join(boardDir, "state"), { recursive: true })
  const lock = `${markerFile(boardDir)}.lock`
  const deadline = Date.now() + 2000
  for (;;) {
    try {
      const fd = openSync(lock, "wx")
      try { body() }
      finally {
        closeSync(fd)
        try { unlinkSync(lock) } catch { /* released */ }
      }
      return
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e
      try { if (Date.now() - statSync(lock).mtimeMs > 5000) unlinkSync(lock) } catch { /* released */ }
      if (Date.now() > deadline) throw e
      const until = Date.now() + 2
      while (Date.now() < until) {}
    }
  }
}

export function writeLoginMarker(boardDir: string, provider: string, at = new Date()): void {
  withLoginLock(boardDir, () => {
    const refreshes = readRefreshes(boardDir).filter((item) => item.provider !== provider)
    refreshes.push({ provider, at: at.toISOString() })
    writeFileSync(markerFile(boardDir), JSON.stringify({ refreshes }))
  })
}

export function readLoginMarker(boardDir: string): LoginMarker | undefined {
  return readRefreshes(boardDir).at(-1)
}

export function loginRefreshedAt(boardDir: string, provider: string): string | undefined {
  return readRefreshes(boardDir).find((item) => item.provider === provider)?.at
}

const pausedOn = (boardDir: string, provider: string) => {
  const board = Board.openReadOnly(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir), undefined, false)
  return Object.entries(board.runner.suspended).filter(([, s]) => s.cause?.kind === "auth" && s.cause.provider === provider).map(([role]) => role)
}

export async function loginCommand(boardDir: string, provider: string | undefined, out: (s: string) => void, err: (s: string) => void): Promise<number> {
  if (!provider) { err("Usage: openboard login <provider>"); return 1 }
  const bin = process.env.OPENBOARD_OPENCODE_BIN || "opencode"
  const code = await new Promise<number>((resolve) => {
    const child = spawn(bin, ["auth", "login", provider], { stdio: "inherit" })
    child.once("error", (e) => { err(e.message); resolve(1) })
    child.once("exit", (c) => resolve(c ?? 1))
  })
  if (code !== 0) { err(`opencode auth login ${provider} did not finish; nothing changed.`); return code }
  const waiting = pausedOn(boardDir, provider)
  writeLoginMarker(boardDir, provider)
  if (!readLock(join(boardDir, "log"))) {
    out(`login saved for ${provider}. Start openboard up to resume${waiting.length ? ` ${waiting.join(", ")}` : ""}.`)
    return 0
  }
  out(`login saved for ${provider}; asking the running server to resume${waiting.length ? ` ${waiting.join(", ")}` : ""}…`)
  for (let i = 0; i < 40 && waiting.length; i++) {
    await new Promise((r) => setTimeout(r, 1000))
    if (!pausedOn(boardDir, provider).length) { out(`login refreshed: ${provider}, resumed ${waiting.join(", ")}`); return 0 }
  }
  if (waiting.length) out(`still paused: ${pausedOn(boardDir, provider).join(", ")}; the server checks every 30 s, or run openboard runner resume <role>.`)
  return 0
}
