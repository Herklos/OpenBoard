const MODEL = /^[^/\s]+\/\S+$/

export function isProviderKey(key: string): boolean {
  return key === "providers" || /^roles\.[a-z][a-z0-9_-]*\.providers$/.test(key)
}

export function providerProblem(change: { key: string; value?: unknown; reset?: boolean }): string | undefined {
  if (!isProviderKey(change.key) || change.reset || change.value === null) return
  const value = change.value
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string" && MODEL.test(item)))
    return `${change.key} must be a list of provider/model strings`
  const next: string[] = []
  for (const item of value) if (!next.includes(item)) next.push(item)
  change.value = next
}
