import { spawn } from "node:child_process"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const main = join(dirname(fileURLToPath(import.meta.url)), "../../src/main.ts")

function capture(cwd, args, ready) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [main, ...args], { cwd })
    let out = ""
    let settled = false
    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(out)
    }
    const timer = setTimeout(() => { child.kill("SIGTERM"); finish(new Error(`timeout: ${args.join(" ")}`)) }, 12000)
    child.stdout.on("data", (chunk) => { out += chunk; if (ready?.(out)) child.kill("SIGINT") })
    child.stderr.on("data", (chunk) => { out += chunk })
    child.on("exit", () => finish())
    child.on("error", finish)
  })
}

export async function cliTranscript(dir) {
  const noise = (text) => text.split("\n").filter((line) => !line.includes("NO_COLOR") && !line.includes("trace-warnings") && !line.startsWith("(Use ")).join("\n")
  const up = await capture(dir, ["up", "--no-opencode"], (text) => text.includes("runner"))
  const approve = await capture(dir, ["approve", "T-24", "--yes"])
  return `$ openboard up --no-opencode\n${noise(up).trim()}\n$ openboard approve T-24 --yes\n${noise(approve).trim()}\n`
}

export function terminalPage(text, theme) {
  const dark = theme === "dark"
  const bg = dark ? "#101418" : "#f7f4ee"
  const fg = dark ? "#e7e2d8" : "#1c1915"
  const body = text.replace(/[&<>]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[ch])
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;background:${bg};color:${fg}}
    pre{margin:0;padding:28px 32px;font:14px/1.45 ui-monospace,SFMono-Regular,monospace;white-space:pre-wrap}
  </style></head><body><pre>${body}</pre></body></html>`
}
