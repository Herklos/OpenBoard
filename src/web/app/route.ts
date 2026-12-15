export type RouteScreen = { id: string; title: string; builtin?: string; kind?: string }
export type RouteRow = { name: string; scope?: string; defaultNew?: string; screens: RouteScreen[] }
export type RouteCurrent = { key: string; domain: string }
export type ResolvedRoute = { key: string; name: string; domain: string; newKind: string }

const GLOBALS: Record<string, string> = {
  home: "Home",
  needs: "Needs me",
  activity: "Activity",
  stats: "Stats",
  agents: "Agents",
  states: "States",
}

function homeDomain(row: RouteRow): boolean {
  return row.screens[0]?.builtin === "home"
}

function realRow(rows: RouteRow[]): RouteRow | undefined {
  return rows.find((row) => row.scope !== "global" && !homeDomain(row))
}

function landing(row: RouteRow): RouteScreen | undefined {
  if (row.screens[0]?.builtin === "home") return row.screens.find((screen) => screen.builtin !== "home")
  return row.screens[0]
}

function screenRoute(row: RouteRow, tab: RouteScreen): ResolvedRoute {
  if (tab.builtin === "home") return { key: "home", name: "Home", domain: row.name, newKind: row.defaultNew ?? "" }
  return { key: `domain:${row.name}:${tab.id}`, name: tab.title, domain: row.name, newKind: tab.kind ?? row.defaultNew ?? "" }
}

function fallback(rows: RouteRow[]): ResolvedRoute {
  const picked = realRow(rows)
  const tab = picked ? landing(picked) : undefined
  if (picked && tab) return screenRoute(picked, tab)
  const only = rows.find((row) => row.scope !== "global") ?? rows[0]
  return { key: "home", name: "Home", domain: only?.name ?? "", newKind: only?.defaultNew ?? "" }
}

function kept(rows: RouteRow[], current: RouteCurrent): ResolvedRoute {
  if (GLOBALS[current.key]) {
    const row = rows.find((item) => item.name === current.domain)
    return { key: current.key, name: GLOBALS[current.key], domain: current.domain, newKind: row?.defaultNew ?? "" }
  }
  const match = /^domain:([^:]+):(.+)$/.exec(current.key)
  if (match) {
    const row = rows.find((item) => item.name === (current.domain || match[1]))
    const tab = row?.screens.find((screen) => screen.id === match[2])
    return { key: current.key, name: tab?.title ?? "Home", domain: current.domain, newKind: tab?.kind ?? row?.defaultNew ?? "" }
  }
  return { key: current.key, name: current.key, domain: current.domain, newKind: "" }
}

export function resolveRoute(hash: string, rows: RouteRow[], current: RouteCurrent | null): ResolvedRoute {
  const params = new URLSearchParams(hash.replace(/^#/, ""))
  const screen = params.get("screen")
  const domainParam = params.get("domain")
  const dscreen = params.get("dscreen")
  const overlay = Boolean(params.get("card") || params.get("record"))
  if (!screen && !domainParam && !dscreen) return overlay && current ? kept(rows, current) : fallback(rows)
  if (screen && GLOBALS[screen]) {
    const domain = domainParam || realRow(rows)?.name || rows.find((row) => row.scope !== "global")?.name || ""
    const row = rows.find((item) => item.name === domain)
    return { key: screen, name: GLOBALS[screen], domain, newKind: row?.defaultNew ?? "" }
  }
  const picked = domainParam ? rows.find((row) => row.name === domainParam) : undefined
  if (!picked) return fallback(rows)
  const exact = dscreen ? picked.screens.find((item) => item.id === dscreen) : undefined
  const tab = exact ?? landing(picked)
  if (picked && tab) return screenRoute(picked, tab)
  return fallback(rows)
}
