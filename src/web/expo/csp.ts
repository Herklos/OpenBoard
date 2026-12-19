import type { ExpoCsp } from "./assets.ts"

export function buildExpoCsp(csp: ExpoCsp): string {
  const scripts = csp.scriptHashes.length ? ` ${csp.scriptHashes.join(" ")}` : ""
  const styles = csp.styleHashes.length ? ` ${csp.styleHashes.join(" ")}` : ""
  return `default-src 'self'; script-src 'self'${scripts}; style-src 'self'${styles}; style-src-attr 'unsafe-inline'; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'`
}
