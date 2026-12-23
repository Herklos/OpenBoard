import type { NavMode } from "../../theme/viewport"

export type NavKey = "board" | "needs" | "activity" | "agents" | "settings"

export type NavItem = {
  key: NavKey
  label: string
  href: "/board" | "/needs" | "/activity" | "/agents" | "/settings"
}

const MAIN_TABS: NavItem[] = [
  { key: "needs", label: "Needs me", href: "/needs" },
  { key: "board", label: "Board", href: "/board" },
]

const PAGE_TITLES: Record<string, string> = {
  "": "Board",
  board: "Board",
  needs: "Needs me",
  agents: "Agents",
  activity: "Activity",
  settings: "Settings",
  home: "Home",
  product: "Product",
  stats: "Stats",
  pair: "Pair",
  files: "Files",
}

export function getNavItems(_mode: NavMode, _platform: string): NavItem[] {
  return MAIN_TABS
}

export function resolveActiveTab(pathname: string): NavKey | null {
  const stripped = pathname.replace(/^\/x(?=\/|$)/, "") || "/"
  const head = stripped.split("/").filter(Boolean)[0]
  if (!head || head === "board") return "board"
  if (head === "needs" || head === "activity" || head === "agents" || head === "settings") return head
  return null
}

export function resolvePageTitle(pathname: string): string {
  const stripped = pathname.replace(/^\/x(?=\/|$)/, "") || "/"
  const head = stripped.split("/").filter(Boolean)[0] ?? ""
  return PAGE_TITLES[head] ?? "OpenBoard"
}
