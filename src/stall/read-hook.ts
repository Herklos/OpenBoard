import { SandboxError } from "../sandbox.ts"

const confinedLine = "read, grep and glob are confined to "

export function guardReadFailure(err: unknown, note: () => void, refuse: (message: string) => Error, line: () => string): never {
  const message = err instanceof Error ? err.message : String(err)
  if (err instanceof SandboxError || message.startsWith(confinedLine)) {
    note()
    throw refuse(message.startsWith(confinedLine) ? message : line())
  }
  const code = err && typeof err === "object" && typeof (err as { code?: unknown }).code === "string" ? (err as { code: string }).code : "ERR"
  const path = err && typeof err === "object" && typeof (err as { path?: unknown }).path === "string" ? (err as { path: string }).path : ""
  throw new Error(`read failed (${code}${path ? ` at ${path}` : ""}): ${message}`)
}
