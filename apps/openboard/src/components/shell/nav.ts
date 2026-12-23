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

export function getNavItems(_mode: NavMode, _platform: string): NavItem[] {
  return MAIN_TABS
}

export function resolveActiveTab(pathname: string): NavKey | null {
  const stripped = pathname.replace(/^\/x(?=\/|$)/, "") || "/"
  const head = stripped.split("/").filter(Boolean)[0]
  if (head === "product" || head === "stats" || head === "home") return null
  if (head === "needs" || head === "activity" || head === "agents" || head === "settings") return head
  return "board"
}
