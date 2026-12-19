import type { BoardLiveEvent, LiveState, TokenSource } from "../contract/types.ts"
import { ApiError, httpError } from "../client/errors.ts"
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
    if (!signal?.aborted) throw error
    await reader.cancel().catch(() => undefined)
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
          res = await fetchImpl(`${base}${streamPath(after)}`, { headers, signal: options.signal })
        } catch (error) {
          if (options.signal?.aborted) break
          options.onError?.(error instanceof ApiError ? error : new ApiError("network", true, error instanceof Error ? error.message : "network"))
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
        if (res.body) {
          await pump(res.body, options.signal, (event) => {
            if (event.type === "hello" || event.type === "reset" || event.type === "changed") after = event.seq
            options.onEvent(event)
          })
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
      res = await fetchImpl(`${base}/api/stream`, { headers, signal: options.signal })
    } catch (error) {
      if (options.signal?.aborted) {
        options.onState?.("closed")
        return
      }
      options.onError?.(error instanceof ApiError ? error : new ApiError("network", true, error instanceof Error ? error.message : "network"))
    }
    if (options.signal?.aborted) {
      options.onState?.("closed")
      return
    }
    if (res?.ok && res.body) {
      let skip = true
      const userFetch = fetchImpl
      await subscribeStream({
        ...options,
        fetch: (input, init) => {
          if (skip) {
            skip = false
            return Promise.resolve(res)
          }
          return userFetch(input, init)
        },
      })
      return
    }
    if (res && !res.ok) {
      options.onError?.(httpError(res.status, await readJsonBody(res)))
      options.onState?.("closed")
      return
    }
    await subscribePoll({
      intervalMs: options.intervalMs ?? 2000,
      maxBackoffMs: options.maxBackoffMs,
      signal: options.signal,
      poll: () => options.onPoll?.(),
      onError: (error) => { if (options.onError && error instanceof ApiError) options.onError(error) },
    })
    options.onState?.("closed")
  })()
}
