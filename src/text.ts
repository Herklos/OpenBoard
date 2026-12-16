const LINE_BREAK = /\r\n|[\r\n\u0085\u2028\u2029]/g

/** Join lines with a space. A string with no break is returned unchanged. */
export function oneLine(text: string): string {
  const flat = text.replace(LINE_BREAK, " ")
  return flat === text ? text : flat.trim()
}

export function countPhrase(n: number, one: string): string {
  return `${formatTokenCount(n)} ${n === 1 ? one : `${one}s`}`
}

export function stepPhrase(n: number): string {
  return countPhrase(n, "step")
}

export function stepTitle(step: string): string {
  const name = (step.split(".").pop() ?? step).replace(/_/g, " ").trim().toLowerCase()
  if (!name) return ""
  return name.charAt(0).toUpperCase() + name.slice(1)
}

export function stepChip(step: string, state: string): string {
  const label = stepTitle(step)
  if (!label || label.toLowerCase() === state.trim().toLowerCase()) return ""
  return label
}

export function formatCost(n: number): string {
  if (n !== 0 && Math.abs(n) < 0.01) return `${n < 0 ? "-" : ""}<$0.01`
  return `$${n.toFixed(2)}`
}

const COUNT_SUFFIX = ["", "k", "M", "B", "T"]

function countDigits(scaled: number): string {
  const digits = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2
  const factor = 10 ** digits
  const shown = Math.floor(scaled * factor) / factor
  if (digits === 0 || Number.isInteger(shown)) return String(shown)
  return shown.toFixed(digits).replace(/0+$/, "").replace(/\.$/, "")
}

export function formatTokenCount(n: number): string {
  if (!Number.isFinite(n)) return String(n)
  const sign = n < 0 ? "-" : ""
  let value = Math.abs(Math.trunc(n))
  let tier = 0
  while (value >= 1000 && tier < COUNT_SUFFIX.length - 1) {
    const scaled = value / 1000
    const digits = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2
    const rounded = Math.round(scaled * 10 ** digits) / 10 ** digits
    if (rounded >= 1000) {
      value = rounded
      tier++
      continue
    }
    return `${sign}${countDigits(scaled)}${COUNT_SUFFIX[tier + 1]}`
  }
  return `${sign}${value}${COUNT_SUFFIX[tier]}`
}

/** Cut to at most max UTF-16 units without leaving half of a surrogate pair. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const end = max > 0 && text.charCodeAt(max - 1) >= 0xd800 && text.charCodeAt(max - 1) <= 0xdbff ? max - 1 : max
  return text.slice(0, end)
}
