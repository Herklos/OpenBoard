import { attachChromePage } from "../helpers.ts"

export async function openChrome(browser: string, key: string) {
  const page = await attachChromePage(browser, key)
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  try {
    await new Promise((resolve, reject) => { ws.addEventListener("open", resolve); ws.addEventListener("error", reject) })
  } catch (error) {
    await page.close()
    throw error
  }
  let seq = 0
  const pending = new Map<number, (message: { result?: { result?: { value?: unknown } } }) => void>()
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown } } }
    if (typeof message.id === "number") pending.get(message.id)?.(message)
    if (typeof message.id === "number") pending.delete(message.id)
  })
  const send = (method: string, params?: object) => new Promise<{ result?: { result?: { value?: unknown } } }>((resolve) => {
    const id = ++seq
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
  await send("Runtime.enable")
  await send("Page.enable")
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
  const read = async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.result?.value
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
