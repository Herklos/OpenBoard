import { createHash, timingSafeEqual } from "node:crypto"
import type { IncomingMessage } from "node:http"
import { dnsName, parseHostToken, type HostToken } from "./config.ts"

const PROXY = ["x-real-ip", "forwarded", "via", "cf-connecting-ip", "true-client-ip", "fly-client-ip", "x-openboard-proxy-token"]

function isIpv4Loopback(host: string): boolean {
  const parts = host.split(".")
  return parts.length === 4 && parts[0] === "127" && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

export function isLoopbackAddr(addr: string): boolean {
  return addr === "::1" || isIpv4Loopback(addr) || (addr.startsWith("::ffff:") && isIpv4Loopback(addr.slice(7)))
}

function matches(pattern: HostToken, incoming: HostToken): boolean {
  if (pattern.port !== undefined && pattern.port !== incoming.port) return false
  if (!pattern.wildcard) return pattern.host === incoming.host && pattern.ipv6 === incoming.ipv6
  if (incoming.ipv6 || !dnsName(incoming.host)) return false
  const suffix = `.${pattern.host}`
  if (!incoming.host.endsWith(suffix)) return false
  return dnsName(incoming.host.slice(0, -suffix.length))
}

function isLoopbackBind(host: string): boolean {
  return host === "localhost" || host === "::1" || isIpv4Loopback(host)
}

function hasProxyHeaders(headers: IncomingMessage["headers"]): boolean {
  return Object.keys(headers).some((name) => name.startsWith("x-forwarded-") || name.startsWith("tailscale-") || PROXY.includes(name))
}

export function isLoopbackHost(value: string | undefined, bound: number, bindHost: string): boolean {
  if (!value) return false
  if (value === `127.0.0.1:${bound}` || value === `localhost:${bound}` || value === `[::1]:${bound}`) return true
  if (!isLoopbackBind(bindHost)) return false
  if (value === `${bindHost}:${bound}`) return true
  return bindHost.includes(":") && value === `[${bindHost}]:${bound}`
}

function isBindHost(value: string | undefined, bound: number, bindHost: string): boolean {
  if (!value) return false
  if (value === `${bindHost}:${bound}`) return true
  return bindHost.includes(":") && value === `[${bindHost}]:${bound}`
}

export function isLocalRequest(headers: IncomingMessage["headers"], bound: number, bindHost: string, remoteAddress?: string): boolean {
  if (remoteAddress !== undefined && !isLoopbackAddr(remoteAddress)) return false
  const value = typeof headers.host === "string" ? headers.host : undefined
  if (!isLoopbackHost(value, bound, bindHost)) return false
  return !hasProxyHeaders(headers)
}

export function matchesRemoteHost(value: string | undefined, remoteHosts: readonly string[]): boolean {
  if (!value || remoteHosts.length === 0) return false
  const incoming = parseHostToken(value, false)
  if (!incoming) return false
  return remoteHosts.some((entry) => {
    const pattern = parseHostToken(entry, true)
    return pattern ? matches(pattern, incoming) : false
  })
}

export function isAllowedHost(value: string | undefined, bound: number, bindHost: string, remoteHosts: readonly string[]): boolean {
  return isLoopbackHost(value, bound, bindHost) || isBindHost(value, bound, bindHost) || matchesRemoteHost(value, remoteHosts)
}

const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/

function headerLines(value: string | string[] | undefined): string[] | undefined {
  if (value === undefined) return []
  if (typeof value === "string") return [value]
  return value.every((item) => typeof item === "string") ? value : undefined
}

function splitDelim(value: string, delim: string): string[] | undefined {
  const parts: string[] = []
  let start = 0
  let quote = false
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === "\\") { if (i + 1 >= value.length) return; i++; continue }
    if (ch === '"') quote = !quote
    else if (ch === delim && !quote) { parts.push(value.slice(start, i)); start = i + 1 }
  }
  if (quote) return
  parts.push(value.slice(start))
  return parts
}

function forwardedValue(raw: string): string | undefined {
  if (!raw.startsWith('"')) return TOKEN.test(raw) ? raw : undefined
  if (raw.length < 2 || !raw.endsWith('"')) return
  let out = ""
  for (let i = 1; i < raw.length - 1; i++) {
    const ch = raw[i]!
    if (ch === '"') return
    if (ch !== "\\") { out += ch; continue }
    const next = raw[++i]
    if (next === undefined || i >= raw.length - 1) return
    out += next
  }
  return out
}

function xHosts(value: string | string[] | undefined): string[] | undefined {
  const lines = headerLines(value)
  if (!lines) return
  const hosts: string[] = []
  for (const line of lines) {
    for (const part of line.split(",")) {
      const host = part.trim()
      if (!host) return
      hosts.push(host)
    }
  }
  return hosts
}

function forwardedHosts(value: string | string[] | undefined): string[] | undefined {
  const lines = headerLines(value)
  if (!lines) return
  const hosts: string[] = []
  for (const line of lines) {
    const elements = splitDelim(line, ",")
    if (!elements) return
    for (const element of elements) {
      if (!element.trim()) return
      const pairs = splitDelim(element, ";")
      if (!pairs) return
      for (const pair of pairs) {
        if (!pair.trim()) return
        const eq = pair.indexOf("=")
        const key = eq > 0 ? pair.slice(0, eq).trim() : ""
        const decoded = eq > 0 ? forwardedValue(pair.slice(eq + 1).trim()) : undefined
        if (!TOKEN.test(key) || decoded === undefined) return
        if (key.toLowerCase() !== "host") continue
        if (!decoded) return
        hosts.push(decoded)
      }
    }
  }
  return hosts
}

function forwardedAuthorities(headers: IncomingMessage["headers"]): string[] | undefined {
  const direct = xHosts(headers["x-forwarded-host"])
  const forwarded = forwardedHosts(headers.forwarded)
  if (!direct || !forwarded) return
  return [...direct, ...forwarded]
}

const PROTO = /^[A-Za-z0-9][A-Za-z0-9+.-]*$/

function oneHttpsToken(value: string | string[] | undefined): boolean {
  if (typeof value !== "string") return false
  const token = value.trim()
  return token.length > 0 && !token.includes(",") && PROTO.test(token) && token.toLowerCase() === "https"
}

function oneForwardedHttps(value: string | string[] | undefined): boolean {
  if (typeof value !== "string") return false
  const elements = splitDelim(value, ",")
  if (!elements || elements.length !== 1 || !elements[0]!.trim()) return false
  const pairs = splitDelim(elements[0]!, ";")
  if (!pairs) return false
  let proto: string | undefined
  let saw = false
  for (const pair of pairs) {
    if (!pair.trim()) return false
    const eq = pair.indexOf("=")
    const key = eq > 0 ? pair.slice(0, eq).trim() : ""
    const decoded = eq > 0 ? forwardedValue(pair.slice(eq + 1).trim()) : undefined
    if (!TOKEN.test(key) || decoded === undefined) return false
    saw = true
    if (key.toLowerCase() !== "proto") continue
    if (proto !== undefined || !decoded || !PROTO.test(decoded)) return false
    proto = decoded.toLowerCase()
  }
  return saw && proto === "https"
}

function httpsProof(headers: IncomingMessage["headers"]): boolean {
  const xRaw = headers["x-forwarded-proto"]
  const fRaw = headers.forwarded
  if (xRaw === undefined && fRaw === undefined) return false
  if (xRaw !== undefined && !oneHttpsToken(xRaw)) return false
  if (fRaw !== undefined && !oneForwardedHttps(fRaw)) return false
  return true
}

function proxyPrefixed(headers: IncomingMessage["headers"]): boolean {
  return Object.keys(headers).some((name) => name.startsWith("proxy-"))
}

function headerPresent(value: string | string[] | undefined): boolean {
  if (typeof value === "string") return value.trim() !== ""
  return Array.isArray(value) && value.some((item) => item.trim() !== "")
}

function forwardedHasFor(value: string | string[] | undefined): boolean {
  if (typeof value !== "string") return false
  const elements = splitDelim(value, ",")
  if (!elements) return false
  for (const element of elements) {
    const pairs = splitDelim(element, ";")
    if (!pairs) return false
    for (const pair of pairs) {
      const eq = pair.indexOf("=")
      const key = eq > 0 ? pair.slice(0, eq).trim() : ""
      if (key.toLowerCase() !== "for") continue
      const decoded = forwardedValue(pair.slice(eq + 1).trim())
      if (decoded) return true
    }
  }
  return false
}

function hasClientForward(headers: IncomingMessage["headers"]): boolean {
  return headerPresent(headers["x-forwarded-for"]) || headerPresent(headers["x-real-ip"]) || headerPresent(headers["tailscale-user-login"]) || forwardedHasFor(headers.forwarded)
}

function proxyAuthed(headers: IncomingMessage["headers"], proxyToken: string | undefined): boolean {
  if (!proxyToken) return false
  const raw = headers["x-openboard-proxy-token"]
  if (typeof raw !== "string" || !raw) return false
  return timingSafeEqual(createHash("sha256").update(proxyToken).digest(), createHash("sha256").update(raw).digest())
}

/** Embedded IPv4 in a canonical ::ffff:hi:lo literal, or undefined. */
function mappedIpv4(host: string): string | undefined {
  const match = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host)
  if (!match) return
  const hi = Number.parseInt(match[1]!, 16)
  const lo = Number.parseInt(match[2]!, 16)
  return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`
}

/** Port-independent loopback authority: localhost, 127.0.0.0/8, ::1, or ::ffff:127.0.0.0/8. */
export function isLoopbackAuthority(value: string): boolean {
  const parsed = parseHostToken(value, false)
  if (!parsed || parsed.wildcard) return false
  if (parsed.host === "localhost") return true
  if (parsed.ipv6) {
    if (parsed.host === "::1") return true
    const embedded = mappedIpv4(parsed.host)
    return embedded !== undefined && isIpv4Loopback(embedded)
  }
  return isIpv4Loopback(parsed.host)
}

function sameAuthority(a: string, b: string): boolean {
  const left = parseHostToken(a, false)
  const right = parseHostToken(b, false)
  if (!left || !right) return false
  return left.host === right.host && left.ipv6 === right.ipv6 && left.port === right.port
}

function remoteAuthority(value: string, remoteHosts: readonly string[]): boolean {
  return matchesRemoteHost(value, remoteHosts) && !isLoopbackAuthority(value)
}

/** Verified public authority for Tailscale Serve / proxy Origin and transport checks. */
export function requestAuthority(
  headers: IncomingMessage["headers"],
  remoteHosts: readonly string[],
  bound: number,
  bindHost: string,
  unixSocket?: boolean,
): string | undefined {
  const host = typeof headers.host === "string" ? headers.host : undefined
  if (!host) return
  const forwarded = forwardedAuthorities(headers)
  if (!forwarded) return
  if (unixSocket && remoteHosts.length > 0) {
    if (isLoopbackAuthority(host) || isLoopbackHost(host, bound, bindHost)) {
      if (!forwarded.length || !forwarded.every((value) => remoteAuthority(value, remoteHosts))) return
      const first = forwarded[0]!
      if (!forwarded.every((value) => sameAuthority(value, first))) return
      return first
    }
    if (!remoteAuthority(host, remoteHosts)) return
    if (forwarded.length && !forwarded.every((value) => remoteAuthority(value, remoteHosts))) return
    return host
  }
  if (remoteHosts.length > 0) {
    if (!remoteAuthority(host, remoteHosts)) return
    if (!forwarded.every((value) => remoteAuthority(value, remoteHosts))) return
    return host
  }
  return isLoopbackHost(host, bound, bindHost) ? host : undefined
}

function remoteProxyProof(
  headers: IncomingMessage["headers"],
  bound: number,
  bindHost: string,
  remoteHosts: readonly string[],
  remoteAddress: string | undefined,
  unixSocket?: boolean,
): boolean {
  if (remoteHosts.length === 0) return false
  if (!isAllowedRequest(headers, bound, bindHost, remoteHosts, remoteAddress, unixSocket)) return false
  if (!requestAuthority(headers, remoteHosts, bound, bindHost, unixSocket)) return false
  return httpsProof(headers) && hasClientForward(headers)
}

export function exchangeTransportOk(
  headers: IncomingMessage["headers"],
  bound: number,
  bindHost: string,
  remoteHosts: readonly string[],
  remoteAddress: string | undefined,
  unixSocket?: boolean,
  proxyToken?: string,
): boolean {
  if (unixSocket) return remoteAddress === undefined && proxyAuthed(headers, proxyToken) && remoteProxyProof(headers, bound, bindHost, remoteHosts, remoteAddress, true)
  if (remoteHosts.length === 0) return isLocalRequest(headers, bound, bindHost, remoteAddress) && !proxyPrefixed(headers)
  if (!proxyAuthed(headers, proxyToken)) return false
  if (!remoteAddress || !isLoopbackAddr(remoteAddress)) return false
  return remoteProxyProof(headers, bound, bindHost, remoteHosts, remoteAddress, false)
}

export function isSecureDecisionTransport(req: IncomingMessage, remoteHosts: readonly string[], bound = 0, bindHost = "127.0.0.1", proxyToken?: string, unixSocket = false): boolean {
  if ((req.socket as { encrypted?: boolean } | undefined)?.encrypted === true) return true
  if (remoteHosts.length === 0) return false
  const remoteAddress = req.socket?.remoteAddress
  if (unixSocket) return remoteAddress === undefined && proxyAuthed(req.headers, proxyToken) && oneHttpsToken(req.headers["x-forwarded-proto"]) && remoteProxyProof(req.headers, bound, bindHost, remoteHosts, remoteAddress, true)
  if (!proxyAuthed(req.headers, proxyToken) || !remoteAddress || !isLoopbackAddr(remoteAddress)) return false
  return oneHttpsToken(req.headers["x-forwarded-proto"]) && remoteProxyProof(req.headers, bound, bindHost, remoteHosts, remoteAddress, false)
}

export function isAllowedRequest(headers: IncomingMessage["headers"], bound: number, bindHost: string, remoteHosts: readonly string[], remoteAddress?: string, unixSocket?: boolean): boolean {
  if (unixSocket && remoteAddress === undefined && remoteHosts.length > 0)
    return requestAuthority(headers, remoteHosts, bound, bindHost, true) !== undefined
  const host = typeof headers.host === "string" ? headers.host : undefined
  if (!isAllowedHost(host, bound, bindHost, remoteHosts)) return false
  const forwarded = forwardedAuthorities(headers)
  if (!forwarded || !forwarded.every((value) => isAllowedHost(value, bound, bindHost, remoteHosts))) return false
  if (isLocalRequest(headers, bound, bindHost, remoteAddress)) return true
  if (!hasProxyHeaders(headers) && isBindHost(host, bound, bindHost)) return true
  return [host, ...forwarded].some((value) => !!value && !isLoopbackHost(value, bound, bindHost) && matchesRemoteHost(value, remoteHosts))
}
