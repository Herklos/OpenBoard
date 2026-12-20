import type { BoardLiveEvent, SessionLogLine, SseFrame } from "../contract/types.ts"

type Acc = { id?: string; event?: string; data: string[]; retry?: number }

export function createSseParser() {
  const decoder = new TextDecoder()
  let buffer = ""
  let acc: Acc = { data: [] }

  const dispatch = (): SseFrame | null => {
    const frame: SseFrame = {}
    if (acc.id !== undefined) frame.id = acc.id
    if (acc.event !== undefined) frame.event = acc.event
    if (acc.data.length) frame.data = acc.data.join("\n")
    if (acc.retry !== undefined) frame.retry = acc.retry
    acc = { data: [] }
    return frame.id !== undefined || frame.event !== undefined || frame.data !== undefined || frame.retry !== undefined ? frame : null
  }

  const field = (line: string) => {
    if (line.startsWith(":")) return
    const colon = line.indexOf(":")
    const name = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? "" : line.slice(colon + 1)
    if (value.startsWith(" ")) value = value.slice(1)
    if (name === "data") acc.data.push(value)
    else if (name === "event") acc.event = value
    else if (name === "id") acc.id = value
    else if (name === "retry" && /^\d+$/.test(value)) acc.retry = Number(value)
  }

  return {
    push(chunk: string | Uint8Array): SseFrame[] {
      buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true })
      const frames: SseFrame[] = []
      while (buffer.length) {
        const nl = buffer.indexOf("\n")
        const cr = buffer.indexOf("\r")
        if (nl === -1 && cr === -1) break
        const cut = nl === -1 ? cr : cr === -1 ? nl : Math.min(nl, cr)
        if (buffer.charCodeAt(cut) === 13 && cut + 1 === buffer.length) break
        const line = buffer.slice(0, cut)
        const width = buffer.startsWith("\r\n", cut) ? 2 : 1
        buffer = buffer.slice(cut + width)
        if (line === "") {
          const frame = dispatch()
          if (frame) frames.push(frame)
        } else field(line)
      }
      return frames
    },
  }
}

function record(data: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(data) as unknown
    if (!value || typeof value !== "object" || Array.isArray(value)) return null
    return value as Record<string, unknown>
  } catch {
    return null
  }
}

export function decodeBoardEvent(frame: SseFrame): BoardLiveEvent | null {
  if (!frame.event || frame.data === undefined) return null
  const body = record(frame.data)
  if (!body) return null
  if (frame.event === "hello" || frame.event === "reset") {
    return typeof body.seq === "number" ? { type: frame.event, seq: body.seq } : null
  }
  if (frame.event === "changed") {
    if (typeof body.seq !== "number" || !Array.isArray(body.ids) || !Array.isArray(body.views) || typeof body.journal !== "string") return null
    return {
      type: "changed",
      seq: body.seq,
      ids: body.ids as string[],
      views: body.views as string[],
      journal: body.journal,
      ...(typeof body.chat === "boolean" ? { chat: body.chat } : {}),
    }
  }
  if (frame.event === "inbox") return { type: "inbox", payload: body }
  if (frame.event === "activity") return { type: "activity", payload: body }
  if (frame.event === "event") return { type: "event", event: body }
  if (frame.event === "error") return typeof body.error === "string" ? { type: "error", error: body.error } : null
  if (frame.event === "log") {
    if (typeof body.session !== "string" || typeof body.from !== "number" || typeof body.next !== "number" || !Array.isArray(body.lines)) return null
    return {
      type: "log",
      session: body.session,
      from: body.from,
      next: body.next,
      lines: body.lines as SessionLogLine[],
      ...(typeof body.gen === "string" ? { gen: body.gen } : {}),
    }
  }
  return null
}
