import { signal } from "@preact/signals"

/** Settings raised `runner.max_sessions_per_day`. The stall strip reads this for up to 4s. */
export const limitRaise = signal<{ limit: number; ready: number } | null>(null)

/** Keep the stall strip mounted while a resume waits on the writer, then while its confirmation shows. */
export const stallHeld = signal(false)
let timer = 0

export function announceLimit(limit: number, ready: number): void {
  limitRaise.value = { limit, ready }
  window.clearTimeout(timer)
  timer = window.setTimeout(() => { limitRaise.value = null }, 4000)
}
