/// <reference types="node" />
// Adds read-only board views and replies to pending OpenBoard forms.
import { appendFileSync } from "node:fs"
import { env } from "node:process"
import { setTimeout } from "node:timers/promises"
import type { Plugin } from "@opencode/plugin/tui"
import { BoardRpc } from "../../src/rpc.ts"
import { groupBoard, recordDetail, recordLine, type ViewRecord } from "../shared/board.ts"

export default {
  id: "openboard.view",
  async setup(context: Plugin.Context) {
    const out = env.BOARDVIEW_OUT
    const trace = (entry: object) => {
      if (out) try { appendFileSync(out, JSON.stringify({ t: Date.now(), ...entry }) + "\n") } catch {}
    }
    const report = (error: unknown) => trace({
      error: String(error),
      stack: (error instanceof Error ? error.stack ?? "" : "").slice(0, 500),
    })

    let stop: (() => void) | undefined
    try {
      trace({ loaded: true, version: context.app?.version })
      const location = env.BOARDVIEW_DIR ? { directory: env.BOARDVIEW_DIR } : context.location
      const loc = location ? { location, signal: undefined } : undefined
      const board = context.client.rpc(BoardRpc)
      const { dialog, toast } = context.ui
      stop = board.events.on("changed", (event) => {
        try {
          trace({ event: event.type, data: event.data })
          const { id, phase } = event.data
          if (phase === "awaiting_approval" || phase === "held") toast.show({ message: `OpenBoard: ${id} needs you` })
        } catch (error) { report(error) }
      })

      for (let attempt = 0; ; attempt++) {
        await context.client.location.get(loc).catch(() => {})
        try {
          const list = await board.list({ needs_you: true }, loc)
          trace({ list })
          break
        } catch (error) {
          if (attempt === 99) throw error
          await setTimeout(200)
        }
      }

      const show = async (needsOnly: boolean) => {
        try {
          const needs = (await board.list({ needs_you: true }, loc) as { records: ViewRecord[] }).records
          const all = needsOnly ? [] : (await board.list({}, loc) as { records: ViewRecord[] }).records
          const options = groupBoard(all, needs).flatMap(({ title: category, records }) =>
            records.map((record) => ({ category, title: recordLine(record), value: record.id })),
          )
          while (true) {
            const id = await dialog.select({ title: needsOnly ? "OpenBoard: Needs you" : "OpenBoard", options })
            if (id === undefined) return
            const record = (await board.get({ id }, loc) as { record: ViewRecord | null }).record
            if (!record) return
            const detail = recordDetail(record)
            const forms = record.phase === "awaiting_approval"
              ? await context.client.form.list(loc).then((result) => result.data, (error) => { report(error) })
              : undefined
            const form = forms?.find((form) => form.title?.startsWith(`Approve ${id}:`))
            if (!form) {
              await dialog.alert({ title: "OpenBoard", message: detail })
              return
            }
            const action = await dialog.select({
              title: detail,
              options: [{ title: "Approve", value: "approve" }, { title: "Reject", value: "reject" }, { title: "Back", value: "back" }],
            })
            if (action === "back") continue
            if (action === "approve" || action === "reject") {
              await context.client.session.form.reply({ sessionID: form.sessionID, formID: form.id, answer: { approve: action === "approve" } }, loc)
            }
            return
          }
        } catch (error) { report(error) }
      }

      context.keymap.layer(() => ({
        commands: [
          { id: "openboard.board", title: "OpenBoard: Board", slash: { name: "board" }, palette: true, run: () => show(false) },
          { id: "openboard.needs-you", title: "OpenBoard: Needs you", slash: { name: "needs-you" }, palette: true, run: () => show(true) },
        ],
      }))
    } catch (error) { report(error) }
    return () => {
      try { stop?.() } catch (error) { report(error) }
    }
  },
} satisfies Plugin.Definition
