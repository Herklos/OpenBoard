const zoned = () => new Intl.DateTimeFormat("en-GB", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" })

/** HH:MM and the zone abbreviation of the machine's zone, with the date when asked. Unparseable input is returned as is. */
export function localTime(iso: string, includeDate = false): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return iso
  const p = Object.fromEntries(zoned().formatToParts(at).map((part) => [part.type, part.value]))
  return `${includeDate ? `${p.year}-${p.month}-${p.day} ` : ""}${p.hour}:${p.minute} ${p.timeZoneName}`
}
