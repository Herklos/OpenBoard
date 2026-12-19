export type PollOptions = {
  intervalMs: number
  maxBackoffMs?: number
  signal?: AbortSignal
  poll: () => Promise<unknown> | unknown
  onError?: (error: unknown) => void
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted || ms <= 0) {
      resolve()
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", finish)
      resolve()
    }, ms)
    const finish = () => {
      clearTimeout(timer)
      resolve()
    }
    signal?.addEventListener("abort", finish, { once: true })
  })
}

export function subscribePoll(options: PollOptions): Promise<void> {
  const max = options.maxBackoffMs ?? options.intervalMs
  return (async () => {
    let failures = 0
    while (!options.signal?.aborted) {
      try {
        await options.poll()
        failures = 0
      } catch (error) {
        if (options.signal?.aborted) return
        failures += 1
        options.onError?.(error)
      }
      if (options.signal?.aborted) return
      const wait = failures === 0 ? options.intervalMs : Math.min(max, options.intervalMs * 2 ** failures)
      await sleep(wait, options.signal)
    }
  })()
}
