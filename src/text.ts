const LINE_BREAK = /\r\n|[\r\n\u0085\u2028\u2029]/g

/** Join lines with a space. A string with no break is returned unchanged. */
export function oneLine(text: string): string {
  const flat = text.replace(LINE_BREAK, " ")
  return flat === text ? text : flat.trim()
}

export function countPhrase(n: number, one: string): string {
  return `${n} ${n === 1 ? one : `${one}s`}`
}

export function stepPhrase(n: number): string {
  return countPhrase(n, "step")
}

export function formatCost(n: number): string {
  if (n !== 0 && Math.abs(n) < 0.01) return `${n < 0 ? "-" : ""}<$0.01`
  return `$${n.toFixed(2)}`
}

export function formatTokenCount(n: number): string {
  const sign = n < 0 ? "-" : ""
  const abs = Math.abs(Math.trunc(n))
  if (abs < 1000) return String(Math.trunc(n))
  const unit = abs < 1_000_000 ? 1000 : 1_000_000
  const suffix = unit === 1000 ? "k" : "M"
  const scaled = Math.round((abs / unit) * 10) / 10
  if (suffix === "k" && scaled >= 1000) return `${sign}1M`
  const text = Number.isInteger(scaled) ? String(scaled) : scaled.toFixed(1)
  return `${sign}${text}${suffix}`
}

/** Cut to at most max UTF-16 units without leaving half of a surrogate pair. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const end = max > 0 && text.charCodeAt(max - 1) >= 0xd800 && text.charCodeAt(max - 1) <= 0xdbff ? max - 1 : max
  return text.slice(0, end)
}
