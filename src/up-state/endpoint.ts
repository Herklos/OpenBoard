import { createHash, randomBytes } from "node:crypto"
import { chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { openboardStateDir } from "../sandbox.ts"

export type UpEndpoint = { port: number; tokenFile: string; save: (port: number) => void }

function privateDir(env: NodeJS.ProcessEnv): string {
  const dir = join(openboardStateDir(env), "up")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const st = lstatSync(dir)
  if (!st.isDirectory() || st.uid !== process.getuid?.()) throw new Error("Refusing an unsafe openboard state directory.")
  if ((st.mode & 0o777) !== 0o700) chmodSync(dir, 0o700)
  return dir
}

function readPort(file: string): number {
  try {
    const port = (JSON.parse(readFileSync(file, "utf8")) as { port?: unknown }).port
    return typeof port === "number" && Number.isInteger(port) && port > 0 && port <= 65535 ? port : 0
  } catch { return 0 }
}

export function upEndpoint(root: string, env: NodeJS.ProcessEnv = process.env): UpEndpoint {
  const dir = privateDir(env)
  const key = createHash("sha256").update(realpathSync(root)).digest("hex")
  const file = join(dir, key + ".json")
  return {
    port: readPort(file),
    tokenFile: join(dir, key + ".token"),
    save: (port) => {
      const tmp = join(dir, `.${key}.${randomBytes(6).toString("hex")}.tmp`)
      writeFileSync(tmp, JSON.stringify({ port }) + "\n", { mode: 0o600, flag: "wx" })
      renameSync(tmp, file)
    },
  }
}

export async function listenStable<T extends { port: number }>(ep: UpEndpoint, start: (port: number) => Promise<T>, warn: (line: string) => void): Promise<T> {
  let handle: T
  try { handle = await start(ep.port) } catch (error) {
    if (!ep.port || (error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error
    warn(`openboard: port ${ep.port} is busy; using a free port and remembering it for this repo.`)
    handle = await start(0)
  }
  if (handle.port !== ep.port) ep.save(handle.port)
  return handle
}
