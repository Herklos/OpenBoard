export function cardQueryAfterSwitch(search: string, pending: string | null): string {
  const sp = new URLSearchParams(search)
  if (pending) sp.set("card", pending)
  else sp.delete("card")
  return sp.toString()
}

export type PendingInstanceIntent<T> = { value: T; instanceId: string }

export function takePendingForActive<T>(pending: PendingInstanceIntent<T> | null, activeId: string): { keep: PendingInstanceIntent<T> | null; value: T | null } {
  if (!pending) return { keep: null, value: null }
  if (pending.instanceId !== activeId) return { keep: pending, value: null }
  return { keep: null, value: pending.value }
}
