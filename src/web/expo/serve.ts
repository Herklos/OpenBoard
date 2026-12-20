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

const encodingAllowed = (header: string | string[] | undefined, name: string) =>
  (Array.isArray(header) ? header.join(",") : header ?? "").toLowerCase().split(",").some((part) => {
    const [token, ...params] = part.trim().split(";").map((piece) => piece.trim())
    if (token !== name) return false
    const q = params.find((piece) => piece.startsWith("q="))
    return q === undefined || Number(q.slice(2)) !== 0
  })

type PageAsset = { type: string; body: string }

export function serveLegacy(res: ServerResponse, path: string, pageAssets: Record<string, PageAsset>, send: (res: ServerResponse, status: number, body: string, type: string) => void): boolean {
  const serveKey = (key: string) => {
    const asset = pageAssets[key]
    if (!asset) return false
    send(res, 200, asset.body, asset.type)
    return true
  }
  if (path === "/legacy" || path === "/legacy/") return serveKey("/")
  if (path.startsWith("/legacy/") && Object.hasOwn(pageAssets, path.slice("/legacy".length))) return serveKey(path.slice("/legacy".length))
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
    const rest = path.slice(2).replace(/^[\/\\]+/, "")
    const target = path === "/x" || path === "/x/" ? "/" : `/${rest}`
    finish(req, res, 302, {
      Location: `${target}${search}`,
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
  const eligible = compressible(asset.type) && raw.length > 1024
  const encoding = req.headers["accept-encoding"]
  const coded = !eligible ? "" : encodingAllowed(encoding, "br") ? "br" : encodingAllowed(encoding, "gzip") ? "gzip" : ""
  const payload = payloadFor(bundle, found.key, raw, coded)
  finish(req, res, found.status, {
    "Content-Type": asset.type,
    "Cache-Control": found.key.startsWith("/_expo/static/") ? "public, max-age=31536000, immutable" : "no-store",
    "Content-Security-Policy": buildExpoCsp(bundle.csp),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ...(eligible ? { Vary: "Accept-Encoding" } : {}),
    ...(coded ? { "Content-Encoding": coded } : {}),
  }, payload)
  return true
}
