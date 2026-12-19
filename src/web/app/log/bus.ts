import { signal } from "@preact/signals"
import type { LogLine } from "../../../session-log/types.ts"

export type LogBusEvent = { session: string; from: number; next: number; lines: LogLine[]; gen?: string }

export const logHello = signal(0)
const ears = new Set<(event: LogBusEvent) => void>()

export const onLog = (fn: (event: LogBusEvent) => void): (() => void) => (ears.add(fn), () => { ears.delete(fn) })

export function takeLog(part: string): void {
  if (/^event: hello/m.test(part)) { logHello.value += 1; return }
  const raw = /^data: (.*)/m.exec(part)?.[1]
  if (raw) try { const event = JSON.parse(raw) as LogBusEvent; for (const fn of ears) fn(event) } catch { /* bad event */ }
}
