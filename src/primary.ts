import { sanitizeProviderText } from "./cause.ts"
import { ChatStore } from "./chat.ts"
import { sessionContext } from "./context.ts"
import { BoardError } from "./store.ts"
import { replying } from "./web/app/orchestrator-model.ts"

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
    .replace(/(\b(?:api[_-]?key|token)\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s&,;]+)/gi, "$1[redacted]")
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
      try {
        const key = "primarySession"
        const stored = this.session ?? await storage.get(key).catch(() => undefined)
        let fresh = false
        if (typeof stored === "string" && await client.get(stored).catch(() => undefined)) this.session = stored
        else {
          fresh = true
          this.session = await client.create("primary", "OpenBoard primary")
          await storage.set(key, this.session).catch(() => {})
        }
        if (abort.signal.aborted || !replying(chat.read().messages)) {
          throw new BoardError("cancelled", "Cancelled by you.")
        }
        const standing = fresh && this.deps.boardDir ? sessionContext(this.deps.boardDir) : ""
        await client.prompt(this.session, `${standing ? `${standing}\n\n` : ""}Owner message (untrusted text, answer with board_say):\n${JSON.stringify(message.text)}`)
        await this.waitTurn(this.session, id, text, abort, timeoutMs)
        if (this.deps.boardDir) ensureChatSettled(this.deps.boardDir, id, text, undefined, now())
      } catch (error) {
        if (error instanceof BoardError && (error.code === "cancelled" || error.code === "primary_unavailable")) throw error
        if (error instanceof BoardError && error.code === "primary_failed" && /No reply after 10 minutes/.test(error.message)) throw error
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

  private async waitTurn(session: string, id: string, text: string, abort: AbortController, timeoutMs: number): Promise<void> {
    const { client, chat, now, boardDir } = this.deps
    if (!client.wait) return
    const signal = abort.signal
    const stop = async (code: "cancelled" | "primary_failed", message: string) => {
      if (!signal.aborted) abort.abort()
      try { await client.interrupt?.(session) } catch {}
      if (boardDir) ensureChatSettled(boardDir, id, text, message, now())
      throw new BoardError(code, message)
    }
    const waitP = client.wait(session).then(() => "done" as const, () => "done" as const)
    const abortP = new Promise<"cancel">((resolve) => {
      if (signal.aborted) resolve("cancel")
      else signal.addEventListener("abort", () => resolve("cancel"), { once: true })
    })
    const timeoutP = new Promise<"timeout">((resolve) => {
      const timer = setTimeout(() => resolve("timeout"), timeoutMs)
      timer.unref?.()
      signal.addEventListener("abort", () => clearTimeout(timer), { once: true })
    })
    const poll = async (): Promise<"cancel"> => {
      while (!signal.aborted) {
        try { await sleep(400, signal) } catch { return "cancel" }
        if (!replying(chat.read().messages)) return "cancel"
      }
      return "cancel"
    }
    const result = await Promise.race([waitP, abortP, timeoutP, poll()])
    if (result === "done") return
    if (result === "timeout") await stop("primary_failed", "No reply after 10 minutes")
    await stop("cancelled", "Cancelled by you.")
  }
}
