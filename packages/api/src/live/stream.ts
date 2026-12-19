import type { BoardLiveEvent, LiveState, TokenSource } from "../contract/types.ts"
import { ApiError, classifyError, httpError } from "../client/errors.ts"
import { normalizeBase, resolveToken, type FetchLike } from "../client/request.ts"
import { createSseParser, decodeBoardEvent } from "./sse-parser.ts"
import { sleep, subscribePoll } from "./poll.ts"

export type StreamOptions = {
  baseUrl: string
  token?: TokenSource
  after?: number
  retryMs?: number
  maxRetryMs?: number
  signal?: AbortSignal
  fetch?: FetchLike
  onEvent: (event: BoardLiveEvent) => void
  onState?: (state: LiveState) => void
  onError?: (error: ApiError) => void
}

async function readJsonBody(res: Response): Promise<unknown> {
  try {
    const text = await res.text()
    return text ? JSON.parse(text) as unknown : {}
  } catch {
    return {}
  }
}

function streamPath(after: number | undefined): string {
  return after === undefined ? "/api/stream" : `/api/stream?after=${after}`
}

function streamUrl(baseUrl: string, after: number | undefined): string {
  return `${normalizeBase(baseUrl)}${streamPath(after)}`
}

async function releaseBody(res: Response | undefined): Promise<void> {
  const body = res?.body
  if (!body) return
  try {
    await body.cancel()
  } catch {
    try {
      await body.getReader().cancel()
    } catch {
      /* already released */
    }
  }
}

function authStop(error: ApiError): boolean {
  return error.kind === "unauthorized" || error.kind === "revoked" || error.kind === "expired"
}

function fallBack(options: LiveOptions): Promise<void> {
  return subscribePoll({
    intervalMs: options.intervalMs ?? 2000,
    maxBackoffMs: options.maxBackoffMs,
    signal: options.signal,
    poll: () => options.onPoll?.(),
    onError: (error) => { if (options.onError && error instanceof ApiError) options.onError(error) },
  })
}

async function pump(body: ReadableStream<Uint8Array>, signal: AbortSignal | undefined, onFrame: (event: BoardLiveEvent) => void): Promise<void> {
  const reader = body.getReader()
  const parser = createSseParser()
  const cancel = () => { void reader.cancel().catch(() => undefined) }
  if (!signal?.aborted) signal?.addEventListener("abort", cancel)
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      for (const frame of parser.push(value)) {
        const event = decodeBoardEvent(frame)
        if (!event) continue
        onFrame(event)
        if (signal?.aborted) {
          await reader.cancel().catch(() => undefined)
          return
        }
      }
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    if (!signal?.aborted) throw error
  } finally {
    signal?.removeEventListener("abort", cancel)
  }
}

export function subscribeStream(options: StreamOptions): Promise<void> {
  const fetchImpl = options.fetch ?? fetch
  const base = normalizeBase(options.baseUrl)
  let after = options.after
  let delay = options.retryMs ?? 1000
  const max = options.maxRetryMs ?? Math.max(delay, 30_000)
  return (async () => {
    try {
      while (!options.signal?.aborted) {
        let res: Response
        try {
          const headers = new Headers()
          const token = resolveToken(options.token)
          if (token) headers.set("authorization", `Bearer ${token}`)
          res = await fetchImpl(streamUrl(base, after), { headers, signal: options.signal })
        } catch (error) {
          if (options.signal?.aborted) break
          options.onError?.(classifyError(error, streamPath(after)))
          options.onState?.("retry")
          await sleep(delay, options.signal)
          delay = Math.min(max, delay * 2)
          continue
        }
        if (!res.ok) {
          const err = httpError(res.status, await readJsonBody(res))
          options.onError?.(err)
          if (!err.retryable || options.signal?.aborted) break
          options.onState?.("retry")
          await sleep(delay, options.signal)
          delay = Math.min(max, delay * 2)
          continue
        }
        options.onState?.("open")
        delay = options.retryMs ?? 1000
        if (res.body) {
          try {
            await pump(res.body, options.signal, (event) => {
              if (event.type === "hello" || event.type === "reset" || event.type === "changed") after = event.seq
              options.onEvent(event)
            })
          } catch (error) {
            if (options.signal?.aborted) break
            options.onError?.(classifyError(error, streamPath(after)))
          }
        }
        if (options.signal?.aborted) break
        options.onState?.("retry")
        await sleep(delay, options.signal)
        delay = Math.min(max, delay * 2)
      }
    } finally {
      options.onState?.("closed")
    }
  })()
}

export type LiveOptions = StreamOptions & {
  intervalMs?: number
  maxBackoffMs?: number
  onPoll?: () => Promise<unknown> | unknown
}

export function subscribeLive(options: LiveOptions): Promise<void> {
  const fetchImpl = options.fetch ?? fetch
  const base = normalizeBase(options.baseUrl)
  return (async () => {
    if (options.signal?.aborted) {
      options.onState?.("closed")
      return
    }
    let res: Response | undefined
    try {
      const headers = new Headers()
      const token = resolveToken(options.token)
      if (token) headers.set("authorization", `Bearer ${token}`)
      res = await fetchImpl(streamUrl(base, options.after), { headers, signal: options.signal })
    } catch (error) {
      if (options.signal?.aborted) {
        options.onState?.("closed")
        return
      }
      options.onError?.(classifyError(error, streamPath(options.after)))
    }
    if (options.signal?.aborted) {
      await releaseBody(res)
      options.onState?.("closed")
      return
    }
    if (res && !res.ok) {
      const err = httpError(res.status, await readJsonBody(res))
      options.onError?.(err)
      await releaseBody(res)
      if (authStop(err)) {
        options.onState?.("closed")
        return
      }
      await fallBack(options)
      options.onState?.("closed")
      return
    }
    if (res?.ok && res.body) {
      let skip = true
      const opened = res
      const userFetch = fetchImpl
      await subscribeStream({
        ...options,
        fetch: (input, init) => {
          if (skip) {
            skip = false
            return Promise.resolve(opened)
          }
          return userFetch(input, init)
        },
      })
      return
    }
    if (res) options.onError?.(new ApiError("network", true, "stream body unavailable"))
    await releaseBody(res)
    await fallBack(options)
    options.onState?.("closed")
  })()
}
