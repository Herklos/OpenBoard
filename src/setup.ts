import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { parse } from "yaml"
import { installedDomains } from "./domain.ts"
import { readLock } from "./lock.ts"
import type { Board } from "./store.ts"

export type SetupStep = { id: string; label: string; done: boolean }
export type SetupView = { steps: SetupStep[]; done: boolean; dismissed: boolean }

const STEPS: { id: string; label: string }[] = [
  { id: "domain", label: "install a domain" },
  { id: "focus", label: "set focus" },
  { id: "opencode", label: "connect opencode" },
  { id: "spec", label: "file the first spec" },
  { id: "runner", label: "start the runner" },
]

export function boardLayout(logPath: string): { root: string; boardDir: string; logDir: string } {
  const logDir = dirname(logPath)
  const boardDir = basename(logDir) === "log" ? dirname(logDir) : logDir
  const root = basename(boardDir) === ".board" ? dirname(boardDir) : boardDir
  return { root, boardDir, logDir }
}

function focusSet(boardDir: string): boolean {
  const path = join(boardDir, "context.yaml")
  if (!existsSync(path)) return false
  try {
    const doc = parse(readFileSync(path, "utf8")) as { focus?: unknown } | null
    return !!doc && typeof doc.focus === "string" && doc.focus.trim().length > 0
  } catch {
    return false
  }
}

function dismissed(boardDir: string): boolean {
  try {
    const saved = JSON.parse(readFileSync(join(boardDir, "state", "setup.json"), "utf8")) as { dismissed?: unknown }
    return saved?.dismissed === true
  } catch {
    return false
  }
}

export function setupView(board: Board): SetupView {
  const { root, boardDir, logDir } = boardLayout(board.logPath)
  const doneOf: Record<string, boolean> = {
    domain: installedDomains(root).some((domain) => domain.name !== "general"),
    focus: focusSet(boardDir),
    opencode: !!readLock(logDir) || board.events.some((event) => event.type === "server_started"),
    spec: board.records().some((record) => record.kind === "spec_row"),
    runner: board.events.some((event) => event.type === "runner_started"),
  }
  const steps = STEPS.map((step) => ({ ...step, done: doneOf[step.id] === true }))
  const done = steps.every((step) => step.done)
  return { steps, done, dismissed: dismissed(boardDir) }
}

export function setupStatusLine(view: SetupView): string | undefined {
  if (view.done || view.dismissed) return
  const next = view.steps.find((step) => !step.done)
  const count = view.steps.filter((step) => step.done).length
  return `Setup: ${count} of ${view.steps.length} done (next: ${next?.label ?? ""})`
}

export function dismissSetup(board: Board): void {
  const { boardDir } = boardLayout(board.logPath)
  const dir = join(boardDir, "state")
  mkdirSync(dir, { recursive: true })
  const tmp = join(dir, `.setup.json.${process.pid}.tmp`)
  writeFileSync(tmp, JSON.stringify({ dismissed: true }) + "\n")
  renameSync(tmp, join(dir, "setup.json"))
}
