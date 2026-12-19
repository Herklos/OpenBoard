import { signal } from "@preact/signals"
import type { LogLine } from "../../../session-log/types.ts"

export type LogBusEvent = { session: string; from: number; next: number; lines: LogLine[]; gen?: string }

export const logHello = signal(0)
const ears = new Set<(event: LogBusEvent) => void>()

export function onLog(fn: (event: LogBusEvent) => void): () => void {
  ears.add(fn)
  return () => { ears.delete(fn) }
}

export function takeLog(part: string): void {
  if (/^event: hello\b/m.test(part)) { logHello.value += 1; return }
  const raw = /^data: (.*)$/m.exec(part)?.[1]
  if (!raw) return
  try {
    const event = JSON.parse(raw) as LogBusEvent
    for (const fn of ears) fn(event)
  } catch { /* ignore a bad event */ }
}
