import type { IncomingMessage } from "node:http"
import { dnsName, parseHostToken, type HostToken } from "./config.ts"

const FORWARDED = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "forwarded"]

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
  return FORWARDED.every((name) => headers[name] === undefined)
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
