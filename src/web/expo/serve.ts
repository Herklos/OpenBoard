import type { IncomingMessage, ServerResponse } from "node:http"
import { brotliCompressSync, constants, gzipSync } from "node:zlib"
import { loadExpoBundle, type ExpoAsset, type ExpoBundle } from "./assets.ts"
import { buildExpoCsp } from "./csp.ts"

const NONE = "default-src 'none'; frame-ancestors 'none'"

const finish = (req: IncomingMessage, res: ServerResponse, status: number, headers: Record<string, string | number>, payload: Buffer) => {
  res.writeHead(status, { ...headers, "Content-Length": String(payload.length) })
  if (req.method === "HEAD") res.end()
  else res.end(payload)
}

const plain = (req: IncomingMessage, res: ServerResponse, status: number, body: string) => {
  finish(req, res, status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": NONE,
  }, Buffer.from(body))
}

const compressible = (type: string) => type.startsWith("text/") || type.includes("javascript") || type.includes("json") || type.includes("svg")

const compressed = new WeakMap<ExpoBundle, Map<string, Buffer>>()

const payloadFor = (bundle: ExpoBundle, key: string, raw: Buffer, coded: string) => {
  if (!coded) return raw
  let byKey = compressed.get(bundle)
  if (!byKey) compressed.set(bundle, byKey = new Map())
  const cacheKey = `${key}:${coded}`
  const hit = byKey.get(cacheKey)
  if (hit) return hit
  const payload = coded === "br"
    ? brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } })
    : gzipSync(raw)
  byKey.set(cacheKey, payload)
  return payload
}

const CODINGS = ["br", "gzip", "identity"] as const

const codingQ = (header: string, name: string) => {
  let star: number | null = null
  let specific: number | null = null
  for (const part of header.split(",")) {
    const [token, ...params] = part.trim().split(";").map((piece) => piece.trim())
    if (!token) continue
    const raw = params.find((piece) => piece.startsWith("q="))
    const q = raw === undefined ? 1 : Number(raw.slice(2))
    const value = Number.isFinite(q) ? q : 0
    if (token === "*") star = value
    else if (token === name) specific = value
  }
  if (specific !== null) return specific
  if (star !== null) return star
  return name === "identity" ? 1 : 0
}

const negotiateEncoding = (header: string | string[] | undefined): "br" | "gzip" | "" | "none" => {
  const text = (Array.isArray(header) ? header.join(",") : header ?? "").toLowerCase()
  let best: (typeof CODINGS)[number] | null = null
  let bestQ = 0
  for (const name of CODINGS) {
    const q = codingQ(text, name)
    if (q > bestQ) {
      best = name
      bestQ = q
    }
  }
  if (!best) return "none"
  return best === "identity" ? "" : best
}

type PageAsset = { type: string; body: string }

export function serveLegacy(res: ServerResponse, path: string, pageAssets: Record<string, PageAsset>, send: (res: ServerResponse, status: number, body: string, type: string) => void): boolean {
  const serveKey = (key: string) => {
    const asset = pageAssets[key]
    if (!asset) return false
    send(res, 200, asset.body, asset.type)
    return true
  }
  if (path === "/legacy" || path === "/legacy/") return serveKey("/")
  if (path.startsWith("/legacy/")) {
    const key = path.slice("/legacy".length)
    if (Object.hasOwn(pageAssets, key)) return serveKey(key)
    return serveKey("/")
  }
  if (path !== "/" && Object.hasOwn(pageAssets, path)) return serveKey(path)
  return false
}

const resolveAsset = (assets: Record<string, ExpoAsset>, subPath: string): { status: number; key: string } | null => {
  if (subPath === "/" && Object.hasOwn(assets, "/index.html")) return { status: 200, key: "/index.html" }
  if (subPath !== "/" && Object.hasOwn(assets, subPath)) return { status: 200, key: subPath }
  const trimmed = subPath.endsWith("/") ? subPath.slice(0, -1) : subPath
  const name = trimmed.slice(trimmed.lastIndexOf("/") + 1)
  if (trimmed && !name.includes(".")) {
    if (Object.hasOwn(assets, `${trimmed}.html`)) return { status: 200, key: `${trimmed}.html` }
    if (Object.hasOwn(assets, `${trimmed}/index.html`)) return { status: 200, key: `${trimmed}/index.html` }
  }
  if (Object.hasOwn(assets, "/+not-found.html")) return { status: 404, key: "/+not-found.html" }
  return null
}

export function serveExpo(req: IncomingMessage, res: ServerResponse, path: string, load: () => ExpoBundle | null = loadExpoBundle): boolean {
  if (path === "/api" || path.startsWith("/api/")) return false
  if (path === "/x" || path === "/x/" || path.startsWith("/x/")) {
    const url = req.url ?? ""
    const q = url.indexOf("?")
    const search = q === -1 ? "" : url.slice(q)
    finish(req, res, 302, {
      Location: `/${search}`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": NONE,
    }, Buffer.alloc(0))
    return true
  }
  const bundle = load()
  if (!bundle) {
    plain(req, res, 503, "Expo bundle not built")
    return true
  }
  const found = resolveAsset(bundle.assets, path)
  if (!found) {
    plain(req, res, 404, "Not found")
    return true
  }
  const asset = bundle.assets[found.key]!
  const raw = Buffer.from(asset.body, asset.encoding)
  const canCompress = compressible(asset.type)
  const encoding = req.headers["accept-encoding"]
  const text = (Array.isArray(encoding) ? encoding.join(",") : encoding ?? "").toLowerCase()
  const picked = negotiateEncoding(encoding)
  const identityRejected = text.length > 0 && codingQ(text, "identity") === 0
  if (picked === "none" || (picked && !canCompress) || (!picked && identityRejected && !canCompress)) {
    plain(req, res, 406, "Not acceptable")
    return true
  }
  const coded = canCompress ? picked : ""
  const payload = payloadFor(bundle, found.key, raw, coded)
  finish(req, res, found.status, {
    "Content-Type": asset.type,
    "Cache-Control": found.key.startsWith("/_expo/static/") ? "public, max-age=31536000, immutable" : "no-store",
    "Content-Security-Policy": buildExpoCsp(bundle.csp),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ...(canCompress ? { Vary: "Accept-Encoding" } : {}),
    ...(coded ? { "Content-Encoding": coded } : {}),
  }, payload)
  return true
}
