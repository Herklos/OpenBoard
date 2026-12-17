import { lstatSync, realpathSync, statSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { Board, BoardError, type Actor } from "../store.ts"
import type { ToolDef } from "../tools.ts"
import { applyAttach, sanitiseName } from "./apply.ts"
import { attachmentsOf } from "./fold.ts"
import { putFile } from "./store.ts"

const PURPOSES = new Set(["input", "output", "evidence"])
const AGENT_FILES = 6
const DENY = new Set([".git", ".board", ".opencode", "node_modules"])

function fail(code: string, message: string, next: string): never {
  throw new BoardError(code, message, next)
}

function secret(name: string): boolean {
  return /^\.env/.test(name) || name.endsWith(".pem") || name.endsWith(".key") || name.startsWith("id_rsa") || name.startsWith("id_ed25519")
}

function realFile(root: string, input: string): string {
  let realRoot: string
  try { realRoot = realpathSync(root) } catch { fail("outside", "The session root is not a directory.", "Pass a file inside your session tree.") }
  const abs = resolve(root, input)
  const parts = abs.split(sep).filter(Boolean)
  let cur = abs.startsWith(sep) ? sep : ""
  for (const part of parts) {
    cur = join(cur, part)
    try {
      if (lstatSync(cur).isSymbolicLink()) fail("symlink", "A symlink cannot be attached.", "Pass a real file. A symlink is refused.")
    } catch (error) {
      if (error instanceof BoardError) throw error
      if ((error as NodeJS.ErrnoException).code === "ENOENT") fail("not_found", `No such file ${input}.`, "Pass a file that exists in your session tree.")
      throw error
    }
  }
  if (!statSync(abs).isFile()) fail("not_found", `No such file ${input}.`, "Pass a regular file.")
  const rel = relative(realRoot, realpathSync(abs))
  if (rel === "" || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) fail("outside", "That file is outside the session tree.", "Pass a file inside your session tree.")
  if (rel.split(sep).some((part) => DENY.has(part))) fail("protected_path", "That directory cannot be attached.", "Pass a file from your work tree.")
  if (secret(basename(abs))) fail("secret_name", "That file looks like a secret.", "Do not attach secrets. Pass a different file.")
  return abs
}

function roleFor(board: Board, who: Actor, id: string): string {
  const record = board.get(id)
  const holds = board.heldBy(who.session) === id
  const filed = board.history(id).entries.find((entry) => entry.event === "filed")?.by?.role
  if (!holds && filed !== who.agent && who.agent !== "owner")
    fail("not_yours", "You do not hold this record.", "Claim the record, or attach a file only to a record your role filed.")
  if (holds) return record.run.lease?.role || who.agent || "owner"
  return filed === who.agent && filed ? filed : "owner"
}

function readInput(input: unknown): { id: string; path: string; purpose: string; note?: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("schema_invalid", "board_attach needs an object.", "Pass id, path and purpose.")
  const body = input as Record<string, unknown>
  for (const key of Object.keys(body)) {
    if (key !== "id" && key !== "path" && key !== "purpose" && key !== "note") fail("schema_invalid", `board_attach has unknown field ${key}.`, "Use only id, path, purpose and note.")
  }
  if (typeof body.id !== "string" || typeof body.path !== "string" || !body.path) fail("schema_invalid", "board_attach needs id and path.", "Pass id, path and purpose.")
  if (typeof body.purpose !== "string" || !PURPOSES.has(body.purpose)) fail("invalid_purpose", "purpose must be input, output or evidence.", "Pass purpose input, output or evidence.")
  if (body.note !== undefined && (typeof body.note !== "string" || body.note.length > 200)) fail("invalid_note", "note is at most 200 characters.", "Shorten the note.")
  return { id: body.id, path: body.path, purpose: body.purpose, ...(typeof body.note === "string" ? { note: body.note } : {}) }
}

export const boardAttach: ToolDef = {
  name: "board_attach",
  description: "Attach a file from your session tree to a record you hold or that your role filed.",
  input: {
    type: "object",
    additionalProperties: false,
    required: ["id", "path", "purpose"],
    properties: {
      id: { type: "string", description: "Record id" },
      path: { type: "string", description: "Absolute path, or a path relative to the session root" },
      purpose: { type: "string", enum: ["input", "output", "evidence"] },
      note: { type: "string", maxLength: 200 },
    },
  },
  run: (board, who, input) => {
    const args = readInput(input)
    const role = roleFor(board, who, args.id)
    const root = who.root || dirname(dirname(dirname(board.logPath)))
    const path = realFile(root, args.path)
    let stored: ReturnType<typeof putFile>
    try { stored = putFile(dirname(dirname(board.logPath)), path) } catch (error) {
      if (error instanceof BoardError && !error.next) {
        const next = error.code === "empty" ? "Attach a non-empty file." : error.code === "too_large" ? "Attach a file of at most 10 MiB." : "Pass a file that can be stored."
        throw new BoardError(error.code, error.message, next)
      }
      throw error
    }
    const boardDir = dirname(dirname(board.logPath))
    const current = attachmentsOf(board.events, args.id)
    if (!current.some((row) => row.sha256 === stored.sha256) && current.filter((row) => row.role).length >= AGENT_FILES)
      fail("agent_attachment_limit", "Agents can attach at most 6 files on a record.", "The owner can still attach a file.")
    applyAttach(board, boardDir, args.id, [{ sha256: stored.sha256, name: sanitiseName(basename(path)) }], {
      purpose: args.purpose, role, session: who.session, model: who.model ?? "", ...(args.note ? { note: args.note } : {}),
    })
    const rows = attachmentsOf(board.events, args.id)
    const row = rows.find((item) => item.sha256 === stored.sha256)!
    return { id: args.id, attached: { name: row.name, type: row.type, bytes: row.bytes, sha256: row.sha256, purpose: row.purpose ?? args.purpose }, count: rows.length }
  },
}
