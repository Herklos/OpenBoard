import type { NavMode } from "../../theme/viewport"

export type NavKey = "board" | "needs" | "activity" | "agents" | "settings"

export type NavItem = {
  key: NavKey
  label: string
  href: "/board" | "/needs" | "/activity" | "/agents" | "/settings"
}

const TOP: NavItem[] = [
  { key: "board", label: "Board", href: "/board" },
  { key: "needs", label: "Needs me", href: "/needs" },
  { key: "activity", label: "Activity", href: "/activity" },
  { key: "agents", label: "Agents", href: "/agents" },
  { key: "settings", label: "Settings", href: "/settings" },
]

export function getNavItems(mode: NavMode, platform: string): NavItem[] {
  if (mode === "topbar") return TOP
  return [
    { key: "needs", label: "Needs me", href: "/needs" },
    { key: "board", label: "Board", href: "/board" },
    { key: "activity", label: "Activity", href: "/activity" },
    { key: "settings", label: platform === "web" ? "Settings" : "Instances", href: "/settings" },
  ]
}

export function resolveActiveTab(pathname: string): NavKey | null {
  const stripped = pathname.replace(/^\/x(?=\/|$)/, "") || "/"
  const head = stripped.split("/").filter(Boolean)[0]
  if (head === "product" || head === "stats" || head === "home") return null
  if (head === "needs" || head === "activity" || head === "agents" || head === "settings") return head
  return "board"
}
