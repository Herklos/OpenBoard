export function hidesContent(status: string, pathname: string): boolean {
  if (status !== "revoked" && status !== "expired") return false
  return pathname !== "/needs" && pathname !== "/pair"
}
