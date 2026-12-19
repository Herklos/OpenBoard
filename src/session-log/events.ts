export const LOG_EVENT_TYPES = [
  "message.updated", "message.part.updated", "message.part.delta",
  "session.created", "session.idle", "session.error", "session.deleted", "session.status",
  "session.execution.started", "session.execution.succeeded", "session.execution.failed", "session.execution.interrupted", "session.execution.ended",
  "session.step.started", "session.step.ended", "session.step.failed",
  "session.text.started", "session.text.delta", "session.text.ended",
  "session.reasoning.started", "session.reasoning.delta", "session.reasoning.ended",
  "session.tool.input.started", "session.tool.called", "session.tool.progress", "session.tool.success", "session.tool.failed",
]

const CHILD_TERMINAL = new Set(["session.idle", "session.error", "session.deleted", "session.execution.ended", "session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"])

/** True when a subscribed event ends a child session and its log should be sealed. */
export function childSessionEnded(type: string | undefined, data?: { status?: unknown; state?: unknown }): boolean {
  if (!type || !LOG_EVENT_TYPES.includes(type)) return false
  if (type === "session.status") return data?.status === "idle" || data?.state === "idle"
  return CHILD_TERMINAL.has(type)
}

export function activityText(ev: { type?: string; data?: { info?: { role?: unknown; finish?: unknown; time?: { completed?: unknown }; parts?: unknown }; role?: unknown; part?: { type?: unknown; text?: unknown; role?: unknown }; text?: unknown; parts?: unknown; delta?: unknown } }): { body: string; final: boolean } | undefined {
  const data = ev?.data
  if (!data || typeof data !== "object") return
  const info = data.info
  const role = info?.role ?? data.role ?? data.part?.role
  if (role && role !== "assistant") return
  if (ev.type === "session.text.delta") {
    const body = typeof data.delta === "string" ? data.delta : ""
    return body ? { body, final: false } : undefined
  }
  if (ev.type === "session.text.ended") {
    const body = typeof data.text === "string" ? data.text : ""
    return body ? { body, final: true } : undefined
  }
  if (ev.type === "message.part.updated") {
    const part = data.part
    if (part?.type && part.type !== "text") return
    const body = typeof part?.text === "string" ? part.text : typeof data.text === "string" ? data.text : ""
    return body ? { body, final: false } : undefined
  }
  if (ev.type === "message.updated") {
    const parts = data.parts ?? info?.parts
    const body = Array.isArray(parts)
      ? parts.flatMap((part) => part?.type === "text" && typeof part.text === "string" ? [part.text] : []).join(" ")
      : ""
    const final = typeof info?.finish === "string" || typeof info?.time?.completed === "number"
    return final && body ? { body, final: true } : undefined
  }
}
