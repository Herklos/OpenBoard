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

function fallback(rows: RouteRow[]): ResolvedRoute {
  const picked = rows.find((row) => row.scope !== "global") ?? rows[0]
  const tab = picked?.screens[0]
  if (tab?.builtin === "home") {
    return { key: "home", name: "Home", domain: picked?.name ?? "", newKind: picked?.defaultNew ?? "" }
  }
  return {
    key: tab && picked ? `domain:${picked.name}:${tab.id}` : "home",
    name: tab?.title ?? "Home",
    domain: picked?.name ?? "",
    newKind: tab?.kind ?? picked?.defaultNew ?? "",
  }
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
    const domain = domainParam || rows.find((row) => row.scope !== "global")?.name || ""
    const row = rows.find((item) => item.name === domain)
    return { key: screen, name: GLOBALS[screen], domain, newKind: row?.defaultNew ?? "" }
  }
  const picked = rows.find((row) => row.name === domainParam) ?? rows.find((row) => row.scope !== "global") ?? rows[0]
  const tab = picked?.screens.find((item) => item.id === dscreen) ?? picked?.screens[0]
  if (tab?.builtin === "home") {
    return { key: "home", name: "Home", domain: picked?.name ?? "", newKind: picked?.defaultNew ?? "" }
  }
  return {
    key: tab && picked ? `domain:${picked.name}:${tab.id}` : "home",
    name: tab?.title ?? "Home",
    domain: picked?.name ?? "",
    newKind: tab?.kind ?? picked?.defaultNew ?? "",
  }
}
