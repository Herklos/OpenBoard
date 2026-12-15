export function isQueuedStalled(depositAt: number, now: number, writerAlive: boolean): boolean {
  return !writerAlive || now - depositAt > 30_000
}
