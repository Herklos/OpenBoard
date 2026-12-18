import { attachChromePage, openChromeSession } from "../helpers.ts"

export async function openChrome(browser: string, key: string) {
  const page = await attachChromePage(browser, key)
  const { ws, send, read } = await openChromeSession(page.webSocketDebuggerUrl, page.close)
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
  const until = async (expression: string) => {
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      if (await read(expression)) return true
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    return false
  }
  return { send, read, until, close: async () => { ws.close(); await page.close() } }
}
