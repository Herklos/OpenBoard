import type { IncomingMessage } from "node:http"
import { dnsName, parseHostToken, type HostToken } from "./config.ts"

const PROXY = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-forwarded-port", "x-real-ip", "forwarded", "via"]

function matches(pattern: HostToken, incoming: HostToken): boolean {
  if (pattern.port !== undefined && pattern.port !== incoming.port) return false
  if (!pattern.wildcard) return pattern.host === incoming.host && pattern.ipv6 === incoming.ipv6
  if (incoming.ipv6 || !dnsName(incoming.host)) return false
  const suffix = `.${pattern.host}`
  if (!incoming.host.endsWith(suffix)) return false
  return dnsName(incoming.host.slice(0, -suffix.length))
}

export function isLoopbackHost(value: string | undefined, bound: number, bindHost: string): boolean {
  if (!value) return false
  if (value === `127.0.0.1:${bound}` || value === `localhost:${bound}` || value === `${bindHost}:${bound}`) return true
  return bindHost.includes(":") && value === `[${bindHost}]:${bound}`
}

export function isLocalRequest(headers: IncomingMessage["headers"], bound: number, bindHost: string): boolean {
  const value = typeof headers.host === "string" ? headers.host : undefined
  if (!isLoopbackHost(value, bound, bindHost)) return false
  if (PROXY.some((name) => headers[name] !== undefined)) return false
  return !Object.keys(headers).some((name) => name.startsWith("tailscale-"))
}

export function isAllowedHost(value: string | undefined, bound: number, bindHost: string, remoteHosts: readonly string[]): boolean {
  if (isLoopbackHost(value, bound, bindHost)) return true
  if (!value || remoteHosts.length === 0) return false
  const incoming = parseHostToken(value, false)
  if (!incoming) return false
  return remoteHosts.some((entry) => {
    const pattern = parseHostToken(entry, true)
    return pattern ? matches(pattern, incoming) : false
  })
}

function headerText(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : Array.isArray(value) ? value[0] : undefined
}

function forwardedAuthorities(headers: IncomingMessage["headers"]): string[] {
  const found: string[] = []
  const direct = headerText(headers["x-forwarded-host"])
  if (direct !== undefined) found.push(direct.split(",")[0]?.trim() ?? "")
  const forwarded = headerText(headers.forwarded)
  if (forwarded !== undefined) {
    const match = /(?:^|;)\s*host=\s*("?)([^";]+)\1/i.exec(forwarded.split(",")[0] ?? "")
    if (match) found.push(match[2].trim())
  }
  return found
}

export function isAllowedRequest(headers: IncomingMessage["headers"], bound: number, bindHost: string, remoteHosts: readonly string[]): boolean {
  const host = typeof headers.host === "string" ? headers.host : undefined
  if (!isAllowedHost(host, bound, bindHost, remoteHosts)) return false
  return forwardedAuthorities(headers).every((value) => isAllowedHost(value, bound, bindHost, remoteHosts))
}
