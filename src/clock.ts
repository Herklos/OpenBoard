const partsOf = (at: Date, timeZone?: string) => Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short", timeZone,
}).formatToParts(at).map((part) => [part.type, part.value]))

const stamp = (at: Date, includeDate: boolean, timeZone?: string) => {
  const p = partsOf(at, timeZone)
  const zone = timeZone === "UTC" ? "UTC" : p.timeZoneName
  return `${includeDate ? `${p.year}-${p.month}-${p.day} ` : ""}${p.hour}:${p.minute} ${zone}`
}

/** HH:MM UTC. Unparseable input is returned as is. Projections use this so verify does not depend on the zone. */
export function utcTime(iso: string, includeDate = false): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return iso
  return stamp(at, includeDate, "UTC")
}

/** Local HH:MM with the zone abbreviation, then UTC when it differs, as in `21:01 CET (20:01 UTC)`. Unparseable input is returned as is. */
export function localTime(iso: string, includeDate = false): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return iso
  const local = stamp(at, includeDate)
  const utc = stamp(at, includeDate, "UTC")
  return local === utc ? local : `${local} (${stamp(at, false, "UTC")})`
}

export function localDayStart(at: Date): number {
  return new Date(at).setHours(0, 0, 0, 0)
}
