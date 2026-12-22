export function cardQueryAfterSwitch(search: string, pending: string | null): string {
  const sp = new URLSearchParams(search)
  if (pending) sp.set("card", pending)
  else sp.delete("card")
  return sp.toString()
}
