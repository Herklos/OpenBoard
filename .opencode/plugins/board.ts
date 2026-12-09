// OpenBoard server plugin for opencode V2 (`@opencode/plugin`). SPIKE GLUE, NOT RUN against a live opencode.
// All behaviour is in ../../src (tested with `npm test`). This file only adapts it. Things marked UNVERIFIED are the
// spike's job: docs/DESIGN.md section "Spike plan".
import { Plugin } from "@opencode/plugin"
import { join } from "node:path"
import { Board } from "../../src/store.ts"
import { loadConfig } from "../../src/config.ts"
import { declaredModel } from "../../src/agents.ts"
import { OWNER_TOOLS, TOOLS, runTool, type ToolDef } from "../../src/tools.ts"

export default Plugin.define({
  id: "openboard",
  async setup(ctx: any) {
    const root: string = ctx.location.directory
    const boardDir = join(root, ".board")
    // One server process = one writer. The log is the truth; opening it replays it.
    const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))

    const register = (def: ToolDef) =>
      ctx.tool.transform((editor: any) =>
        editor.add({
          name: def.name,
          description: def.description,
          input: def.input, // UNVERIFIED: Tool.ValueSchema may need a schema object rather than raw JSON Schema
          async execute(input: unknown, c: any) {
            const agent = String(c.agent)
            // UNVERIFIED: c.agent equals the agent file name; the session's live model should replace the declared one.
            const model = declaredModel(root, agent) ?? "unknown/unknown"
            const r = runTool(def, board, { session: String(c.sessionID), agent, model }, input)
            return { content: r.text } // UNVERIFIED: how an error result is flagged to the model
          },
        }),
      )
    for (const def of [...TOOLS, ...OWNER_TOOLS]) await register(def)

    // Tier 2 enforcement: the board changes only through board_* tools.
    await ctx.tool.hook("execute.before", (e: any) => {
      const text = JSON.stringify(e.input ?? {})
      if (["edit", "write", "patch", "bash", "shell"].includes(e.tool) && text.includes(".board/"))
        throw new Error("The board is changed only through board_* tools") // UNVERIFIED: should be Tool.Error
    })
    // Expire leases on a timer and at startup; replay already dropped sessions that no longer exist.
    setInterval(() => board.sweep(), 60_000).unref?.()

    // UNVERIFIED: UI parts read the board through RPC (ctx.rpc.register) with a `changed` event. Not wired yet.
  },
})
