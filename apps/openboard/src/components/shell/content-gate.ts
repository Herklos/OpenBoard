import { isPairPath } from "../../pair/pair-link.ts"

export { isPairPath }

export function hidesContent(status: string, pathname: string): boolean {
  if (status !== "revoked" && status !== "expired") return false
  return pathname !== "/needs" && !isPairPath(pathname)
}
