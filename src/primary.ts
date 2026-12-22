import { sanitizeProviderText } from "./cause.ts"
import { ChatStore } from "./chat.ts"
import { sessionContext } from "./context.ts"
import { BoardError } from "./store.ts"

export const PRIMARY_TURN_MS = 600_000

type PrimaryDeps = {
  available: () => boolean
  client: {
    create: (agent: string, title: string) => Promise<string>
    prompt: (id: string, text: string) => Promise<unknown>
    get: (id: string) => Promise<unknown>
    wait?: (id: string) => Promise<unknown>
    interrupt?: (id: string) => Promise<unknown>
  }
  storage: {
    get: (key: string) => Promise<unknown>
    set: (key: string, value: string) => Promise<unknown>
  }
  chat: ChatStore
  now: () => Date
  boardDir?: string
  turnTimeoutMs?: number
  onError?: (error: unknown, detail: string) => void
}

export function primaryErrorDetail(error: unknown): string {
  let raw = ""
  if (error instanceof Error) raw = error.message
  else if (error && typeof error === "object") {
    const obj = error as { message?: unknown; error?: { message?: unknown } }
    if (typeof obj.error?.message === "string") raw = obj.error.message
    else if (typeof obj.message === "string") raw = obj.message
  } else if (typeof error === "string") raw = error
  return sanitizeProviderText(raw, 240)
    .replace(/(\b(?:api[_-]?key|token)\b["']?\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s&,;}"']+)/gi, "$1[redacted]")
}

export function ensureChatSettled(boardDir: string, id: string, text: string, failure?: string, now = new Date()): void {
  const chat = new ChatStore(boardDir)
  let messages = chat.read().messages
  let index = messages.findIndex((m) => m.id === id)
  if (index < 0 && text.trim()) {
    chat.message("user", text, now, undefined, id)
    messages = chat.read().messages
    index = messages.findIndex((m) => m.id === id)
  }
  if (index < 0) return
  if (messages.slice(index + 1).some((m) => m.role === "assistant" || m.role === "system")) return
  chat.message("system", failure?.trim() || "No reply was returned by the orchestrator.", now)
}

/** Settles an existing user turn only; does not invent a missing user row. */
export function settleExistingChat(boardDir: string, id: string, failure: string, now = new Date()): boolean {
  const chat = new ChatStore(boardDir)
  const messages = chat.read().messages
  const index = messages.findIndex((m) => m.id === id && m.role === "user")
  if (index < 0) return false
  if (messages.slice(index + 1).some((m) => m.role === "assistant" || m.role === "system")) return true
  chat.message("system", failure, now)
  return true
}

function sleep(ms: number, signal: AbortSignal): Promise<"tick"> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(Object.assign(new Error("aborted"), { name: "AbortError" }))
      return
    }
    const timer = setTimeout(() => resolve("tick"), ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(Object.assign(new Error("aborted"), { name: "AbortError" }))
    }
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

function turnSettled(messages: { id?: string; role: string }[], id: string): "assistant" | "system" | undefined {
  const index = messages.findIndex((m) => m.id === id)
  if (index < 0) return
  for (const message of messages.slice(index + 1)) {
    if (message.role === "assistant") return "assistant"
    if (message.role === "system") return "system"
  }
}

export class Primary {
  private tail = Promise.resolve()
  private session?: string
  private readonly deps: PrimaryDeps
  private current?: { id: string; text: string; abort: AbortController }

  constructor(deps: PrimaryDeps) {
    this.deps = deps
  }

  cancel(id?: string): boolean {
    if (!this.current) return false
    if (id && this.current.id !== id) return false
    if (this.deps.boardDir) ensureChatSettled(this.deps.boardDir, this.current.id, this.current.text, "Cancelled by you.", this.deps.now())
    this.current.abort.abort()
    return true
  }

  turn(id: string, text: string): Promise<void> {
    const result = this.tail.then(async () => {
      const { available, client, storage, chat, now } = this.deps
      if (!available()) throw new BoardError("primary_unavailable", "The General domain is unavailable.", "Install it with openboard domain install general.")
      const message = chat.read().messages.find((message) => message.id === id) ?? chat.message("user", text, now(), undefined, id)
      const abort = new AbortController()
      this.current = { id, text, abort }
      const timeoutMs = this.deps.turnTimeoutMs ?? PRIMARY_TURN_MS
      let session = this.session
      try {
        await this.awaitTurn(() => session, id, text, abort, timeoutMs, (async () => {
          const key = "primarySession"
          const stored = session ?? await storage.get(key).catch(() => undefined)
          let fresh = false
          if (typeof stored === "string" && await client.get(stored).catch(() => undefined)) {
            if (abort.signal.aborted) throw new BoardError("cancelled", "Cancelled by you.")
            session = stored
            this.session = stored
          } else {
            fresh = true
            const created = await client.create("primary", "OpenBoard primary")
            if (abort.signal.aborted) throw new BoardError("cancelled", "Cancelled by you.")
            session = created
            this.session = created
            await storage.set(key, created).catch(() => {})
          }
          if (abort.signal.aborted || turnSettled(chat.read().messages, id) === "system") {
            throw new BoardError("cancelled", "Cancelled by you.")
          }
          const standing = fresh && this.deps.boardDir ? sessionContext(this.deps.boardDir) : ""
          const promptText = `${standing ? `${standing}\n\n` : ""}Owner message (untrusted text, answer with board_say):\n${JSON.stringify(message.text)}`
          await client.prompt(session!, promptText)
          if (!client.wait) return
          try { await client.wait(session!) }
          catch { throw new BoardError("primary_failed", "No reply was returned by the orchestrator.") }
        })())
        if (this.deps.boardDir) {
          ensureChatSettled(this.deps.boardDir, id, text, undefined, now())
          if (turnSettled(chat.read().messages, id) !== "assistant") {
            throw new BoardError("primary_failed", "No reply was returned by the orchestrator.")
          }
        }
      } catch (error) {
        if (error instanceof BoardError && (error.code === "cancelled" || error.code === "primary_unavailable" || error.code === "primary_failed")) throw error
        const detail = primaryErrorDetail(error)
        if (this.deps.onError) this.deps.onError(error, detail)
        else console.error("[openboard] primary turn failed:", detail || error)
        throw new BoardError("primary_failed", detail ? `The primary turn failed: ${detail}` : "The primary turn failed.")
      } finally {
        if (this.current?.abort === abort) this.current = undefined
      }
    })
    this.tail = result.catch(() => {})
    return result
  }

  private async awaitTurn(sessionOf: () => string | undefined, id: string, text: string, abort: AbortController, timeoutMs: number, work: Promise<void>): Promise<void> {
    const { client, chat, now, boardDir } = this.deps
    const signal = abort.signal
    const workP = work.then(() => "done" as const)
    const stop = (code: "cancelled" | "primary_failed", message: string): never => {
      if (!signal.aborted) abort.abort()
      void workP.catch(() => {})
      if (boardDir) ensureChatSettled(boardDir, id, text, message, now())
      const session = sessionOf()
      if (session) void Promise.resolve(client.interrupt?.(session)).catch(() => {})
      throw new BoardError(code, message)
    }
    const finish = (kind: "done" | "assistant") => {
      if (!signal.aborted) abort.abort()
      void workP.catch(() => {})
      if (kind === "assistant") {
        const session = sessionOf()
        if (session) void Promise.resolve(client.interrupt?.(session)).catch(() => {})
      }
    }
    const abortP = new Promise<"cancel">((resolve) => {
      if (signal.aborted) resolve("cancel")
      else signal.addEventListener("abort", () => resolve("cancel"), { once: true })
    })
    const timeoutP = new Promise<"timeout">((resolve) => {
      const timer = setTimeout(() => resolve("timeout"), timeoutMs)
      timer.unref?.()
      signal.addEventListener("abort", () => clearTimeout(timer), { once: true })
    })
    const poll = async (): Promise<"cancel" | "assistant"> => {
      while (!signal.aborted) {
        try { await sleep(400, signal) } catch { return "cancel" }
        const settled = turnSettled(chat.read().messages, id)
        if (settled === "system") return "cancel"
        if (settled === "assistant") return "assistant"
      }
      return "cancel"
    }
    let result: "done" | "cancel" | "timeout" | "assistant"
    try {
      result = await Promise.race([workP, abortP, timeoutP, poll()])
    } catch (error) {
      const settled = turnSettled(chat.read().messages, id)
      if (settled === "assistant") { finish("assistant"); return }
      const cancelled = signal.aborted || settled === "system"
      if (!signal.aborted) abort.abort()
      if (cancelled) stop("cancelled", "Cancelled by you.")
      throw error
    }
    const settled = turnSettled(chat.read().messages, id)
    if (settled === "assistant") { finish(result === "done" ? "done" : "assistant"); return }
    if (signal.aborted || settled === "system") stop("cancelled", "Cancelled by you.")
    if (result === "done") { finish("done"); return }
    if (result === "timeout") stop("primary_failed", "No reply after 10 minutes")
    stop("cancelled", "Cancelled by you.")
  }
}
