export type DecisionFaultAction = "reload" | "retry"
export type DecisionFault = {
  title: string
  body: string
  tone: "warn" | "danger" | "accent"
  action?: DecisionFaultAction
  actionLabel?: string
  details?: string
  code?: string
}

const STALE = new Set(["stale_version", "stale_approval", "card_changed", "not_awaiting_approval"])

export function mapDecisionFault(input: {
  status?: number; code?: string; outcome?: string; message?: string; sentence?: string
}): DecisionFault {
  const code = (input.code || "").trim()
  const bits = [input.message, input.outcome, input.sentence, code].filter((v): v is string => !!v?.trim())
  const raw = bits[0] ?? ""
  const lower = raw.toLowerCase()
  if (code === "already_queued" || lower === "already_queued") {
    return { title: "Already decided in another tab", body: "Another window already decided this card, so this change wasn't sent.", tone: "warn", action: "reload", actionLabel: "Show the current card", code: "already_queued" }
  }
  if (STALE.has(code) || (input.status === 409 && (/stale|changed/i.test(raw) || !code))) {
    return { title: "This card changed since you opened it", body: "Reload to see the current card before you decide again.", tone: "warn", action: "reload", actionLabel: "Show the current card", code: code || "stale_version" }
  }
  if (code === "not_allowed" || lower === "not_allowed") {
    return { title: "This link can only read the board", body: "Pair again with decide access to approve or reject.", tone: "danger", code: "not_allowed" }
  }
  if (code === "network" || input.status === 0 || /failed to fetch|network/i.test(raw)) {
    return { title: "Not sent: the board server didn't answer", body: "Nothing changed.", tone: "danger", action: "retry", actionLabel: "Try again", details: bits.find((v) => /failed to fetch/i.test(v)) || bits.find((v) => v !== code) || "network", code: code || "network" }
  }
  return { title: "Something went wrong", body: "Nothing changed.", tone: "danger", details: code || raw || undefined, code: code || undefined }
}
