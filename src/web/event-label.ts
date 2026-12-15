import { formatTokenCount } from "../text.ts"

const STOP_REASON: Record<string, string> = {
  claim_none: "nothing to claim",
  idle: "went idle",
  step_limit: "hit its step limit",
  lease_expired: "lease expired",
}

const SNAKE = /[a-z]_[a-z0-9_]/

export type EventBits = {
  verb?: string
  type?: string
  reason?: string
  sentence?: string
  record?: string | null
  role?: string
  provider?: string
  causeKind?: string
}

export function titleType(type: string): string {
  const words = type.replace(/_/g, " ").trim()
  if (!words) return ""
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function eventType(row: EventBits): string {
  return (row.verb || row.type || "").trim()
}

function stopPhrase(reason: string): string | undefined {
  return STOP_REASON[reason]
}

function reasonKey(row: EventBits): string {
  const direct = (row.reason ?? "").trim()
  if (STOP_REASON[direct]) return direct
  const sentence = row.sentence ?? ""
  const found = /(?:^|·\s*)(claim_none|idle|step_limit|lease_expired)\s*$/.exec(sentence)
  return found?.[1] ?? direct
}

export function eventSentence(row: EventBits): string {
  const type = eventType(row)
  const sentence = (row.sentence ?? "").trim()
  const record = typeof row.record === "string" ? row.record.trim() : ""
  if (type === "runner_tool" || sentence === "runner_tool") return "Agent used a tool"
  if (type === "domain_installed" || sentence === "domain_installed") return "Domain installed"
  if (type === "domain_removed" || sentence === "domain_removed") return "Domain removed"
  if (type === "inbox_applied" || sentence.startsWith("inbox_applied")) {
    const id = record || /^inbox_applied\s+(\S+)/.exec(sentence)?.[1] || ""
    return id ? `Filed ${id} from the inbox` : "Filed from the inbox"
  }
  if (type === "server_started" || /^server ready\b/i.test(sentence)) {
    const runner = /runner\s+(on|off)/i.exec(sentence)?.[1]?.toLowerCase()
    return runner ? `Board server ready, runner ${runner}` : "Board server ready"
  }
  if (type === "lease_expired") return "lease expired"
  if (type === "runner_suspended" && row.causeKind === "quota" && !(row.reason ?? "").startsWith("Needs you:")) {
    const role = (row.role ?? "").trim()
    const known = role && !/^(runner|unknown)$/i.test(role)
    const who = known ? role.charAt(0).toUpperCase() + role.slice(1) : ""
    const provider = (row.provider ?? "").trim()
    const quota = provider ? `${provider} quota` : "quota"
    return who ? `${who} paused: ${quota}` : `Paused: ${quota}`
  }
  const stop = stopPhrase(reasonKey(row))
  if (stop && (type === "runner_stopped" || /Runner done\b/.test(sentence) || STOP_REASON[sentence])) {
    return `Session ended: ${stop}`
  }
  if (sentence && !SNAKE.test(sentence)) return sentence
  if (type && SNAKE.test(type)) return titleType(type)
  if (sentence && SNAKE.test(sentence)) return titleType(sentence.split(/\s+/)[0] ?? sentence)
  return sentence || titleType(type)
}

export function foldSentences(lines: string[]): { text: string; count: number }[] {
  const out: { text: string; count: number }[] = []
  for (const text of lines) {
    const prev = out.at(-1)
    if (prev && prev.text === text) prev.count++
    else out.push({ text, count: 1 })
  }
  return out
}

export function countedSentence(text: string, count: number): string {
  return count > 1 ? `${text} ×${formatTokenCount(count)}` : text
}

export function activityLines(rows: EventBits[], opts?: { hideTools?: boolean }): string[] {
  const labels: string[] = []
  for (const row of rows) {
    if (opts?.hideTools && eventType(row) === "runner_tool") continue
    const line = eventSentence(row)
    if (line) labels.push(line)
  }
  return foldSentences(labels).reverse().map((row) => countedSentence(row.text, row.count))
}
