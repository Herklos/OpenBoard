export const SESSION_PART_LIMIT = 200
export const SESSION_PART_BYTES = 2048

export type SessionPart = { type: "tool" | "text"; name?: string; text: string }

function clipBytes(text: string, max: number): string {
  const buf = Buffer.from(text)
  if (buf.length <= max) return text
  let end = max
  while (end > 0 && (buf[end - 1]! & 0xc0) === 0x80) end--
  if (end > 0 && (buf[end - 1]! & 0xc0) === 0xc0) end--
  return buf.subarray(0, Math.max(0, end)).toString("utf8")
}

function partText(part: Record<string, unknown>): string {
  if (typeof part.text === "string") return part.text
  const state = part.state
  if (state && typeof state === "object") {
    const input = (state as { input?: unknown }).input
    if (typeof input === "string") return input
    if (input && typeof input === "object") return JSON.stringify(input)
  }
  return ""
}

/** Tool parts, plus text parts only when text is enabled. At most 200 parts, 2 KB each. */
export function sessionParts(input: unknown, opts: { showText: boolean }): SessionPart[] {
  const root = input && typeof input === "object" && !Array.isArray(input) && Array.isArray((input as { parts?: unknown }).parts)
    ? [(input as { parts: unknown[] })]
    : Array.isArray(input) ? input : []
  const out: SessionPart[] = []
  const push = (part: SessionPart) => {
    if (out.length >= SESSION_PART_LIMIT) return
    out.push({ ...part, text: clipBytes(part.text, SESSION_PART_BYTES) })
  }
  for (const message of root) {
    if (!message || typeof message !== "object") continue
    const bag = message as { parts?: unknown; content?: unknown; type?: unknown }
    const list = Array.isArray(bag.parts) ? bag.parts : Array.isArray(bag.content) ? bag.content : [message]
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue
      const part = raw as Record<string, unknown>
      if (part.type === "tool") {
        const name = typeof part.tool === "string" ? part.tool : typeof part.name === "string" ? part.name : "tool"
        push({ type: "tool", name, text: partText(part) })
      } else if (part.type === "text" && opts.showText && typeof part.text === "string") {
        push({ type: "text", text: part.text })
      }
      if (out.length >= SESSION_PART_LIMIT) return out
    }
  }
  return out
}
