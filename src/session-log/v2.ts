import type { SessionLife } from "./life.ts"

type Data = Record<string, unknown>

export type V2Host = {
  owns(id: string): boolean
  adopt(parent: string, child: string): void
  now(): string
  life(id: string, patch: SessionLife): void
  role(id: string, messageId: string): void
  part(id: string, part: Record<string, unknown>): void
  tool(id: string, part: Record<string, unknown>): void
  step(id: string, part: Record<string, unknown>): void
  finishMessage(id: string, messageId: string): void
  finishSession(id: string): void
  seal(id: string): void
  arm(id: string): void
}

const names = new Map<string, Map<string, string>>()
const reasoningAt = new Map<string, number>()

const forget = (id: string) => {
  if (!id) return
  names.delete(id)
  const prefix = `${id}\0`
  for (const key of reasoningAt.keys()) if (key.startsWith(prefix)) reasoningAt.delete(key)
}

const statusIdle = (data: Data): boolean => {
  const status = data.status
  if (status === "idle" || data.state === "idle") return true
  return !!status && typeof status === "object" && (status as { type?: unknown }).type === "idle"
}
const idle = (type: string, data: Data): boolean => type === "session.idle" || (type === "session.status" && statusIdle(data))
const terminal = (type: string): boolean => type === "session.error" || type === "session.deleted" || type === "session.execution.ended"

const bag = (ev: { data?: unknown }): Data | undefined => ev.data && typeof ev.data === "object" ? ev.data as Data : undefined

const sid = (data: Data): string => typeof data.sessionID === "string" ? data.sessionID : ""

const mid = (data: Data): string => typeof data.assistantMessageID === "string" ? data.assistantMessageID : ""

const partId = (kind: string, message: string, ordinal: unknown): string => `${kind}:${message}:${typeof ordinal === "number" ? ordinal : 0}`

const textOf = (content: unknown): string => Array.isArray(content)
  ? content.map((item) => item && typeof item === "object" && (item as { type?: string }).type === "text" && typeof (item as { text?: unknown }).text === "string" ? (item as { text: string }).text : "").filter(Boolean).join("\n")
  : ""

const errOf = (error: unknown): string => {
  if (typeof error === "string") return error
  if (error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string") return (error as { message: string }).message
  return error ? "error" : ""
}

const toolName = (id: string, call: string, fallback = "tool"): string => names.get(id)?.get(call) || fallback

const remember = (id: string, call: string, name: string) => {
  let map = names.get(id)
  if (!map) { map = new Map(); names.set(id, map) }
  map.set(call, name)
}

function owned(host: V2Host, id: string): boolean {
  return !!id && host.owns(id)
}

export function handleV2(ev: { type?: string; data?: unknown }, host: V2Host): boolean {
  const type = ev.type ?? ""
  if (!type.startsWith("session.")) return false
  const data = bag(ev)
  if (!data) return true
  const id = sid(data)
  if (idle(type, data)) { host.seal(id); return true }
  if (terminal(type)) {
    if (owned(host, id)) host.life(id, { ended: host.now(), outcome: type === "session.error" ? "failed" : "done" })
    host.finishSession(id)
    forget(id)
    return true
  }
  if (type === "session.created") {
    const parent = data.parentID
    if (typeof parent === "string" && id) host.adopt(parent, id)
    if (owned(host, id)) host.life(id, { created: host.now() })
    return true
  }
  if (!owned(host, id)) return true
  const message = mid(data)
  if (type === "session.execution.started") { host.life(id, { started: host.now(), ended: "", outcome: "" }); return true }
  if (type === "session.execution.succeeded" || type === "session.execution.failed" || type === "session.execution.interrupted") {
    const outcome = type.endsWith("succeeded") ? "done" : type.endsWith("failed") ? "failed" : "interrupted"
    host.life(id, { ended: host.now(), outcome })
    host.finishSession(id)
    forget(id)
    return true
  }
  if (type === "session.step.started") {
    if (message) host.role(id, message)
    return true
  }
  if (type === "session.step.ended" || type === "session.step.failed") {
    host.step(id, {
      type: "step-finish",
      ...(data.tokens && typeof data.tokens === "object" ? { tokens: data.tokens } : {}),
      ...(typeof data.cost === "number" ? { cost: data.cost } : {}),
      ...(typeof data.finish === "string" ? { reason: data.finish } : type.endsWith("failed") ? { reason: "error" } : {}),
    })
    if (message) host.finishMessage(id, message)
    else host.arm(id)
    return true
  }
  if (type === "session.text.started" || type === "session.reasoning.started") {
    if (message) host.role(id, message)
    if (type === "session.reasoning.started") reasoningAt.set(`${id}\0${partId("reasoning", message, data.ordinal)}`, Date.now())
    return true
  }
  const kind = type.startsWith("session.reasoning.") ? "reasoning" : type.startsWith("session.text.") ? "text" : ""
  if (kind && (type.endsWith(".delta") || type.endsWith(".ended"))) {
    const pid = partId(kind, message, data.ordinal)
    if (type.endsWith(".delta") && typeof data.delta === "string") {
      host.part(id, { id: pid, type: kind, messageID: message, role: "assistant", delta: data.delta })
      host.arm(id)
    }
    if (type.endsWith(".ended")) {
      const stamp = kind === "reasoning" ? reasoningAt.get(`${id}\0${pid}`) : undefined
      if (kind === "reasoning") reasoningAt.delete(`${id}\0${pid}`)
      const end = Date.now()
      host.part(id, { id: pid, type: kind, messageID: message, role: "assistant", text: typeof data.text === "string" ? data.text : "", time: stamp === undefined ? { end: 1 } : { start: stamp, end: end > stamp ? end : stamp + 1 } })
      host.arm(id)
    }
    return true
  }
  if (type === "session.tool.input.started") {
    const call = typeof data.id === "string" ? data.id : ""
    if (call && typeof data.name === "string") remember(id, call, data.name)
    return true
  }
  const call = typeof data.id === "string" ? data.id : ""
  if (!call || !type.startsWith("session.tool.")) return true
  const name = toolName(id, call, typeof data.name === "string" ? data.name : "tool")
  const input = data.input && typeof data.input === "object" && !Array.isArray(data.input) ? data.input as Record<string, unknown> : {}
  const metadata = data.metadata && typeof data.metadata === "object" ? data.metadata as Record<string, unknown> : undefined
  if (type === "session.tool.called") {
    host.tool(id, { callID: call, tool: name, state: { status: "running", input, ...(metadata ? { metadata } : {}) } })
    return true
  }
  if (type === "session.tool.progress") {
    host.tool(id, { callID: call, tool: name, state: { status: "running", input: {}, ...(metadata ? { metadata } : {}) } })
    return true
  }
  if (type === "session.tool.success") {
    const output = textOf(data.content)
    host.tool(id, { callID: call, tool: name, state: { status: "completed", input, output, ...(metadata ? { metadata } : {}) } })
    return true
  }
  if (type === "session.tool.failed") {
    host.tool(id, { callID: call, tool: name, state: { status: "error", input, output: textOf(data.content), error: errOf(data.error), ...(metadata ? { metadata } : {}) } })
    return true
  }
  return true
}
