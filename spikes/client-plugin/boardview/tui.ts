// OpenBoard board view, client side only (configured in the client's cli.json): reads the host board over the
// read-only RPC and follows its changed events. It cannot decide anything: the RPC has no method that does.
import fs from "node:fs"
import { BoardRpc } from "../../../src/rpc.ts"

export default {
  id: "openboard.view",
  async setup(context: any) {
    const out = process.env.BOARDVIEW_OUT ?? "/tmp/boardview.ndjson"
    const w = (o: unknown) => fs.appendFileSync(out, JSON.stringify({ t: Date.now(), ...(o as object) }) + "\n")
    w({ loaded: true, version: context.app?.version })
    try {
      const loc = process.env.BOARDVIEW_DIR ? { location: { directory: process.env.BOARDVIEW_DIR } } : undefined
      await context.client.location.get(loc).catch(() => {}) // the RPC answers only once the location is loaded
      const board = context.client.rpc(BoardRpc)
      const stop = board.events.on("changed", (e: any) => w({ event: e.type, data: e.data }))
      const list = await board.list({ needs_you: true }, loc)
      w({ list })
      try { context.ui?.toast?.show?.({ message: `OpenBoard: ${(list.records ?? []).length} waiting for you`, variant: "success" }) } catch {}
      return () => stop()
    } catch (e) {
      w({ error: String(e), stack: String((e as any)?.stack ?? "").slice(0, 500) })
    }
  },
}
