import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { providerEnvSecret } from "./credentials.ts"
import { jsoncCode } from "./models.ts"
import { opencodeDirs } from "./sandbox.ts"

export type AuthVerdict = "valid" | "rejected" | "unreachable" | "unchecked"
export type AuthKind = "api" | "oauth"
export type AuthCredential = { provider: string; kind: AuthKind; key?: string; base?: string }
export type AuthFetch = (url: string, init: { method: "GET"; headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number }>
export type ConfigCredential = { provider: string; key?: string; base?: string; oauth?: boolean }

const TIMEOUT_MS = 5000

const OPENAI_BASE: Record<string, string> = {
  openai: "https://api.openai.com/v1",
  xai: "https://api.x.ai/v1",
  groq: "https://api.groq.com/openai/v1",
  mistral: "https://api.mistral.ai/v1",
  openrouter: "https://openrouter.ai/api/v1",
  deepseek: "https://api.deepseek.com",
  perplexity: "https://api.perplexity.ai",
  together: "https://api.together.xyz/v1",
  cohere: "https://api.cohere.ai/v1",
}

const bearer = (key: string) => ({ Authorization: `Bearer ${key}` })

function modelsRequest(provider: string, key: string, base?: string): { url: string; headers: Record<string, string> } | undefined {
  if (base) return { url: `${base.replace(/\/+$/, "")}/models`, headers: bearer(key) }
  const id = provider.toLowerCase()
  if (id === "anthropic") return { url: "https://api.anthropic.com/v1/models", headers: { "x-api-key": key, "anthropic-version": "2023-06-01" } }
  if (id === "google" || id === "gemini") return { url: "https://generativelanguage.googleapis.com/v1beta/models", headers: { "x-goog-api-key": key } }
  const known = OPENAI_BASE[id]
  if (!known) return
  return { url: `${known.replace(/\/+$/, "")}/models`, headers: bearer(key) }
}

export function classifyHttp(status: number): AuthVerdict {
  if (status === 400 || status === 401 || status === 403) return "rejected"
  if ((status >= 200 && status < 300) || status === 429) return "valid"
  return "unreachable"
}

export async function checkCredential(cred: AuthCredential, fetchImpl: AuthFetch, timeoutMs = TIMEOUT_MS): Promise<AuthVerdict> {
  if (cred.kind !== "api" || !cred.key) return "unchecked"
  const request = modelsRequest(cred.provider, cred.key, cred.base)
  if (!request) return "unchecked"
  const ctrl = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { ctrl.abort(); reject(new Error("timeout")) }, timeoutMs)
  })
  try {
    const pending = fetchImpl(request.url, { method: "GET", headers: request.headers, signal: ctrl.signal })
    pending.catch(() => {})
    const res = await Promise.race([pending, timeout])
    return classifyHttp(res.status)
  } catch {
    return "unreachable"
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export function authMessage(provider: string, verdict: AuthVerdict): { level: "ok" | "warn" | "info"; detail: string } {
  if (verdict === "rejected") return { level: "warn", detail: `${provider} credential rejected; run \`opencode auth login ${provider}\`` }
  if (verdict === "unreachable") return { level: "warn", detail: `${provider} credential check could not run` }
  if (verdict === "unchecked") return { level: "info", detail: `${provider} credential not checked (no free check for this kind)` }
  return { level: "ok", detail: `${provider} credential valid` }
}

function fromAuth(provider: string, value: unknown): AuthCredential | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return
  const rec = value as { type?: unknown; key?: unknown; apiKey?: unknown }
  const type = typeof rec.type === "string" ? rec.type.toLowerCase() : ""
  if (type === "oauth" || type === "wellknown") return { provider, kind: "oauth" }
  const key = typeof rec.key === "string" ? rec.key : typeof rec.apiKey === "string" ? rec.apiKey : ""
  if (!key) return
  return { provider, kind: "api", key }
}

export function credentialsFrom(input: { auth: unknown; referenced: readonly string[]; env: NodeJS.ProcessEnv; config?: readonly ConfigCredential[] }): AuthCredential[] {
  const by = new Map<string, AuthCredential>()
  if (input.auth && typeof input.auth === "object" && !Array.isArray(input.auth)) {
    for (const [name, value] of Object.entries(input.auth)) {
      const cred = fromAuth(name, value)
      if (cred) by.set(name.toLowerCase(), cred)
    }
  }
  for (const item of input.config ?? []) {
    const id = item.provider.toLowerCase()
    const existing = by.get(id)
    if (existing?.kind === "api" && item.base && !existing.base) existing.base = item.base
    if (existing) continue
    if (item.oauth) by.set(id, { provider: item.provider, kind: "oauth" })
    else if (item.key) by.set(id, { provider: item.provider, kind: "api", key: item.key, ...(item.base ? { base: item.base } : {}) })
  }
  for (const name of input.referenced) {
    const id = name.toLowerCase()
    if (!id || by.has(id)) continue
    const key = providerEnvSecret(name, input.env)
    if (key) by.set(id, { provider: name, kind: "api", key })
  }
  return [...by.values()]
}

function concrete(value: unknown, env: NodeJS.ProcessEnv): string | undefined {
  if (typeof value !== "string" || !value.trim()) return
  const named = /^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value.trim())
  if (named) {
    const got = env[named[1]!]
    return typeof got === "string" && got ? got : undefined
  }
  if (value.includes("{env:")) return
  return value
}

const CONFIG_FILES = ["opencode.json", "opencode.jsonc", ".opencode/opencode.json", ".opencode/opencode.jsonc"]

function configCredentials(root: string, env: NodeJS.ProcessEnv): ConfigCredential[] {
  const found: ConfigCredential[] = []
  for (const name of CONFIG_FILES) {
    const file = join(root, name)
    if (!existsSync(file)) continue
    let value: unknown
    try { value = JSON.parse(jsoncCode(readFileSync(file, "utf8"))) } catch { continue }
    if (!value || typeof value !== "object" || Array.isArray(value)) continue
    const block = (value as { provider?: unknown; providers?: unknown }).provider ?? (value as { providers?: unknown }).providers
    if (!block || typeof block !== "object" || Array.isArray(block)) continue
    for (const [provider, body] of Object.entries(block)) {
      if (!body || typeof body !== "object" || Array.isArray(body)) continue
      const rec = body as { options?: { apiKey?: unknown; baseURL?: unknown }; apiKey?: unknown; env?: unknown; type?: unknown }
      const options = rec.options
      const base = concrete(options?.baseURL, env)
      const key = concrete(options?.apiKey, env) ?? concrete(rec.apiKey, env) ?? envListKey(rec.env, env)
      const oauth = rec.type === "oauth"
      if (!key && !oauth) continue
      found.push({ provider, ...(key ? { key } : {}), ...(base ? { base } : {}), ...(oauth ? { oauth: true } : {}) })
    }
  }
  return found
}

function envListKey(list: unknown, env: NodeJS.ProcessEnv): string | undefined {
  if (!Array.isArray(list)) return
  for (const name of list) {
    if (typeof name !== "string") continue
    const value = env[name]
    if (typeof value === "string" && value) return value
  }
}

function readAuth(env: NodeJS.ProcessEnv): unknown {
  const file = join(opencodeDirs(env)[1]!, "auth.json")
  try { return JSON.parse(readFileSync(file, "utf8")) } catch { return }
}

export function readStoredCredentials(root: string, env: NodeJS.ProcessEnv, referenced: readonly string[]): AuthCredential[] {
  return credentialsFrom({ auth: readAuth(env), referenced, env, config: configCredentials(root, env) })
}

const nodeFetch: AuthFetch = (url, init) => fetch(url, init)

export async function authReports(creds: readonly AuthCredential[], fetchImpl: AuthFetch = nodeFetch): Promise<{ provider: string; level: "ok" | "warn" | "info"; detail: string }[]> {
  const rows = await Promise.all(creds.map(async (cred) => {
    const verdict = await checkCredential(cred, fetchImpl)
    return { provider: cred.provider, ...authMessage(cred.provider, verdict) }
  }))
  return rows
}

export async function authWarningLines(root: string, models: Record<string, string | undefined>, env: NodeJS.ProcessEnv, fetchImpl?: AuthFetch): Promise<string[]> {
  const referenced = Object.values(models).flatMap((model) => {
    const provider = model?.split("/")[0]
    return provider ? [provider] : []
  })
  const rows = await authReports(readStoredCredentials(root, env, referenced), fetchImpl)
  return rows.filter((row) => row.level === "warn").map((row) => row.detail).sort()
}
