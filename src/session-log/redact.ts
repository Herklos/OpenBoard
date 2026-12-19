import { stripVTControlCharacters } from "../cause.ts"
import { shortenTarget } from "../activity.ts"
import { OUTPUT_HEAD, OUTPUT_TAIL } from "./types.ts"

const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)/i

export function secretValues(): string[] {
  const values: string[] = []
  for (const [name, value] of Object.entries(process.env)) {
    if (!value || value.length < 8) continue
    if (name === "OPENCODE_SERVER_PASSWORD" || SECRET_NAME.test(name)) values.push(value)
  }
  values.sort((a, b) => b.length - a.length)
  return values
}

function stripControls(value: string): string {
  return stripVTControlCharacters(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (ch) => ch === "\n" || ch === "\t" ? ch : "")
}

export function redactSecrets(value: string, extra: readonly string[] = []): string {
  let text = value
  for (const secret of [...extra].filter((item) => item.length >= 8).sort((a, b) => b.length - a.length)) text = text.split(secret).join("[redacted]")
  for (const secret of secretValues()) text = text.split(secret).join("[redacted]")
  text = text
    .replace(/(\b(?:refresh_token|access_token|id_token|client_secret)\b["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s"',;}]+)/gi, "$1[redacted]")
    .replace(/(\bAuthorization["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|(?:Basic\s+|Bearer\s+)?[^\s"',;}]+)/gi, "$1[redacted]")
    .replace(/(\bBasic\s+)[A-Za-z0-9+/=]+/gi, "$1[redacted]")
    .replace(/(#t=)[^\s&"']+/g, "$1[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\bsk-[A-Za-z0-9_\-]{4,}\b/g, "[redacted]")
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[redacted]")
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{10,}\b/g, "[redacted]")
    .replace(/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "[redacted]")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/gm, (line, name: string, raw: string) => SECRET_NAME.test(name) && raw ? `${name}=[redacted]` : line)
  text = text.replace(/(?<![\w+/])[\da-f]{40}(?![\w+/=])/gi, (id) => id.slice(0, 7))
  return text
    .replace(/\b[a-fA-F0-9]{32,}\b/g, "[redacted]")
    .replace(/\b[A-Za-z0-9+/]{40,}={0,2}\b/g, "[redacted]")
}

export function clipBytes(text: string, max: number): string {
  const buf = Buffer.from(text)
  if (buf.length <= max) return text
  let end = max
  while (end > 0 && (buf[end - 1]! & 0xc0) === 0x80) end--
  if (end > 0 && (buf[end - 1]! & 0xc0) === 0xc0) end--
  return buf.subarray(0, Math.max(0, end)).toString("utf8")
}

export function clipHeadTail(value: string, maxBytes: number, headBytes = OUTPUT_HEAD, tailBytes = OUTPUT_TAIL): { text: string; clipped?: string } {
  const buf = Buffer.from(value)
  if (buf.length <= maxBytes) return { text: value }
  const head = clipBytes(value, headBytes)
  const headLen = Buffer.byteLength(head)
  let start = Math.max(headLen, buf.length - tailBytes)
  while (start < buf.length && (buf[start]! & 0xc0) === 0x80) start++
  const tail = buf.subarray(start).toString("utf8")
  const omitted = buf.subarray(headLen, start).toString("utf8")
  return { text: head + tail, clipped: `${omitted ? omitted.split("\n").length : 0} lines` }
}

export function logBlock(value: string, maxBytes: number, secrets: readonly string[], roots: Array<string | undefined>, tail = false): { text: string; clipped?: true | string } {
  const cleaned = shortenTarget(redactSecrets(stripControls(value), secrets), roots)
  if (tail) {
    const cut = clipHeadTail(cleaned, maxBytes)
    return cut.clipped ? { text: cut.text, clipped: cut.clipped } : { text: cut.text }
  }
  if (Buffer.byteLength(cleaned) <= maxBytes) return { text: cleaned }
  return { text: clipBytes(cleaned, maxBytes), clipped: true }
}

export function isSensitiveReadPath(target: string): boolean {
  const base = (target.split(/[/\\]/).pop() ?? target).toLowerCase()
  if (base === ".npmrc" || base === ".netrc") return true
  if (base.startsWith(".env") || base.startsWith("id_rsa") || base.startsWith("id_ed25519")) return true
  return base.endsWith(".pem") || base.endsWith(".key") || base.endsWith(".p12")
}
