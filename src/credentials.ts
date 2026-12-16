import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { accessSync, constants, existsSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, isAbsolute, join, resolve } from "node:path"
import { causeHint, classifyCause, loginGroups } from "./cause.ts"
import { localTime } from "./clock.ts"
import { opencodeDirs } from "./sandbox.ts"

export type CredentialIndex = {
  fingerprints: Record<string, string>
  empty: Set<string>
  present: Set<string>
  /** Every provider named in the catalog, including one with no connection list. */
  names: Set<string>
}

export function credentialFingerprint(ids: readonly string[]): string {
  return createHash("sha256").update([...ids].sort().join("\n")).digest("hex").slice(0, 16)
}

const EMPTY = credentialFingerprint([])

function idsOf(connections: unknown): { ids: string[]; present: boolean } | undefined {
  if (!Array.isArray(connections)) return
  const ids: string[] = []
  for (const item of connections) {
    if (!item || typeof item !== "object") continue
    const id = (item as { id?: unknown }).id
    if (typeof id === "string" && id) ids.push(id)
  }
  return { ids, present: connections.length > 0 }
}

/** Per-provider fingerprint of stored connection ids. Undefined when the text is not a catalog. */
export function parseAuthList(text: string): CredentialIndex | undefined {
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { return }
  const rows: { provider: string; connections: unknown }[] = []
  const take = (provider: unknown, body: unknown) => {
    if (typeof provider !== "string" || !provider || !body || typeof body !== "object") return
    rows.push({ provider, connections: (body as { connections?: unknown }).connections })
  }
  if (Array.isArray(parsed)) {
    for (const row of parsed) {
      if (!row || typeof row !== "object") continue
      const rec = row as { id?: unknown; provider?: unknown }
      take(typeof rec.id === "string" ? rec.id : rec.provider, row)
    }
  } else if (parsed && typeof parsed === "object") {
    for (const [key, body] of Object.entries(parsed)) take(key, body)
  } else return
  const fingerprints: Record<string, string> = {}
  const empty = new Set<string>()
  const present = new Set<string>()
  const names = new Set<string>()
  for (const row of rows) {
    const key = row.provider.toLowerCase()
    names.add(key)
    const found = idsOf(row.connections)
    if (!found) continue
    if (found.ids.length) {
      fingerprints[key] = credentialFingerprint(found.ids)
      present.add(key)
    } else if (found.present) present.add(key)
    else empty.add(key)
  }
  return { fingerprints, empty, present, names }
}

export function credentialWarnings(models: Record<string, string | undefined>, index: CredentialIndex | undefined): string[] {
  if (!index) return []
  const providers: string[] = []
  for (const model of Object.values(models)) {
    const provider = model?.split("/")[0]
    if (provider && !providers.some((name) => name.toLowerCase() === provider.toLowerCase())) providers.push(provider)
  }
  return providers.filter((provider) => !index.present.has(provider.toLowerCase()) && !index.fingerprints[provider.toLowerCase()])
    .map((provider) => `${provider} has no stored credential; run \`openboard login ${provider}\``)
}

function catalogBin(bin: string): string {
  return !isAbsolute(bin) && (bin.includes("/") || bin.includes("\\")) ? resolve(bin) : bin
}

/** `opencode auth list --format json`. Undefined when the command cannot be read. */
export function readCredentialIndex(bin: string, env: NodeJS.ProcessEnv): CredentialIndex | undefined {
  try {
    const output = execFileSync(catalogBin(bin), ["auth", "list", "--format", "json"], {
      cwd: tmpdir(), timeout: 2000, killSignal: "SIGKILL", env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    })
    return parseAuthList(output)
  } catch { return }
}

export function providerFingerprint(index: CredentialIndex, provider: string): string {
  return index.fingerprints[provider.toLowerCase()] ?? EMPTY
}

export function missingCredentials(root: string, models: Record<string, string | undefined>, bin: string, env: NodeJS.ProcessEnv): string[] {
  void root
  return credentialWarnings(models, readCredentialIndex(bin, env))
}

const PROVIDER_ENV: Record<string, readonly string[]> = {
  anthropic: ["ANTHROPIC_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  google: ["GOOGLE_API_KEY", "GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"],
  xai: ["XAI_API_KEY"],
  groq: ["GROQ_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  cohere: ["COHERE_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  perplexity: ["PERPLEXITY_API_KEY"],
}

export function providerEnvSecret(provider: string, env: NodeJS.ProcessEnv): string | undefined {
  for (const key of PROVIDER_ENV[provider.toLowerCase()] ?? []) {
    const value = env[key]
    if (typeof value === "string" && value) return value
  }
}

export function credentialState(provider: string, names: Set<string> | undefined, env: NodeJS.ProcessEnv): "present" | "missing" | "unknown" {
  const id = provider.toLowerCase()
  if (names?.has(id) || (PROVIDER_ENV[id]?.some((key) => Boolean(env[key])) ?? false)) return "present"
  return names ? "missing" : "unknown"
}

export function doctorOpencodeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { PATH, HOME, XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_STATE_HOME, XDG_CACHE_HOME, XDG_RUNTIME_DIR } = env
  return { PATH, HOME, XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_STATE_HOME, XDG_CACHE_HOME, XDG_RUNTIME_DIR }
}

function executableOnPath(name: string, env: NodeJS.ProcessEnv): string | undefined {
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    try { accessSync(join(dir, name), constants.X_OK); return join(dir, name) } catch {}
  }
}

export function opencodeAuthBin(env: NodeJS.ProcessEnv): string | undefined {
  if (env.OPENBOARD_OPENCODE_BIN) return env.OPENBOARD_OPENCODE_BIN
  const found = executableOnPath("opencode", env)
  return found ? resolve(found) : undefined
}

export function resolveAuthProviders(env: NodeJS.ProcessEnv): { names: Set<string> | undefined; catalog?: CredentialIndex; tried: boolean } {
  return authProviderNames(doctorOpencodeEnv(env), opencodeAuthBin(env))
}

/** Names stored in opencode's auth.json, or provider ids from `opencode auth list` when that file is absent. */
export function authProviderNames(env: NodeJS.ProcessEnv, bin: string | undefined): { names: Set<string> | undefined; catalog?: CredentialIndex; tried: boolean } {
  const file = join(opencodeDirs(env)[1]!, "auth.json")
  if (!existsSync(file)) {
    if (!bin) return { names: undefined, tried: false }
    const catalog = readCredentialIndex(bin, env)
    return { names: catalog?.names, catalog, tried: true }
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { names: new Set(), tried: false }
    const names = new Set<string>()
    for (const [name, value] of Object.entries(parsed)) {
      if (value === null || value === undefined || value === "") continue
      names.add(name.toLowerCase())
    }
    return { names, tried: false }
  } catch { return { names: new Set(), tried: false } }
}

export type GuidanceEvent = { ts: string; type: string; data: Record<string, unknown> }

const FAILURE_TYPES = new Set(["runner_stopped", "runner_suspended", "runner_refused"])

function causeRecord(data: Record<string, unknown>): Record<string, unknown> | undefined {
  const cause = data.cause
  return cause && typeof cause === "object" && !Array.isArray(cause) ? cause as Record<string, unknown> : undefined
}

function reportedKind(cause: Record<string, unknown>): string | undefined {
  const kind = typeof cause.kind === "string" ? cause.kind : ""
  const status = typeof cause.status === "number" ? cause.status : undefined
  const code = typeof cause.code === "string" ? cause.code : undefined
  if (kind === "auth" || code === "invalid_grant" || code === "provider.auth" || status === 401) return "auth"
  if (kind === "quota" || status === 429 || code === "quota") return "quota"
  if (kind === "model_unavailable") return "model_unavailable"
  const classified = classifyCause(status, code)
  if (classified === "auth" || classified === "quota" || classified === "model_unavailable") return classified
  if (kind === "provider_error") return kind
  return
}

function nextStep(provider: string, kind: string | undefined, reset: string | undefined, state: "present" | "missing" | "unknown"): string {
  if (kind === "auth" || (!kind && state === "missing")) {
    const hint = causeHint("auth", { provider })
    const command = /openboard login [^`\s]+/.exec(hint)?.[0] ?? `openboard login ${provider}`
    return `run ${command}`
  }
  if (kind === "quota") return reset ? `wait until ${localTime(reset)} or switch the role's model` : "wait and retry"
  if (kind === "model_unavailable") return `pick a model opencode lists for ${provider}`
  if (kind === "provider_error") return causeHint(kind, { provider })
  return "nothing to do"
}

/** One line per provider used by a configured role, shared by doctor and the web. */
export function providerGuidance(roles: { role: string; model?: string }[], events: readonly GuidanceEvent[], names: Set<string> | undefined, env: NodeJS.ProcessEnv): string[] {
  const roleProvider = new Map<string, string>()
  const providers: { provider: string }[] = []
  for (const row of roles) {
    const provider = row.model?.split("/")[0]
    if (!provider || !row.role) continue
    roleProvider.set(row.role, provider)
    if (!providers.some((item) => item.provider.toLowerCase() === provider.toLowerCase())) providers.push({ provider })
  }
  return providers.map(({ provider }) => {
    const state = credentialState(provider, names, env)
    let last: { ts: string; kind: string; reset?: string; roles: string[] } | undefined
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]!
      if (!FAILURE_TYPES.has(event.type)) continue
      const cause = causeRecord(event.data)
      if (!cause) continue
      const kind = reportedKind(cause)
      if (!kind) continue
      const named = typeof cause.provider === "string" && cause.provider ? cause.provider : roleProvider.get(String(event.data.role ?? ""))
      if (!named || named.toLowerCase() !== provider.toLowerCase()) continue
      const cluster = events.filter((item) => {
        if (item.ts !== event.ts || !FAILURE_TYPES.has(item.type)) return false
        const itemCause = causeRecord(item.data)
        if (!itemCause || reportedKind(itemCause) !== kind) return false
        const itemProvider = typeof itemCause.provider === "string" && itemCause.provider ? itemCause.provider : roleProvider.get(String(item.data.role ?? ""))
        return itemProvider?.toLowerCase() === provider.toLowerCase()
      })
      const grouped = loginGroups(cluster.map((item) => ({ role: String(item.data.role ?? ""), cause: causeRecord(item.data) })))
      const affected = grouped.find((group) => group.provider.toLowerCase() === provider.toLowerCase())?.roles
        ?? [...new Set(cluster.map((item) => String(item.data.role ?? "")).filter(Boolean))].sort()
      const resetAt = typeof cause.reset === "string" ? cause.reset : undefined
      last = { ts: event.ts, kind, ...(resetAt ? { reset: resetAt } : {}), roles: affected.length ? affected : [String(event.data.role ?? "")] }
      break
    }
    const failure = last ? `last failure ${last.kind} at ${localTime(last.ts)} (roles ${last.roles.join(", ")})` : "no provider failure"
    return `${provider}: credentials ${state}; ${failure}; ${nextStep(provider, last?.kind, last?.reset, state)}`
  })
}
