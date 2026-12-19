import { stripVTControlCharacters } from "../cause.ts"
import { shortenTarget } from "../activity.ts"
import { OUTPUT_HEAD, OUTPUT_TAIL } from "./types.ts"

const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)/i

function secretKey(name: string): boolean {
  const body = name.replace(/^-+/, "").split(/[^A-Za-z0-9_]+/).pop() ?? ""
  return SECRET_NAME.test(body)
}

function overlap(raw: string, secret: string): number {
  const max = Math.min(raw.length, secret.length - 1, 8192)
  for (let len = max; len > 0; len--) {
    let same = true
    for (let i = 0; i < len; i++) if (raw.charCodeAt(raw.length - len + i) !== secret.charCodeAt(i)) { same = false; break }
    if (same) return len
  }
  return 0
}

export function openHold(raw: string): string {
  if (!raw) return ""
  let at = raw.length
  const pem = raw.lastIndexOf("-----BEGIN ")
  if (pem >= 0 && !/-----END [A-Z0-9 ]+-----/.test(raw.slice(pem))) at = pem
  const lineAt = raw.lastIndexOf("\n") + 1
  const tail = raw.slice(lineAt)
  const namedRe = /(?:^|[\s?&])(-*[A-Za-z_][A-Za-z0-9_-]*)\s*[:=](?!\/)/g
  let named: RegExpExecArray | null
  let held: RegExpExecArray | null = null
  while ((named = namedRe.exec(tail))) if (secretKey(named[1] ?? "")) held = named
  if (held?.index !== undefined) at = Math.min(at, lineAt + held.index)
  const flag = /(-{1,2}[A-Za-z_][A-Za-z0-9_-]*)\s+(?:"(?:\\.|[^"\\\n]*)|'(?:\\.|[^'\\\n]*)|\S*)$/.exec(tail)
  if (flag && secretKey(flag[1] ?? "") && flag.index !== undefined) at = Math.min(at, lineAt + flag.index)
  const field = /"((?:\\.|[^"\\])*)"\s*:\s*"(?:\\.|[^"\\\n]*)"?$/.exec(tail)
  if (field && secretKey(field[1] ?? "") && field.index !== undefined) at = Math.min(at, lineAt + field.index)
  for (const re of [/Bearer\s+\S*$/i, /Basic\s+[A-Za-z0-9+/=]*$/i, /\b(?:sk-|gh[pousr]_|xox[abprs]-|AKIA|eyJ)\S*$/i, /(?:sk-(?:proj-|live-|test-|ant-)[A-Za-z0-9_-]*|sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{10,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*){0,2})$/i, /(?:refresh_token|access_token|id_token|client_secret|Authorization)\b["']?\s*[:=]\s*(?:"[^"]*|'[^']*|\S*)$/i, /#t=\S*$/]) {
    const hit = re.exec(raw)
    if (hit?.index !== undefined) at = Math.min(at, hit.index)
  }
  if (at === raw.length && !/\s$/.test(raw)) {
    const cut = Math.max(raw.lastIndexOf(" "), raw.lastIndexOf("\n"), raw.lastIndexOf("\t"))
    at = cut < 0 ? 0 : cut + 1
  }
  for (const secret of secretValues()) {
    const n = overlap(raw, secret)
    if (n > 0) at = Math.min(at, raw.length - n)
  }
  return at >= raw.length ? "" : raw.slice(at)
}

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

function maskTokens(text: string): string {
  return text
    .replace(/\bsk-[A-Za-z0-9_-]{4,}\b/g, "[redacted]")
    .replace(/sk-(?:proj-|live-|test-|ant-)?[A-Za-z0-9_-]{16,}/g, "[redacted]")
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[redacted]")
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/g, "[redacted]")
    .replace(/gh[pousr]_[A-Za-z0-9_]{10,}/g, "[redacted]")
    .replace(/xox[abprs]-[A-Za-z0-9-]{10,}/g, "[redacted]")
    .replace(/AKIA[0-9A-Z]{16}/g, "[redacted]")
    .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[redacted]")
}

export function redactSecrets(value: string, extra: readonly string[] = []): string {
  let text = value
  for (const secret of [...extra].filter((item) => item.length >= 8).sort((a, b) => b.length - a.length)) text = text.split(secret).join("[redacted]")
  for (const secret of secretValues()) text = text.split(secret).join("[redacted]")
  text = maskTokens(text
    .replace(/(\b(?:refresh_token|access_token|id_token|client_secret)\b["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s"',;}]+)/gi, "$1[redacted]")
    .replace(/(\bAuthorization["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|(?:Basic\s+|Bearer\s+)?[^\s"',;}]+)/gi, "$1[redacted]")
    .replace(/(\bBasic\s+)[A-Za-z0-9+/=]+/gi, "$1[redacted]")
    .replace(/(#t=)[^\s&"']+/g, "$1[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]"))
    .replace(/(^|[\s?&])(-*[A-Za-z_][A-Za-z0-9_-]*)(\s*[:=]\s*)(?!\/)(?:"(?:\\.|[^"\\\n])*(?:"|$)|'(?:\\.|[^'\\\n])*(?:'|$)|([^\s&"',;}]*))/gm, (all, lead: string, name: string, sep: string, raw: string | undefined) => secretKey(name) && raw !== "" ? `${lead}${name}${sep}[redacted]` : all)
    .replace(/(^|[\s,{])(-{1,2}[A-Za-z_][A-Za-z0-9_-]*)(\s+)(?:"(?:\\.|[^"\\\n])*(?:"|$)|'(?:\\.|[^'\\\n])*(?:'|$)|\S+)/gm, (all, lead: string, name: string, gap: string) => secretKey(name) ? `${lead}${name}${gap}[redacted]` : all)
    .replace(/"((?:\\.|[^"\\])*)"(\s*:\s*)"(?:\\.|[^"\\\n])*(?:"|$)/gm, (all, name: string, gap: string) => secretKey(name) ? `"${name}"${gap}"[redacted]"` : all)
    .replace(/(:_authToken=)\S+/g, "$1[redacted]")
  text = text.replace(/(?<![\w+/])[\da-f]{40}(?![\w+/=])/gi, (id) => id.slice(0, 7))
  return maskTokens(text
    .replace(/\b[a-fA-F0-9]{32,}\b/g, "[redacted]")
    .replace(/\b[A-Za-z0-9+/]{40,}={0,2}\b/g, "[redacted]"))
}

export function clipBytes(text: string, max: number): string {
  const buf = Buffer.from(text)
  if (max <= 0) return ""
  if (buf.length <= max) return text
  let end = max
  while (end > 0 && end < buf.length && (buf[end]! & 0xc0) === 0x80) end--
  return buf.subarray(0, end).toString("utf8")
}

const SPANS = [
  /Bearer\s+\S+/gi, /Basic\s+[A-Za-z0-9+/=]+/gi, /\bsk-[A-Za-z0-9_-]{4,}\b/g, /sk-(?:proj-|live-|test-|ant-)?[A-Za-z0-9_-]{16,}/g,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /gh[pousr]_[A-Za-z0-9_]{10,}/g, /xox[abprs]-[A-Za-z0-9-]{10,}/g, /AKIA[0-9A-Z]{16}/g,
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /(?<![\w+/])[\da-f]{40}(?![\w+/=])/gi, /\b[A-Za-z0-9+/]{40,}={0,2}\b/g,
  /(^|[\s?&])(-*[A-Za-z_][A-Za-z0-9_-]*)\s*[:=]\s*(?!\/)(?:"(?:\\.|[^"\\\n])*(?:"|$)|'(?:\\.|[^'\\\n])*(?:'|$)|[^\s&"',;}]*)/gm,
  /(^|[\s,{])(-{1,2}[A-Za-z_][A-Za-z0-9_-]*)\s+(?:"(?:\\.|[^"\\\n])*(?:"|$)|'(?:\\.|[^'\\\n])*(?:'|$)|\S+)/gm,
  /(^|[{,\s])(?:"((?:\\.|[^"\\])*)")\s*:\s*"(?:\\.|[^"\\\n])*(?:"|$)/gm,
]

/** Pull a cut left so a finished secret is never split across a flush. */
export function coverSecrets(raw: string, at: number): number {
  if (at <= 0 || at >= raw.length) return at
  for (const secret of secretValues()) {
    const i = raw.lastIndexOf(secret, at - 1)
    if (i >= 0 && i < at && i + secret.length > at) at = i
  }
  for (const re of SPANS) {
    re.lastIndex = 0
    let hit: RegExpExecArray | null
    while ((hit = re.exec(raw))) {
      const name = hit[2]
      if (name !== undefined && !secretKey(name)) continue
      const start = name !== undefined ? hit.index + hit[1]!.length : hit.index
      const end = hit.index + hit[0].length
      if (start < at && end > at) at = start
      if (re.lastIndex === hit.index) re.lastIndex++
    }
  }
  return at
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

const SENS = /(^|[\\/])(\.env|\.npmrc|\.netrc|id_rsa|id_ed25519|credentials|secrets)|\.(pem|key|p12)$/i
export function isSensitiveReadPath(target: string): boolean {
  return SENS.test(target.trim())
}
