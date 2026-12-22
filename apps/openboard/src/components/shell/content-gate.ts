export function hidesContent(status: string, pathname: string): boolean {
  return (status === "revoked" || status === "expired") && pathname !== "/pair"
}
