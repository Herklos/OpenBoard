const LINE_BREAK = /\r\n|[\r\n\u0085\u2028\u2029]/g

/** Join lines with a space. A string with no break is returned unchanged. */
export function oneLine(text: string): string {
  const flat = text.replace(LINE_BREAK, " ")
  return flat === text ? text : flat.trim()
}

/** Cut to at most max UTF-16 units without leaving half of a surrogate pair. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const end = max > 0 && text.charCodeAt(max - 1) >= 0xd800 && text.charCodeAt(max - 1) <= 0xdbff ? max - 1 : max
  return text.slice(0, end)
}
