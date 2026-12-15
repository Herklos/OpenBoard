import { accessSync, constants } from "node:fs"
import { delimiter, dirname, join } from "node:path"

const MANAGERS = [
  ["/.nvm/", "nvm"],
  ["/.fnm/", "fnm"],
  ["/.volta/", "volta"],
  ["/.asdf/", "asdf"],
] as const

function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function nodeOnPathDecision(input: {
  path: string
  execPath: string
  envNodeOk: boolean
  exists?: (file: string) => boolean
}): { level: "ok" | "warn" | "FAIL"; detail: string } {
  const exists = input.exists ?? executable
  let resolved: string | undefined
  for (const dir of input.path.split(delimiter)) {
    if (!dir) continue
    const file = join(dir, "node")
    if (exists(file)) {
      resolved = file
      break
    }
  }
  if (!input.envNodeOk) {
    return {
      level: "FAIL",
      detail: `bin/openboard starts with #!/usr/bin/env node, and env node --version failed. Fix: ln -s ${input.execPath} ~/.local/bin/node`,
    }
  }
  for (const [marker, name] of MANAGERS) {
    if (resolved?.includes(marker)) {
      return {
        level: "warn",
        detail: `node comes from ${name} (${resolved}): programs started without your shell profile will not find it. Fix: ln -s ${input.execPath} ~/.local/bin/node, or add ${dirname(resolved)} to PATH for those programs.`,
      }
    }
  }
  return { level: "ok", detail: resolved ?? input.execPath }
}
