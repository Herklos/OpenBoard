import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { tmpdir } from "node:os"
import { isAbsolute, resolve } from "node:path"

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
