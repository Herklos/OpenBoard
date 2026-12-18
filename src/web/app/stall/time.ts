const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

function nextUtcMidnight(now: Date): Date {
  const day = now.toISOString().slice(0, 10)
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000)
}

export function formatReset(iso: string | undefined, now = new Date()): string {
  const target = iso && Number.isFinite(Date.parse(iso)) ? new Date(iso) : nextUtcMidnight(now)
  const hm = `${String(target.getHours()).padStart(2, "0")}:${String(target.getMinutes()).padStart(2, "0")}`
  const delta = target.getTime() - now.getTime()
  if (delta >= 0 && delta < 86_400_000) return hm
  return `${DAYS[target.getDay()]} ${hm}`
}

export function relativeIn(iso: string | undefined, now = new Date()): string {
  if (!iso) return ""
  const ms = Date.parse(iso) - now.getTime()
  if (!Number.isFinite(ms) || ms <= 0) return ""
  const minutes = Math.round(ms / 60_000)
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours && rest) return `in ${hours} h ${rest} min`
  if (hours) return `in ${hours} h`
  return `in ${rest} min`
}
