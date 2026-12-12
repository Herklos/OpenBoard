export const DOMAIN_ALIASES = { code: "engineering", pm: "projects" } as const

export function canonicalDomain(name: string): string {
  return Object.hasOwn(DOMAIN_ALIASES, name) ? DOMAIN_ALIASES[name as keyof typeof DOMAIN_ALIASES] : name
}

export function resolveInstalled(keys: readonly string[], name: string): string {
  if (keys.includes(name)) return name
  const canonical = canonicalDomain(name)
  return keys.find((key) => canonicalDomain(key) === canonical) ?? canonical
}
