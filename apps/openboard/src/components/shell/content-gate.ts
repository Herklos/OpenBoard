import { isPairPath } from "../../pair/pair-link.ts"

export { isPairPath }

export function hidesContent(status: string, pathname: string): boolean {
  return (status === "revoked" || status === "expired") && !isPairPath(pathname)
}
