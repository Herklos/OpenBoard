import { randomBytes } from "node:crypto"
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync } from "node:fs"
import { dirname, join } from "node:path"
import { actionFrom, isRecordId, sanitizeChat } from "./actions.ts"
import { pendingHash } from "./inbox.ts"
import { BoardError, stepLabel, type Board } from "./store.ts"

export type Message = {
  type: "message"
  id: string
  role: "user" | "assistant" | "system"
  text: string
  refs?: string[]
  at: string
}

export type Proposal = {
  id: string
  action: string
  domain: string | null
  kind: string | null
  title: string
  fields: Record<string, unknown>
  steps: string[]
  createdAt: string
  expiresAt: string
  targetHash?: string
}

type Resolution = { type: "resolution"; id: string; state: "Applied" | "Refused" | "Rejected"; reason?: string }

const idOf = () => randomBytes(8).toString("hex")
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)
const isTime = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value))
const isId = (value: unknown) => typeof value === "string" && /^[0-9a-f]{16}$/.test(value)
const clip = (text: string, maximum: number) => [...text].slice(0, maximum).join("")
const lineText = (value: unknown) => typeof value === "string" ? clip(sanitizeChat(value).replace(/[\n\t]/g, " ").trim(), 200) : ""
const invalid = (code = "invalid") => new BoardError(code, "Invalid chat tool input.")
const PROPOSALS_PER_TURN = 6

export class ChatStore {
  readonly session = "primary"
  readonly path: string

  constructor(boardDir: string) {
    this.path = join(boardDir, "chat", `${this.session}.ndjson`)
  }

  private append(row: Message | (Proposal & { type: "proposal" }) | Resolution) {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
    const fd = openSync(this.path, "a+", 0o600)
    try {
      const size = fstatSync(fd).size
      const end = Buffer.alloc(1)
      if (size) readSync(fd, end, 0, 1, size - 1)
      appendFileSync(fd, (size && end[0] !== 10 ? "!\n" : "") + JSON.stringify(row) + "\n")
    } finally { closeSync(fd) }
  }

  message(role: Message["role"], text: string, now: Date, refs?: unknown, id = idOf()): Message {
    if (typeof text !== "string") throw invalid()
    const ids = Array.isArray(refs) ? refs.filter(isRecordId).slice(0, 8) : []
    const message: Message = {
      type: "message", id, role, text: clip(sanitizeChat(text), role === "user" ? 2000 : 4000), at: now.toISOString(),
      ...(ids.length ? { refs: ids } : {}),
    }
    if (role === "user" && !message.text) throw invalid()
    this.append(message)
    return message
  }

  propose(board: Board, input: { action?: unknown; fields?: unknown; title?: unknown; steps?: unknown }, now: Date): Proposal {
    if (typeof input.action !== "string" || !isObject(input.fields) || Object.hasOwn(input.fields, "action")) throw invalid()
    if (Buffer.byteLength(JSON.stringify(input.fields)) > 4096) throw invalid("too_large")
    const title = lineText(input.title)
    const steps = Array.isArray(input.steps) ? input.steps.map(lineText) : []
    if (!title || steps.length < 1 || steps.length > PROPOSALS_PER_TURN || steps.some((step) => !step)) throw invalid()
    if (this.read().turnProposals >= PROPOSALS_PER_TURN)
      throw new BoardError("proposal_limit", "At most 6 changes per message.")
    const { action, fields } = input
    if (action === "answer") throw invalid()
    const targeted = ["approve", "reject", "requeue", "start"].includes(action)
    const record = targeted && typeof fields.id === "string" && fields.id.trim() ? board.get(fields.id.trim()) : undefined
    const targetHash = record && pendingHash(record)
    const seen = record && { phase: record.run.phase, step: stepLabel(record.flow[record.run.pos]) ?? "", pendingHash: targetHash }
    const validated = actionFrom({ ...fields, action, ...(action === "approve" || action === "reject" ? { seen } : {}) })
    if ("error" in validated) throw invalid(validated.error)
    const payload: Record<string, unknown> = { ...validated.args }
    if (validated.seen) payload.seen = validated.seen
    if (Buffer.byteLength(JSON.stringify(payload)) > 4096) throw invalid("too_large")
    const kind = record?.kind ?? (action === "file" ? String(payload.kind) : null)
    const domain = record?.domain ?? (typeof payload.domain === "string" ? payload.domain : kind ? Object.values(board.config.domains).find((candidate) => candidate.owns?.includes(kind))?.name ?? null : null)
    const proposal: Proposal = {
      id: idOf(), action, domain, kind, title, fields: payload, steps, createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 86_400_000).toISOString(),
      ...(targetHash ? { targetHash } : {}),
    }
    this.append({ type: "proposal", ...proposal })
    return proposal
  }

  resolve(id: string, state: Resolution["state"], reason?: string) {
    this.append({ type: "resolution", id, state, ...(reason ? { reason } : {}) })
  }

  read() {
    const messages: Message[] = []
    const proposals: Proposal[] = []
    const resolutions = new Map<string, Resolution>()
    let turnProposals = 0
    let contents: string
    try { contents = readFileSync(this.path, "utf8") }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      return { messages, proposals, resolutions, turnProposals }
    }
    const lines = contents.split("\n")
    lines.pop()
    for (const line of lines) {
      let row: unknown
      try { row = JSON.parse(line) } catch { continue }
      if (!isObject(row) || !isId(row.id)) continue
      if (row.type === "message" && (row.role === "user" || row.role === "assistant" || row.role === "system")
        && typeof row.text === "string" && row.text === sanitizeChat(row.text) && [...row.text].length <= (row.role === "user" ? 2000 : 4000)
        && (row.role !== "user" || row.text.length > 0) && isTime(row.at)
        && (row.refs === undefined || (Array.isArray(row.refs) && row.refs.length <= 8 && row.refs.every(isRecordId)))) {
        messages.push(row as Message)
        if (row.role === "user") turnProposals = 0
      } else if (row.type === "proposal" && (row.domain === null || typeof row.domain === "string") && (row.kind === null || typeof row.kind === "string")
        && typeof row.title === "string" && lineText(row.title) === row.title && row.title
        && Array.isArray(row.steps) && row.steps.length >= 1 && row.steps.length <= PROPOSALS_PER_TURN && row.steps.every((step) => step && lineText(step) === step)
        && isTime(row.createdAt) && isTime(row.expiresAt) && (row.targetHash === undefined || (typeof row.targetHash === "string" && /^[a-f0-9]{64}$/.test(row.targetHash)))
        && isObject(row.fields) && Buffer.byteLength(JSON.stringify(row.fields)) <= 4096 && row.action !== "answer" && !("error" in actionFrom({ ...row.fields, action: row.action }))) {
        const { type, ...proposal } = row
        proposals.push(proposal as Proposal)
        turnProposals++
      } else if (row.type === "resolution" && (row.state === "Applied" || row.state === "Refused" || row.state === "Rejected") && (row.reason === undefined || typeof row.reason === "string")) {
        resolutions.set(String(row.id), row as Resolution)
      }
    }
    return { messages, proposals, resolutions, turnProposals }
  }
}

export function refusesAnswer(store: ChatStore, id: string): boolean {
  let text = ""
  try { text = readFileSync(store.path, "utf8") } catch { return false }
  for (const line of text.split("\n")) {
    if (!line.includes(id)) continue
    try {
      const row = JSON.parse(line) as { type?: unknown; id?: unknown; action?: unknown }
      if (row.type === "proposal" && row.id === id && row.action === "answer") return true
    } catch { /* skip */ }
  }
  return false
}

export function targetChanged(board: Board, proposal: Proposal): boolean {
  if (!proposal.targetHash) return false
  try { return proposal.targetHash !== pendingHash(board.get(String(proposal.fields.id))) }
  catch (error) {
    if (error instanceof BoardError && error.code === "not_found") return true
    throw error
  }
}
