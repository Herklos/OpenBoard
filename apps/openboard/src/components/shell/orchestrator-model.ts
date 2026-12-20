export type ChatTurnMessage = { role: "user" | "assistant" | "system"; text: string; at: string; pending?: boolean }

export type ChatCard = {
  id: string
  action: string
  domain: string | null
  kind: string | null
  title: string
  fields: Record<string, unknown>
  steps: string[]
  createdAt: string
  expiresAt: string
  state: string
  reason?: string
  appliedId?: string
}

export function showSuggestions(messages: { role: string }[]): boolean {
  return messages.length === 0
}

export function isOrchestratorShortcut(event: { key: string; metaKey: boolean; ctrlKey: boolean }): boolean {
  return (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "j"
}

export function replying(messages: ChatTurnMessage[]): boolean {
  let last = -1
  messages.forEach((message, index) => { if (message.role === "user") last = index })
  if (last < 0) return false
  const message = messages[last]!
  if (message.pending) return true
  return !messages.slice(last + 1).some((item) => item.role === "assistant" || item.role === "system")
}

export function turnPending(messages: ChatTurnMessage[], proposals: ChatCard[]): ChatCard[] {
  const last = [...messages].reverse().find((message) => message.role === "user")
  const after = last ? Date.parse(last.at) : Number.NEGATIVE_INFINITY
  return proposals.filter((proposal) => proposal.state === "Pending" && Date.parse(proposal.createdAt) >= after)
}

export function limitNotice(count: number): boolean {
  return count === 6
}

export function targetLine(proposal: ChatCard): string {
  if (!proposal.domain && !proposal.kind) {
    const id = typeof proposal.fields.id === "string" ? proposal.fields.id : ""
    const verb = proposal.action ? proposal.action.charAt(0).toUpperCase() + proposal.action.slice(1) : ""
    return ["Board", [verb, id].filter(Boolean).join(" ")].filter(Boolean).join(" · ")
  }
  const action = [proposal.action, proposal.kind].filter(Boolean).join(" ")
  return [proposal.domain, action].filter(Boolean).join(" · ")
}

export function proposalCopy(proposal: ChatCard, now: number): { pill: string; detail: string; confirm: boolean; reject: boolean; askAgain: boolean } {
  void now
  if (proposal.state === "Applied") return { pill: "Confirmed", detail: "Confirmed by you.", confirm: false, reject: false, askAgain: false }
  if (proposal.state === "Rejected") return { pill: "Rejected", detail: "Rejected by you. Nothing was written.", confirm: false, reject: false, askAgain: false }
  if (proposal.state === "expired") return { pill: "Expired", detail: "Not applied: it expired after 24 h. Ask again", confirm: false, reject: false, askAgain: true }
  if (proposal.state === "Pending") return { pill: "Pending", detail: "", confirm: true, reject: true, askAgain: false }
  return { pill: proposal.state, detail: proposal.reason ?? "", confirm: false, reject: false, askAgain: false }
}

export function confirmBody(proposal: ChatCard): Record<string, unknown> {
  return { action: proposal.action, ...proposal.fields, proposalId: proposal.id, via: "web" }
}

export const LIMIT_TEXT = "Limit reached: 6 proposals this turn. Confirm or reject these before asking for more. The rest of the plan is in the reply text."
