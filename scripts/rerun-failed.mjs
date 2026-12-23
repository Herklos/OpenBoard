import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"

const log = readFileSync(0, "utf8")
const cancelled = Number(/^ℹ cancelled (\d+)$/m.exec(log)?.[1] ?? Infinity)
if (cancelled > (log.match(/test timed out after/g) ?? []).length) process.exit(1)
const files = [...new Set([...log.matchAll(/^test at (test\/[^:\n]+):\d+:\d+$/gm)].map((match) => match[1]))]
if (!files.length || !files.every((file) => existsSync(file))) process.exit(1)
console.log(`gate: rerunning failed files once, serially: ${files.join(" ")}`)
process.exit(spawnSync(process.execPath, ["--test", "--test-concurrency=1", "--test-reporter=spec", ...files], { stdio: "inherit" }).status === 0 ? 0 : 1)
