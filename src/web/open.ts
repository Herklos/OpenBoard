import { spawn } from "node:child_process"

export type UrlOpener = (url: string) => void | Promise<void>

function platformOpen(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = process.platform === "darwin"
      ? spawn("open", [url], { stdio: "ignore", detached: true })
      : process.platform === "win32"
        ? spawn("cmd", ["/c", "start", "", url], { stdio: "ignore", detached: true, windowsHide: true })
        : spawn("xdg-open", [url], { stdio: "ignore", detached: true })
    child.on("error", reject)
    child.unref()
    if (child.pid) resolve()
    else child.once("spawn", () => resolve())
  })
}

/** Open a URL in the default browser. Failures warn; they never throw to the caller. */
export async function openUrl(url: string, opts: { opener?: UrlOpener; warn?: (line: string) => void } = {}): Promise<void> {
  try {
    await Promise.resolve((opts.opener ?? platformOpen)(url))
  } catch {
    opts.warn?.(`warning: could not open a browser for ${url}`)
  }
}
