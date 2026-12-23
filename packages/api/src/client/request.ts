import type { ActionResult, TokenSource } from "../contract/types.ts"
import { ApiError, httpError, isAbortError } from "./errors.ts"

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export type ClientOptions = {
  baseUrl: string
  token?: TokenSource
  fetch?: FetchLike
  timeoutMs?: number
}

export function normalizeBase(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "")
}

export function resolveToken(token: TokenSource | undefined): string | null {
  const value = typeof token === "function" ? token() : token
  return value ? value : null
}

function authHeaders(token: TokenSource | undefined, json: boolean): Headers {
  const headers = new Headers()
  const bearer = resolveToken(token)
  if (bearer) headers.set("authorization", `Bearer ${bearer}`)
  if (json) headers.set("content-type", "application/json")
  return headers
}

type CallInit = { json?: unknown; signal?: AbortSignal; action?: boolean; redirect?: RequestRedirect }

export type Transport = {
  baseUrl: string
  fetch: FetchLike
  token: TokenSource | undefined
  request<T>(method: string, path: string, init?: CallInit): Promise<T>
}

async function readJson(res: Response): Promise<{ ok: true; value: unknown } | { ok: false }> {
  const text = await res.text()
  if (!text) return { ok: true, value: {} }
  try {
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch {
    return { ok: false }
  }
}

function transportFailure(error: unknown, signal: AbortSignal | undefined, timedOut: boolean): ApiError {
  if (error instanceof ApiError) return error
  if (signal?.aborted) return new ApiError("aborted", false, "aborted")
  if (timedOut) return new ApiError("timeout", true, "timeout")
  if (isAbortError(error)) return new ApiError("aborted", false, "aborted")
  return new ApiError("network", true, error instanceof Error ? error.message : "network")
}

export function actionResult(status: number, body: unknown): ActionResult {
  const record = body && typeof body === "object" ? body as Record<string, unknown> : {}
  const sentence = typeof record.sentence === "string" ? record.sentence : ""
  const code = typeof record.code === "string" && record.code ? record.code : typeof record.error === "string" ? record.error : ""
  const next = typeof record.next === "string" ? record.next : ""
  const requestId = typeof record.requestId === "string" ? record.requestId : ""
  const queued = typeof record.queued === "string" ? record.queued : ""
  const message = typeof record.message === "string" ? record.message : ""
  const outcome = status === 202 ? "queued" : sentence || message || (typeof record.error === "string" ? record.error : String(status))
  return {
    status,
    outcome,
    ...(queued ? { queued } : {}),
    ...(typeof record.warning === "string" ? { warning: record.warning } : {}),
    ...(code ? { code } : {}),
    ...(sentence ? { sentence } : {}),
    ...(next ? { next } : {}),
    ...(requestId ? { requestId } : {}),
  }
}

export function createTransport(options: ClientOptions): Transport {
  const baseUrl = normalizeBase(options.baseUrl)
  const fetchImpl = () => options.fetch ?? fetch
  return {
    baseUrl,
    get fetch() { return fetchImpl() },
    token: options.token,
    async request<T>(method: string, path: string, init?: CallInit): Promise<T> {
      const controller = new AbortController()
      let timedOut = false
      const timer = options.timeoutMs === undefined ? undefined : setTimeout(() => {
        timedOut = true
        controller.abort()
      }, options.timeoutMs)
      const onAbort = () => controller.abort()
      init?.signal?.addEventListener("abort", onAbort)
      if (init?.signal?.aborted) controller.abort()
      try {
        const hasBody = init?.json !== undefined
        let res: Response
        try {
          res = await fetchImpl()(`${baseUrl}${path}`, {
            method,
            headers: authHeaders(options.token, hasBody),
            body: hasBody ? JSON.stringify(init.json) : undefined,
            signal: controller.signal,
            ...(init?.redirect ? { redirect: init.redirect } : {}),
          })
        } catch (error) {
          throw transportFailure(error, init?.signal, timedOut)
        }
        let parsed: Awaited<ReturnType<typeof readJson>>
        try {
          if (controller.signal.aborted) throw Object.assign(new Error("The operation was aborted"), { name: "AbortError" })
          parsed = await readJson(res)
        } catch (error) {
          throw transportFailure(error, init?.signal, timedOut)
        }
        if (!parsed.ok) throw new ApiError("invalid_json", false, "invalid_json", res.status)
        if (init?.action && res.status === 403) {
          const err = httpError(res.status, parsed.value)
          if (err.kind === "http_read_only" || err.kind === "http_decisions_disabled" || err.kind === "scope") throw err
        }
        if (init?.action) return actionResult(res.status, parsed.value) as T
        if (!res.ok) throw httpError(res.status, parsed.value)
        return parsed.value as T
      } finally {
        if (timer !== undefined) clearTimeout(timer)
        init?.signal?.removeEventListener("abort", onAbort)
      }
    },
  }
}
