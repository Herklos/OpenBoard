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

export function expiresLabel(expiresAt: string, now: number): string {
  const minutes = Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 60000))
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return `Expires in ${hours} h ${rest} min`
}

export function proposalCopy(proposal: ChatCard, now: number): { pill: string; detail: string; confirm: boolean; reject: boolean; askAgain: boolean; expiry: string } {
  const expiry = expiresLabel(proposal.expiresAt, now)
  if (proposal.state === "Applied") {
    const open = proposal.appliedId ? ` Open ${proposal.appliedId}` : ""
    return { pill: "Confirmed", detail: `Confirmed by you.${open}`, confirm: false, reject: false, askAgain: false, expiry }
  }
  if (proposal.state === "Rejected") return { pill: "Rejected", detail: "Rejected by you. Nothing was written.", confirm: false, reject: false, askAgain: false, expiry }
  if (proposal.state === "expired") return { pill: "Expired", detail: "Not applied: it expired after 24 h. Ask again", confirm: false, reject: false, askAgain: true, expiry }
  if (proposal.state === "Stale") return { pill: "Out of date", detail: "Out of date: the card changed", confirm: false, reject: false, askAgain: false, expiry }
  if (proposal.state === "Refused") return { pill: "Refused", detail: proposal.reason ?? "", confirm: false, reject: false, askAgain: false, expiry }
  if (proposal.state === "Queued" || proposal.state === "Stalled") return { pill: "Queued", detail: "", confirm: false, reject: false, askAgain: false, expiry }
  return { pill: "Pending", detail: "", confirm: true, reject: true, askAgain: false, expiry }
}

export function confirmBody(proposal: ChatCard): Record<string, unknown> {
  return { action: proposal.action, ...proposal.fields, proposalId: proposal.id, via: "web" }
}

export const READ_ONLY_REASON = "Read-only link: this page was opened with --read-only."
export const LIMIT_TEXT = "Limit reached: 6 proposals this turn. Confirm or reject these before asking for more. The rest of the plan is in the reply text."
export const OFFLINE_TEXT = "Board server offline: Your message was not sent. It stays in the box below."
