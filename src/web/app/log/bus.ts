import { signal } from "@preact/signals"
import type { LogLine } from "../../../session-log/types.ts"

export type LogBusEvent = { session: string; from: number; next: number; lines: LogLine[] }

export const logEvents = signal<LogBusEvent | null>(null)

export function takeLog(part: string): void {
  const raw = /^data: (.*)$/m.exec(part)?.[1]
  if (!raw) return
  try { logEvents.value = JSON.parse(raw) as LogBusEvent } catch { /* ignore a bad event */ }
}
