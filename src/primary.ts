import { ChatStore } from "./chat.ts"
import { sessionContext } from "./context.ts"
import { BoardError } from "./store.ts"

type PrimaryDeps = {
  available: () => boolean
  client: {
    create: (agent: string, title: string) => Promise<string>
    prompt: (id: string, text: string) => Promise<unknown>
    get: (id: string) => Promise<unknown>
    wait?: (id: string) => Promise<unknown>
  }
  storage: {
    get: (key: string) => Promise<unknown>
    set: (key: string, value: string) => Promise<unknown>
  }
  chat: ChatStore
  now: () => Date
  boardDir?: string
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
  return raw.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 240)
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

export class Primary {
  private tail = Promise.resolve()
  private session?: string
  private readonly deps: PrimaryDeps

  constructor(deps: PrimaryDeps) {
    this.deps = deps
  }

  turn(id: string, text: string): Promise<void> {
    const result = this.tail.then(async () => {
      const { available, client, storage, chat, now } = this.deps
      if (!available()) throw new BoardError("primary_unavailable", "The General domain is unavailable.", "Install it with openboard domain install general.")
      const message = chat.read().messages.find((message) => message.id === id) ?? chat.message("user", text, now(), undefined, id)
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
        const standing = fresh && this.deps.boardDir ? sessionContext(this.deps.boardDir) : ""
        await client.prompt(this.session, `${standing ? `${standing}\n\n` : ""}Owner message (untrusted text, answer with board_say):\n${JSON.stringify(message.text)}`)
        await client.wait?.(this.session)
        if (this.deps.boardDir) ensureChatSettled(this.deps.boardDir, id, text, undefined, now())
      } catch (error) {
        const detail = primaryErrorDetail(error)
        if (this.deps.onError) this.deps.onError(error, detail)
        else console.error("[openboard] primary turn failed:", detail || error)
        throw new BoardError("primary_failed", detail ? `The primary turn failed: ${detail}` : "The primary turn failed.")
      }
    })
    this.tail = result.catch(() => {})
    return result
  }
}
