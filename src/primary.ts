import type { ChatStore } from "./chat.ts"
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
      } catch {
        throw new BoardError("primary_failed", "The primary turn failed.")
      }
    })
    this.tail = result.catch(() => {})
    return result
  }
}
