// Shows OpenBoard's waiting records in the desktop command and title bar.
import { Command, createLatest, Panel, Plugin, TitlebarItem } from "@opencode/plugin/gui"
import { BoardRpc } from "../../src/rpc.ts"
import type { ViewRecord } from "../shared/board.ts"
import { renderViews, VIEW_MENU, type SharedView } from "../shared/render.ts"

export default Plugin.define({
  setup(ctx) {
    const current = () => ctx.sessions.current()
    const read = async (session: NonNullable<ReturnType<typeof current>>, signal?: AbortSignal) => {
      const client = ctx.servers.get(session.server.id)?.client
      const location = session.location
      if (!client || !location) return
      const list = await client.rpc(BoardRpc).list({ needs_you: true }, { location, signal })
      return (list as { records: ViewRecord[] }).records
    }
    const waiting = createLatest(current, read)
    ctx.add(Command, {
      id: "needs-you",
      title: "OpenBoard: Needs you",
      slash: { name: "needs-you" },
      async run() {
        const session = current()
        try {
          const records = session && await read(session, ctx.signal)
          if (!records || current() !== session || ctx.signal.aborted) return
          const ids = records.slice(0, 3).map((record) => record.id).join(", ")
          ctx.toast.show({
            title: `OpenBoard: ${records.length} need you`,
            description: ids || undefined,
          })
        } catch {
          if (!ctx.signal.aborted) ctx.toast.show({ title: "OpenBoard board unavailable" })
        }
      },
    })
    ctx.add(TitlebarItem, () => {
      if (!current() || waiting.loading || !waiting.latest || waiting.error) return
      return { id: "needs-you", label: `OpenBoard: ${waiting.latest.length} need you` }
    })
    const overview = createLatest(current, async (session, signal) => {
      const client = ctx.servers.get(session.server.id)?.client
      const location = session.location
      if (!client || !location) return
      return await client.rpc(BoardRpc).view({}, { location, signal }) as Record<string, unknown>
    })
    const screens: readonly SharedView[] = VIEW_MENU.map(([id]) => id)
    ctx.add(Panel, {
      id: "board",
      region: "side",
      mobile: { title: "OpenBoard", order: 40, kind: "tab" },
      list() {
        return VIEW_MENU.map(([id, title]) => ({ id, title }))
      },
      render(props) {
        const id = screens.includes(props.tab.id as SharedView) ? props.tab.id : "needs"
        if (overview.loading || overview.error || !overview.latest) return "OpenBoard: board unavailable"
        const one: Record<string, unknown> = { [id]: overview.latest[id] }
        return renderViews(one, 80)
      },
    })
  },
})
