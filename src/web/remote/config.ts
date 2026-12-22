import { lstatSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { isIP } from "node:net"
import { parse } from "yaml"

export type RemoteConfig = { hosts: string[]; allow_http_decisions: boolean }

export type HostToken = { host: string; port?: number; wildcard: boolean; ipv6: boolean }

const LABEL = /^(?:[a-z0-9]|[a-z0-9][a-z0-9-]{0,61}[a-z0-9])$/

export function dnsName(name: string, minLabels = 1): boolean {
  if (!name || name.length > 253 || name.startsWith(".") || name.endsWith(".") || name.includes("..")) return false
  const labels = name.split(".")
  return labels.length >= minLabels && labels.every((label) => LABEL.test(label))
}

function portOf(raw: string): number | undefined {
  if (!/^[1-9][0-9]{0,4}$/.test(raw)) return
  const port = Number(raw)
  return port <= 65535 ? port : undefined
}

function ipv4(name: string): boolean {
  const parts = name.split(".")
  if (parts.length !== 4) return false
  return parts.every((part) => /^[0-9]{1,3}$/.test(part) && part === String(Number(part)) && Number(part) <= 255)
}

export function parseHostToken(value: string, allowWildcard: boolean): HostToken | undefined {
  if (!value || /[\s/@\\]/.test(value) || value.includes("://")) return
  const lower = value.toLowerCase()
  const stars = lower.split("*").length - 1
  if (stars > 1 || (stars === 1 && !allowWildcard)) return
  let port: number | undefined
  if (lower.startsWith("[")) {
    const end = lower.indexOf("]")
    if (end <= 1 || stars) return
    const rest = lower.slice(end + 1)
    if (rest) {
      const parsed = rest.startsWith(":") ? portOf(rest.slice(1)) : undefined
      if (parsed === undefined) return
      port = parsed
    }
    let host = lower.slice(1, end)
    if (isIP(host) !== 6) return
    try { host = new URL(`http://[${host}]/`).hostname.slice(1, -1) } catch { return }
    return { host, port, wildcard: false, ipv6: true }
  }
  let body = lower
  const colon = lower.lastIndexOf(":")
  if (colon !== -1) {
    const parsed = portOf(lower.slice(colon + 1))
    if (parsed === undefined) return
    port = parsed
    body = lower.slice(0, colon)
  }
  if (!body || body.includes(":") || body.includes("/")) return
  if (allowWildcard && body.startsWith("*.")) {
    const host = body.slice(2)
    if (!dnsName(host, 2)) return
    return { host, port, wildcard: true, ipv6: false }
  }
  if (body.includes("*")) return
  if (/^\d+(?:\.\d+){3}$/.test(body)) {
    if (!ipv4(body)) return
    return { host: body, port, wildcard: false, ipv6: false }
  }
  if (!dnsName(body)) return
  return { host: body, port, wildcard: false, ipv6: false }
}

export function formatHostToken(token: HostToken): string {
  const name = token.wildcard ? `*.${token.host}` : token.ipv6 ? `[${token.host}]` : token.host
  return token.port === undefined ? name : `${name}:${token.port}`
}

export function parseRemote(raw: unknown): RemoteConfig {
  if (raw === undefined) return { hosts: [], allow_http_decisions: false }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("remote must be an object.")
  const body = raw as Record<string, unknown>
  const unknown = Object.keys(body).find((key) => key !== "hosts" && key !== "allow_http_decisions")
  if (unknown !== undefined) throw new Error(`remote.${unknown} is unknown.`)
  if (body.allow_http_decisions !== undefined && typeof body.allow_http_decisions !== "boolean") throw new Error("remote.allow_http_decisions must be a boolean.")
  const allow_http_decisions = body.allow_http_decisions === true
  if (body.hosts === undefined) return { hosts: [], allow_http_decisions }
  if (!Array.isArray(body.hosts)) throw new Error("remote.hosts must be an array of hostnames.")
  const hosts: string[] = []
  for (const entry of body.hosts) {
    const token = typeof entry === "string" ? parseHostToken(entry, true) : undefined
    if (!token) throw new Error("remote.hosts must be an array of hostnames.")
    const host = formatHostToken(token)
    if (!hosts.includes(host)) hosts.push(host)
  }
  return { hosts, allow_http_decisions }
}

export function hasConfigFile(path: string): boolean {
  try { lstatSync(path); return true } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
    throw error
  }
}

export function parseRemoteSafe(raw: unknown, onError?: (error: Error) => void): RemoteConfig {
  try { return parseRemote(raw) } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error))
    if (!onError) throw err
    onError(err)
    return { hosts: [], allow_http_decisions: false }
  }
}

export function loadRemoteConfig(boardDir: string): RemoteConfig | undefined {
  const path = join(boardDir, "config.yaml")
  try { if (!hasConfigFile(path)) return { hosts: [], allow_http_decisions: false } } catch { return }
  let raw: unknown
  try { raw = parse(readFileSync(path, "utf8"), { prettyErrors: false }) } catch { return }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return
  try { return parseRemote((raw as { remote?: unknown }).remote) } catch { return }
}

export function loadRemoteHosts(boardDir: string): string[] | undefined {
  return loadRemoteConfig(boardDir)?.hosts
}

function configYamlStamp(path: string): string {
  try {
    const st = statSync(path, { bigint: true })
    return `f:${st.ino}:${st.ctimeNs}:${st.mtimeNs}:${st.size}`
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    try {
      const st = lstatSync(path, { bigint: true })
      return `u:${st.ino}:${st.ctimeNs}:${st.mtimeNs}`
    } catch (inner) {
      const innerCode = (inner as NodeJS.ErrnoException).code
      if (innerCode === "ENOENT") return "missing"
      return `err:${innerCode ?? code ?? ""}`
    }
  }
}

export function configYamlChanged(boardDir: string, stamp: { v: string }): boolean {
  const next = configYamlStamp(join(boardDir, "config.yaml"))
  if (next === stamp.v) return false
  stamp.v = next
  return true
}
