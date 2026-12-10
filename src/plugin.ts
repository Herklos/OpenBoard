// OpenBoard server plugin for opencode V2. Thin glue around the engine, which holds every rule and is tested with
// Node alone. Facts this file relies on were checked against a live opencode 2.5.1, 2.5.0 and 2.4.6 (spikes/REPORT.md, VERIFIED_OPENCODE in src/versions.ts).
// It exports a plain object: Plugin.define only validates, so no @opencode/plugin install is needed to load it.
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { statusData } from "./status.ts"
import { Board, BoardError } from "./store.ts"
import { viewsFromBoard } from "./views.ts"
import { familyOf, loadConfig, type Config } from "./config.ts"
import { installedDomains, reconcileAudit } from "./domain.ts"
import { modelOfMessage } from "./agents.ts"
import { Projections } from "./projections.ts"
import { attachRunner, Runner, runnerAvailability } from "./runner.ts"
import { BoardRpc } from "./rpc.ts"
import { createPush } from "./push.ts"
import { outsideProject, readDenies, sandboxEnv, sandboxUsable, protectedPaths, shellEffect, wrapShell, writesProtected, type Rule } from "./sandbox.ts"
import { processCommand, processStart, readLock } from "./lock.ts"
import { OWNER_ONLY, OWNER_TOOLS, TOOLS, bindStatus, currentStatus, runTool, view } from "./tools.ts"
import { createSessionNotice } from "./notify.ts"

function writeResource(input: unknown): string {
  const o = (input ?? {}) as Record<string, unknown>
  for (const key of ["path", "filePath", "file_path"]) if (typeof o[key] === "string") return o[key]
  for (const value of Object.values(o)) {
    if (typeof value !== "string") continue
    const hit = /^(?:\*\*\* \w+ File: |\+\+\+ b\/)(.+)$/m.exec(value)
    if (hit) return hit[1]!
  }
  return ""
}

export async function independentFamilies(
  roles: Config["roles"],
  families: Config["families"],
  get: (agentID: string) => Promise<{ providerID?: unknown; id?: unknown } | undefined>,
): Promise<Record<string, string | undefined>> {
  const out: Record<string, string | undefined> = {}
  for (const [role, spec] of Object.entries(roles)) {
    if (!spec.independent_of) continue
    out[role] = await familyOfAgent(role, families, get)
  }
  return out
}

/** Family of an agent model `{providerID, id}`, or undefined when the model cannot be read. */
export async function familyOfAgent(
  agentID: string,
  families: Config["families"],
  get: (agentID: string) => Promise<{ providerID?: unknown; id?: unknown } | undefined>,
): Promise<string | undefined> {
  try {
    const model = await get(agentID)
    if (typeof model?.providerID === "string" && typeof model.id === "string")
      return familyOf(`${model.providerID}/${model.id}`, families)
  } catch {}
}

/** Provider errors on 2.5.0 sit on the assistant message (`error.status`, `error.response.body`), not on session.get. */
async function sessionFacts(ctx: any, sessionID: string): Promise<Record<string, unknown>> {
  const bag: Record<string, unknown> = {}
  for (const name of ["get", "context"]) {
    const fn = ctx.session?.[name]
    if (typeof fn !== "function") continue
    try { bag[name] = await fn.call(ctx.session, { sessionID }) }
    catch (e) { bag[name] = e instanceof Error ? { message: e.message } : { message: String(e) } }
  }
  return bag
}

const strict = (v: unknown) => JSON.parse(JSON.stringify(v ?? null))
const refusal = (error: string, message: string, next: string) => new Error(JSON.stringify({ error, message, next }, null, 2))

export default {
  id: "openboard",
  async setup(ctx: any) {
    const root: string = ctx.location.directory
    const boardDir = join(root, ".board")
    // One server process = one writer. The log is the truth; opening it replays it and drops a torn last line.
    const logPath = join(boardDir, "log", "events.ndjson")
    const config = loadConfig(boardDir)
    let board: Board
    let readOnly: BoardError | undefined
    try { board = Board.open(logPath, config) }
    catch (e) {
      if (!(e instanceof BoardError) || e.code !== "board_locked") throw e
      readOnly = e
      board = Board.openReadOnly(logPath, config)
    }
    const stop = new AbortController()
    try {
    const currentBoard = () => {
      if (!readOnly) return board
      const snapshot = Board.openReadOnly(logPath, board.config)
      snapshot.sweep()
      return snapshot
    }
    const guarded = protectedPaths(root, process.env)
    const reads = readDenies(process.env, config.sandbox?.deny_read ?? [], config.sandbox?.allow_read ?? [])

    // Tier 3 is mandatory: without a usable sandbox no work agent starts, unless the owner opts out.
    const sandbox = process.env.OPENBOARD_UNSAFE_NO_SANDBOX === "1" ? "off" : sandboxUsable() ? "on" : "unavailable"
    if (sandbox === "off" && !readOnly) board.note("sandbox_disabled", { reason: "OPENBOARD_UNSAFE_NO_SANDBOX=1" })
    if (!readOnly) for (const audit of reconcileAudit(installedDomains(root), board.events)) board.note(audit.type, audit.data)
    if (!readOnly) new Projections(boardDir, board).attach()
    const readModel = async (id: string) => (await ctx.agent.get({ agentID: id }))?.data?.model
    const families = await independentFamilies(config.roles, config.families, readModel)
    const familyOfRole = async (agentID: string) => {
      const family = await familyOfAgent(agentID, config.families, readModel)
      if (Object.hasOwn(families, agentID)) families[agentID] = family
      return family
    }
    let runner: Runner | undefined
    if (!readOnly) try {
      runner = new Runner({
        board, boardDir, now: () => new Date(), sandbox, env: process.env,
        client: {
          create: async (agent, title) => (await ctx.session.create({ agent, title })).id,
          prompt: (sessionID, text) => ctx.session.prompt({ sessionID, text }),
          wait: async (sessionID) => {
            const bag: Record<string, unknown> = {}
            try { bag.waited = await ctx.session.wait({ sessionID }) }
            catch (e) { bag.failed = e instanceof Error ? { message: e.message, name: e.name } : { message: String(e) } }
            Object.assign(bag, await sessionFacts(ctx, sessionID))
            return bag
          },
          read: (sessionID) => sessionFacts(ctx, sessionID),
          interrupt: (sessionID) => ctx.session.interrupt({ sessionID }),
        },
        familyOfAgent: familyOfRole,
        fingerprint: async (role) => {
          let configHash = "unreadable"
          try { configHash = createHash("sha256").update(readFileSync(join(boardDir, "config.yaml"))).digest("hex") } catch {}
          let model = "unread"
          try {
            const got = (await ctx.agent.get({ agentID: role }))?.data?.model
            if (typeof got?.providerID === "string" && typeof got?.id === "string")
              model = createHash("sha256").update(`${got.providerID}/${got.id}`).digest("hex")
          } catch {}
          return { config: configHash, model }
        },
      })
      attachRunner(runner)
      const gate = runner.gate()
      const command = processCommand(process.pid)
      board.note("server_started", {
        pid: process.pid, runner: gate.runner, why: gate.why,
        require_configured_model: config.runner.require_configured_model,
        ...(command ? { command } : {}),
        ...(reads.removed.length ? { allow_read: reads.removed } : {}),
        lock_start: processStart(process.pid) ?? "unknown",
      })
    } catch { runner = undefined }
    const startedAt = new Date().toISOString()
    const facts = () => {
      const gate = runner ? runner.gate() : runnerAvailability(config.runner, process.env, sandbox, existsSync(join(boardDir, "runner.stop")))
      const holder = readLock(join(boardDir, "log"))
      return {
        now: new Date(),
        server: readOnly
          ? { mode: "reader" as const, holder: holder ? { pid: holder.pid, since: holder.start, command: processCommand(holder.pid) } : undefined }
          : { mode: "writer" as const, pid: process.pid, since: startedAt, command: processCommand(process.pid) },
        runner: gate.refused ? { state: "refused" as const, why: gate.why } : { state: gate.runner, why: gate.why },
        requireConfiguredModel: config.runner.require_configured_model,
        live: runner?.live(),
        stopFile: existsSync(join(boardDir, "runner.stop")),
        families,
      }
    }
    bindStatus(board, facts)
    const notice = createSessionNotice({
      now: () => Date.now(),
      log: (message) => console.error("openboard:", message),
      status: () => currentStatus(board),
      counts: () => ({ records: board.list().length, needsYou: board.list({ needsYou: true }).length }),
      list: () => ctx.session.list(),
      create: async (title) => (await ctx.session.create({ title })).id as string,
      update: (id, title) => ctx.session.update({ sessionID: id, title }),
    })
    await notice.sync("start")
    if (!readOnly) {
      const note = board.note.bind(board)
      board.note = (type, data) => {
        note(type, data)
        const role = typeof data.role === "string" ? data.role : ""
        if (type === "runner_stopped" || type === "runner_refused" || type === "runner_suspended") void notice.sync("cause", role)
        else if (type === "runner_resumed") void notice.sync("resume")
      }
    }
    const sandboxProblem = process.platform === "linux" ? "bubblewrap (bwrap) is not usable"
      : process.platform === "darwin" ? "macOS Seatbelt (/usr/bin/sandbox-exec) is not usable"
      : `no sandbox is built for ${process.platform}`
    const noSandbox = () => refusal("sandbox_unavailable", `Shell commands and claims are refused because ${sandboxProblem}.`, "Use a host with a working sandbox, or start the server with OPENBOARD_UNSAFE_NO_SANDBOX=1.")

    // ---- changed events and approval forms -------------------------------------------------------------------------
    let reg: any
    const sig = (r: ReturnType<Board["get"]>) => `${r.run.phase}|${r.status}|${r.run.pos}`
    const known = new Map<string, string>(board.list().map((r) => [r.id, sig(r)])) // changed means changed since start
    const forms = new Map<string, { sessionID: string; formID: string }>() // record id -> its pending form
    let approvals: string | undefined
    const approvalsSession = async () => {
      approvals ??= await ctx.storage.get("approvalsSession").catch(() => undefined)
      if (approvals && (await ctx.session.get({ sessionID: approvals }).catch(() => undefined))) return approvals
      approvals = (await ctx.session.create({ title: "OpenBoard approvals" })).id as string
      await ctx.storage.set("approvalsSession", approvals).catch(() => {})
      return approvals
    }
    const push = createPush({
      send: ctx.experimental?.push?.send?.bind(ctx.experimental.push),
      enabled: config.push.enabled,
      session: approvalsSession,
    })
    if (!readOnly) push.seed(board.list({ needsYou: true }))
    // Forms are only a notification and do not survive a restart: the log decides what still waits, so every
    // record in awaiting_approval gets a form here, at startup too.
    const sync = async () => {
      if (readOnly) return
      for (const r of board.list()) {
        if (known.get(r.id) !== sig(r)) {
          known.set(r.id, sig(r))
          await reg?.events.emit("changed", { id: r.id, phase: r.run.phase, status: r.status }).catch(() => {})
        }
        const open = forms.get(r.id)
        if (r.run.phase === "awaiting_approval" && !open) {
          const sessionID = await approvalsSession()
          const f = await ctx.session.form.create({ sessionID, title: `Approve ${r.id}: ${r.title}`, description: r.run.pending?.summary, fields: [{ key: "approve", type: "boolean", required: true }] })
          forms.set(r.id, { sessionID, formID: f.id })
        } else if (r.run.phase !== "awaiting_approval" && open) {
          forms.delete(r.id)
          await ctx.session.form.cancel({ sessionID: open.sessionID, formID: open.formID, message: "decided elsewhere" }).catch(() => {})
        }
      }
      await push.notify(board.list({ needsYou: true }))
    }
    let chain: Promise<unknown> = Promise.resolve()
    const flush = () => (chain = chain.then(sync).catch(() => {}))

    // ---- tools -------------------------------------------------------------------------------------------------------
    await ctx.tool.transform((editor: any) => {
      for (const def of [...TOOLS, ...OWNER_TOOLS])
        editor.add({
          name: def.name,
          description: def.description,
          input: def.input,
          options: { codemode: false },
          async execute(input: unknown, c: any) {
            if (readOnly && def.name !== "board_list" && def.name !== "board_get" && def.name !== "board_status")
              throw refusal("board_locked", `${readOnly.message} This server is read-only: only board_list, board_get and board_status are available.`, readOnly.next!)
            if (OWNER_ONLY.has(def.name) && c.agent !== "owner") throw refusal("owner_only", `${def.name} is for the owner agent only.`, "Use board_request_approval and wait for the owner.")
            const sessionID = String(c.sessionID)
            const watch = runner?.needsModelCheck(sessionID) === true
            let model = ""
            let actual: string | undefined
            let configured: string | undefined
            if (watch || def.name === "board_claim") {
              const read = modelOfMessage(await ctx.session.context({ sessionID: c.sessionID }).catch(() => []), c.messageID)
              if (watch) actual = read
              if (def.name === "board_claim") model = read ?? ""
            }
            if (watch) {
              try {
                const got = (await ctx.agent.get({ agentID: c.agent }))?.data?.model
                if (typeof got?.providerID === "string" && typeof got?.id === "string") configured = `${got.providerID}/${got.id}`
              } catch { /* an unreadable configured model is reported as unknown */ }
            }
            if (def.name === "board_claim") {
              if (sandbox === "unavailable") throw noSandbox()
              if (!model && !watch) throw refusal("model_unknown", "The model of this message could not be read, so its family is unknown.", "Retry the claim.")
            }
            const r = runTool(def, currentBoard(), { session: sessionID, agent: String(c.agent), model }, input)
            if (runner && watch) {
              if (r.ok && def.name === "board_claim") {
                try { if (JSON.parse(r.text).none !== true) runner.noteClaim(sessionID) } catch {}
              }
              const verdict = runner.checkModel(sessionID, actual, configured)
              if (verdict === "mismatch") {
                await flush()
                throw refusal("model_mismatch", `The model in use is ${actual}, the configured model is ${configured}.`, "The runner stopped this session and released the record if this session held it.")
              }
            }
            if (runner) try {
              const none = r.ok && def.name === "board_claim" && JSON.parse(r.text).none === true
              runner.toolCalled(sessionID, def.name, r.ok, none)
            } catch {}
            if (r.ok && def.name === "board_decide") board.note("decided", { id: (input as any).id, via: "owner_agent", session: String(c.sessionID) })
            await flush()
            if (!r.ok) throw new Error(r.text)
            return { content: r.text }
          },
        })
    })

    // ---- read-only RPC for other clients; nothing here decides ----------------------------------------------------
    reg = await ctx.rpc.register(BoardRpc, {
      list: async (i: any) => strict({ records: currentBoard().list({ needsYou: i?.needs_you, status: i?.status }).map(view) }),
      get: async (i: any) => {
        try {
          return strict({ record: view(currentBoard().get(i.id)) })
        } catch {
          return strict({ record: null })
        }
      },
      view: async (i: any) => {
        try {
          const fresh = currentBoard()
          const models: Record<string, string | undefined> = {}
          for (const role of Object.keys(fresh.config.roles)) {
            try {
              const got = (await ctx.agent.get({ agentID: role }))?.data?.model
              if (got && typeof got === "object" && typeof got.providerID === "string" && typeof got.id === "string" && got.providerID && got.id)
                models[role] = `${got.providerID}/${got.id}`
              else if (typeof got === "string" && got.includes("/")) models[role] = got
            } catch {}
          }
          const f = facts()
          return strict(viewsFromBoard(fresh, {
            now: f.now, view: i?.view, kind: i?.kind, tag: i?.tag, role: i?.role, id: i?.id,
            n: typeof i?.n === "number" ? i.n : undefined,
            type: typeof i?.type === "string" ? i.type : undefined,
            models, stopFile: f.stopFile, families: f.families, live: f.live,
          }))
        } catch (e) {
          if (e instanceof BoardError) return strict({ error: e.code, message: e.message, next: e.next })
          throw e
        }
      },
      status: async () => strict(statusData(currentBoard(), { ...facts(), readonly: true })),
    })

    // ---- approval forms: a reply decides ---------------------------------------------------------------------------
    if (runner) void (async () => {
      for await (const ev of ctx.event.subscribe({ types: ["message.updated", "message.part.updated"], signal: stop.signal })) {
        const data = ev?.data as { sessionID?: string; info?: { sessionID?: string } } | undefined
        const id = data?.sessionID ?? data?.info?.sessionID
        if (typeof id === "string") runner.noteActivity(id)
      }
    })().catch(() => {})

    if (!readOnly) void (async () => {
      for await (const ev of ctx.event.subscribe({ types: ["form.replied"], signal: stop.signal })) {
        const d: any = ev.data
        const hit = [...forms].find(([, f]) => f.formID === (d.formID ?? d.id ?? d.form?.id))
        if (!hit) continue
        try {
          board.decide(hit[0], d.answer?.approve === true ? "approve" : "reject", "form reply")
          board.note("decided", { id: hit[0], via: "form" })
        } catch {}
        await flush()
      }
    })().catch(() => {})

    // ---- enforcement -------------------------------------------------------------------------------------------------
    const original = new Map<string, string>() // wrapped command -> the command the agent wrote
    await ctx.tool.hook("execute.before", (e: any) => {
      const sid = String(e.sessionID ?? "")
      if (runner?.owns(sid) && outsideProject(root, e.tool, e.input)) {
        runner.noteDenial(sid, { action: String(e.tool ?? ""), resource: writeResource(e.input) })
        throw refusal("outside_project", "A runner session can write only inside the project.", "Write inside the project.")
      }
      if (runner) try {
        if (typeof e.tool === "string" && !e.tool.startsWith("board_")) runner.toolCalled(sid, e.tool, true)
      } catch {}
      if (writesProtected(root, guarded, e.tool, e.input)) throw refusal("protected_path", "The board and opencode's project files change only through board_* tools and by people.", "Work only through board_* tools.")
    })
    await ctx.shell.hook("create.before", (e: any) => {
      if (sandbox === "unavailable") throw noSandbox()
      if (sandbox === "off") return
      for (const k of Object.keys(e.env)) if (k === "OPENCODE" || k.startsWith("OPENCODE_")) e.env[k] = undefined // the server password
      const command = e.command
      for (const [k, v] of Object.entries(sandboxEnv(guarded, process.platform, reads.active))) e.env[k] = v
      e.command = wrapShell(command, e.shell || "/bin/bash", guarded, process.platform, reads.active)
      original.set(e.command, command)
      if (original.size > 200) original.delete(original.keys().next().value!)
    })
    const FILE = new Set(["edit", "write", "patch", "apply_patch", "multiedit"])
    await ctx.permission.hook("evaluate", async (e: any) => {
      const sid = String(e.sessionID ?? "")
      const owned = !!runner?.owns(sid)
      const resources = Array.isArray(e.resources) ? e.resources as string[] : []
      let noted = false
      const deny = (action: string, resource: string, via: "plugin" | "client" = "plugin") => {
        noted = true
        runner!.noteDenial(sid, { action, resource }, via)
      }
      if (e.action === "shell" && owned && sandbox === "on") {
        const looked = resources.map((r) => original.get(String(r).trim()))
        const known = looked.every((c) => c !== undefined)
        const commands = looked.map((c, i) => c ?? String(resources[i]))
        const rules: Rule[] = (await ctx.agent.get({ agentID: e.agent }).catch(() => undefined))?.data.permissions ?? []
        const effects = commands.map((c) => shellEffect(rules, c))
        if (!known || effects.includes("deny")) {
          e.effect = "deny"
          e.message = known ? "denied by the agent's shell rules" : "shell command absent from the recorded command"
          deny("shell", looked.find((c) => c !== undefined) ?? String(resources[0] ?? ""))
        } else e.effect = "allow"
      } else if (e.action === "shell") {
        const own = resources.map((r) => original.get(String(r).trim()))
        if (own.every((o) => o !== undefined)) {
          const rules: Rule[] = (await ctx.agent.get({ agentID: e.agent }).catch(() => undefined))?.data.permissions ?? []
          const effects = own.map((o) => shellEffect(rules, o!))
          if (!effects.includes(undefined)) {
            e.effect = effects.includes("deny") ? "deny" : effects.includes("ask") ? "ask" : "allow"
            if (e.effect === "deny") e.message = "denied by the agent's shell rules"
          }
        }
      } else if (owned && FILE.has(String(e.action)) && (resources.some((r) => outsideProject(root, e.action, { path: String(r) })) || outsideProject(root, String(e.action), e.input))) {
        e.effect = "deny"
        e.message = "outside_project"
        const fromInput = writeResource(e.input)
        deny(String(e.action), fromInput || String(resources[0] ?? ""))
      } else if (owned && e.effect === "ask") {
        e.effect = "deny"
        e.message = `not available to unattended sessions: ${e.action}`
        deny(String(e.action ?? ""), String(resources[0] ?? ""))
      }
      if (owned && e.effect === "deny" && !noted) deny(String(e.action ?? ""), String(resources[0] ?? ""), "client")
      if (e.effect === "ask" && owned) {
        const wrapped = String(resources[0] ?? "").trim()
        const resource = original.get(wrapped) ?? wrapped
        runner!.permissionPending(sid, { tool: e.action === "shell" ? "shell" : String(e.action ?? ""), action: String(e.action ?? ""), resource })
      }
    })

    // ---- startup and timer ------------------------------------------------------------------------------------------
    await flush() // sweeps leases that ran out while the server was down, and re-issues approval forms
    void runner?.trigger()
    const timer = readOnly ? undefined : setInterval(() => {
      void flush()
      void runner?.sweep()
    }, Number(process.env.OPENBOARD_SWEEP_MS) || 30_000)
    timer?.unref?.()
    return () => {
      clearInterval(timer)
      stop.abort()
      board.close()
    }
    } catch (e) {
      stop.abort()
      board.close()
      throw e
    }
  },
}
