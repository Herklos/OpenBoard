import { createHash } from "node:crypto"
import { existsSync, readFileSync, realpathSync } from "node:fs"
import { dirname, join } from "node:path"
import { statusData } from "./status.ts"
import { Board, BoardError, type Actor } from "./store.ts"
import { viewsFromBoard } from "./views.ts"
import { watchConfig } from "./config-watch.ts"
import { repeatedAgentChange } from "./tail.ts"
import { familyOf, loadConfig, type Config } from "./config.ts"
import { installedDomains, reconcileAudit } from "./domain.ts"
import { modelOfMessage } from "./agents.ts"
import { Projections } from "./projections.ts"
import { ChatStore } from "./chat.ts"
import { Primary } from "./primary.ts"
import { pruneActivity, shortenTarget } from "./activity.ts"
import { publicHostPath } from "./session-log/shape.ts"
import { attachTranscript } from "./session-log/writer.ts"
import { activityText, childSessionEnded, LOG_EVENT_TYPES } from "./session-log/events.ts"
import { attachRunner, Runner, runnerAvailability, type ModelOverride } from "./runner.ts"
import { BoardRpc } from "./rpc.ts"
import { sessionParts } from "./session_view.ts"
import { createPush } from "./push.ts"
import { confineReadEffect, createShellLeaseTracker, effectiveSandboxDirs, enforceReadTools, FILE_READ_TOOLS, isolatedSessionConfig, outsideProject, readConfinementLine, readDenies, readTargetsOutside, readToolAllow, READ_ROLES, sandboxEnv, sandboxStatus, protectedPaths, shellEffect, worktreeResource, worktreeSandboxEnv, wrapShell, writesProtected, type Rule } from "./sandbox.ts"
import { guardReadFailure } from "./stall/read-hook.ts"
import { boardRoot } from "./root.ts"
import { forgetWriter, publishPrincipal, publishWriter, worktreeWriteBlock, writerFor } from "./process-board.ts"
import { gitWriteRoots } from "./worktree.ts"
import { processCommand, processStart, readLock } from "./lock.ts"
import { writePluginSandbox } from "./web/remote/plugin-sandbox.ts"
import { reconcileForms } from "./forms.ts"
import { Presence } from "./presence.ts"
import { drainInbox, summaryOf, watchInbox } from "./inbox.ts"
import { checkToolRole, OWNER_ONLY, OWNER_TOOLS, READ_TOOLS, TOOLS, bindStatus, currentStatus, runTool, view } from "./tools.ts"
import { createSessionNotice } from "./notify.ts"
import { readAgentModels } from "./agent-models.ts"
import { providerFingerprint, readCredentialIndex, type CredentialIndex } from "./credentials.ts"
import { modelProblem, modelsOffered, projectDefinesProviders } from "./models.ts"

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

export { readRules } from "./rules.ts"

export async function independentFamilies(
  roles: Config["roles"],
  families: Config["families"],
  get: (agentID: string) => Promise<{ providerID?: unknown; id?: unknown } | undefined>,
): Promise<Record<string, string | undefined>> {
  const out: Record<string, string | undefined> = {}
  for (const [role, spec] of Object.entries(roles)) {
    if (spec.mode === "interactive" || !spec.independent_of) continue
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

function toolTarget(input: unknown, roots: Array<string | undefined> = []): string | undefined {
  if (!input || typeof input !== "object") return
  const row = input as Record<string, unknown>
  for (const key of ["filePath", "file", "path", "command", "pattern", "url", "query", "description"]) {
    if (typeof row[key] === "string" && row[key]) return shortenTarget(key === "url" ? publicHostPath(row[key]) : row[key], roots)
  }
}



const PLUGIN_GEN = Symbol.for("openboard.pluginGen")

function pluginGeneration(): { replaced: () => boolean } {
  const bag = globalThis as typeof globalThis & { [PLUGIN_GEN]?: number }
  const mine = (bag[PLUGIN_GEN] ?? 0) + 1
  bag[PLUGIN_GEN] = mine
  return { replaced: () => (bag[PLUGIN_GEN] ?? 0) > mine }
}

const strict = (v: unknown) => JSON.parse(JSON.stringify(v ?? null))
const refusal = (error: string, message: string, next: string) => new Error(JSON.stringify({ error, message, next }, null, 2))

export default {
  id: "openboard",
  async setup(ctx: any) {
    const generation = pluginGeneration()
    const stopReason = () => generation.replaced() ? "plugin_reloaded" as const : "demoted" as const
    const locationDir: string = ctx.location.directory
    const root: string = boardRoot(locationDir)
    let here = locationDir
    try { here = realpathSync(locationDir) } catch { /* keep the path opencode gave */ }
    let principal = root
    try { principal = realpathSync(root) } catch { /* the checkout is not on disk yet */ }
    const isPrincipal = here === principal
    const boardDir = join(root, ".board")
    const logPath = join(boardDir, "log", "events.ndjson")
    const initialConfig = loadConfig(boardDir, { onRemoteError: () => {} })
    const config = () => presence?.board.config ?? initialConfig
    const stop = new AbortController()
    let writerStop = new AbortController()
    let presence!: Presence
    let configWatch!: ReturnType<typeof watchConfig>
    let inboxWatch!: { close(): void }
    let runner: Runner | undefined
    let transcript: ReturnType<typeof attachTranscript> | undefined
    let shellLeases: ReturnType<typeof createShellLeaseTracker> | undefined
    try {
    const forms = new Map<string, { sessionID: string; formID: string }>()
    const locationRunner = () => isPrincipal ? runner : writerFor(principal)?.runner
    const fileRoot = (sid: string) => locationRunner()?.directoryOf(sid) ?? (!isPrincipal ? locationDir : root)
    let projections: Projections | undefined
    const facts = () => {
      const gate = runner ? runner.gate() : runnerAvailability(config().runner, process.env, sandbox, existsSync(join(boardDir, "runner.stop")))
      const holder = readLock(join(boardDir, "log"))
      const since = presence.since?.toISOString()
      return {
        now: new Date(),
        server: presence.mode === "reader"
          ? holder
            ? {
                mode: "reader" as const,
                holder: { pid: holder.pid, since: holder.start, command: processCommand(holder.pid) },
                retry: { seconds: presence.retrySeconds, last: presence.lastTry, next: presence.nextTry },
              }
            : presence.lastTry !== undefined || presence.nextTry !== undefined
              ? { mode: "reader" as const, retry: { seconds: presence.retrySeconds, last: presence.lastTry, next: presence.nextTry } }
              : { mode: "none" as const }
          : {
              mode: "writer" as const,
              pid: process.pid,
              since,
              command: processCommand(process.pid),
              ...(presence.tookOverFrom !== undefined ? { tookOverFrom: presence.tookOverFrom } : {}),
            },
        runner: gate.refused ? { state: "refused" as const, why: gate.why } : { state: gate.runner, why: gate.why },
        requireConfiguredModel: config().runner.require_configured_model,
        live: runner?.live(),
        stopFile: existsSync(join(boardDir, "runner.stop")),
        families,
        inbox: summaryOf(boardDir, presence?.board),
      }
    }
    const currentBoard = () => {
      if (presence.mode === "writer") return presence.board
      const snapshot = Board.openReadOnly(logPath, config())
      snapshot.sweep()
      bindStatus(snapshot, facts)
      return snapshot
    }
    const guarded = () => protectedPaths(root, process.env)
    const readRules = () => readDenies(process.env, config().sandbox.deny_read, config().sandbox.allow_read)

    const sandbox = sandboxStatus(config().sandbox)
    const readModel = async (id: string) => (await ctx.agent.get({ agentID: id }))?.data?.model
    let families = await independentFamilies(initialConfig.roles, initialConfig.families, readModel)
    let familyRevision = 0
    const refreshFamilies = async () => {
      const revision = ++familyRevision
      const { roles, families: rules } = config()
      const next = await independentFamilies(roles, rules, readModel)
      if (revision === familyRevision && !stop.signal.aborted) families = next
    }
    const familyOfRole = async (agentID: string) => {
      const revision = familyRevision
      const family = await familyOfAgent(agentID, config().families, readModel)
      if (revision === familyRevision && Object.hasOwn(families, agentID)) families[agentID] = family
      return family
    }
    const runnerClient = {
      create: async (agent: string, title: string, directory?: string, model?: ModelOverride) =>
        (await ctx.session.create({ agent, title, ...(directory ? isolatedSessionConfig(directory) : {}), ...(model ? { model } : {}) })).id as string,
      prompt: (sessionID: string, text: string) => ctx.session.prompt({ sessionID, text }),
      wait: async (sessionID: string) => {
        const bag: Record<string, unknown> = {}
        try { bag.waited = await ctx.session.wait({ sessionID }) }
        catch (e) { bag.failed = e && typeof e === "object" ? e : { message: String(e) } }
        Object.assign(bag, await sessionFacts(ctx, sessionID))
        return bag
      },
      read: (sessionID: string) => sessionFacts(ctx, sessionID),
      interrupt: (sessionID: string) => ctx.session.interrupt({ sessionID }),
    }
    const chat = new ChatStore(boardDir)
    const primary = new Primary({
      available: () => presence.board.config.domains.general?.scope === "global"
        && presence.board.config.roles.primary?.mode === "interactive",
      client: {
        create: runnerClient.create,
        prompt: runnerClient.prompt,
        get: async (sessionID) => (await ctx.session.get({ sessionID }))?.agent === "primary",
        wait: (sessionID) => ctx.session.wait({ sessionID }),
        interrupt: runnerClient.interrupt,
      },
      storage: ctx.storage,
      chat,
      now: () => new Date(),
      boardDir,
    })
    const resolveProposal = (id: string, state: "Applied" | "Refused", reason?: string) => chat.resolve(id, state, reason)
    const fingerprint = async (role: string) => {
      let configHash = "unreadable"
      try { configHash = createHash("sha256").update(readFileSync(join(boardDir, "config.yaml"))).digest("hex") } catch {}
      let model = "unread"
      try {
        const fromFile = readAgentModels(root, [role])[role]
        const got = fromFile ? undefined : (await ctx.agent.get({ agentID: role }))?.data?.model
        const name = fromFile ?? (typeof got?.providerID === "string" && typeof got?.id === "string" ? `${got.providerID}/${got.id}` : undefined)
        if (name) model = createHash("sha256").update(name).digest("hex")
      } catch {}
      return { config: configHash, model }
    }
    let creds: { at: number; index?: CredentialIndex } | undefined
    const credentialFingerprint = async (provider: string) => {
      if (!creds || Date.now() - creds.at > 30_000) {
        creds = { at: Date.now(), index: readCredentialIndex(process.env.OPENBOARD_OPENCODE_BIN || "opencode", process.env) }
      }
      return creds.index ? providerFingerprint(creds.index, provider) : undefined
    }
    const providerOf = async (role: string) => {
      const got = (await ctx.agent.get({ agentID: role }))?.data?.model
      return typeof got?.providerID === "string" ? got.providerID : undefined
    }
    const modelOf = async (role: string) => {
      const got = (await ctx.agent.get({ agentID: role }))?.data?.model
      return typeof got?.providerID === "string" && typeof got?.id === "string" ? `${got.providerID}/${got.id}` : undefined
    }
    let catalog: { at: number; offered?: Set<string> } | undefined
    const modelProblemOf = async (role: string) => {
      if (config().runner.require_configured_model === false || projectDefinesProviders(root)) return
      if (!catalog || Date.now() - catalog.at > 120_000) catalog = { at: Date.now(), offered: await modelsOffered(process.env.OPENBOARD_OPENCODE_BIN || "opencode", process.env) }
      const got = (await ctx.agent.get({ agentID: role }))?.data?.model
      return typeof got?.providerID === "string" && typeof got?.id === "string" ? modelProblem(`${got.providerID}/${got.id}`, catalog.offered) : undefined
    }
    const notice = createSessionNotice({
      now: () => Date.now(),
      log: (message) => console.error("openboard:", message),
      status: () => currentStatus(presence.board),
      counts: () => ({ records: presence.board.list().length, needsYou: presence.board.list({ needsYou: true }).length }),
      list: () => ctx.session.list(),
      create: async (title) => (await ctx.session.create({ title })).id as string,
      update: (id, title) => ctx.session.update({ sessionID: id, title }),
    })
    const sandboxProblem = process.platform === "linux" ? "bubblewrap (bwrap) is not usable"
      : process.platform === "darwin" ? "macOS Seatbelt (/usr/bin/sandbox-exec) is not usable"
      : `no sandbox is built for ${process.platform}`
    const noSandbox = () => refusal("sandbox_unavailable", `Shell commands and claims are refused because ${sandboxProblem}${config().sandbox.network === "deny" ? " with sandbox.network: deny" : ""}.`, "Use a host with a working sandbox, or start the server with OPENBOARD_UNSAFE_NO_SANDBOX=1.")

    let reg: any
    const sig = (r: ReturnType<Board["get"]>) => `${r.run.phase}|${r.status}|${r.run.pos}`
    const known = new Map<string, string>()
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
      enabled: () => config().push.enabled,
      session: approvalsSession,
    })
    const sync = async () => {
      if (presence.mode !== "writer") return
      const board = presence.board
      for (const r of board.list()) {
        if (known.get(r.id) !== sig(r)) {
          known.set(r.id, sig(r))
          await reg?.events.emit("changed", { id: r.id, phase: r.run.phase, status: r.status }).catch(() => {})
        }
      }
      await reconcileForms(
        board.list().filter((r) => r.run.phase === "awaiting_approval").map((r) => r.id),
        forms,
        async (id) => {
          const record = board.get(id)
          const sessionID = await approvalsSession()
          const f = await ctx.session.form.create({ sessionID, title: `Approve ${record.id}: ${record.title}`, description: record.run.pending?.summary, fields: [{ key: "approve", type: "boolean", required: true }] })
          return { sessionID, formID: f.id }
        },
        async (open) => { await ctx.session.form.cancel({ sessionID: open.sessionID, formID: open.formID, message: "decided elsewhere" }) },
      )
      if (config().push.enabled) await push.notify(board.list({ needsYou: true }), board)
    }
    let chain: Promise<unknown> = Promise.resolve()
    const flush = () => (chain = chain.then(sync).catch(() => {}))
    const armWriter = async (board: Board, info: { takeover: boolean; previous?: { pid: number; start: string } }) => {
      for (const r of board.list()) known.set(r.id, sig(r))
      bindStatus(board, facts)
      const note = board.note.bind(board)
      board.note = (type, data) => {
        const event = note(type, data)
        const role = typeof data.role === "string" ? data.role : ""
        if (type === "runner_stopped" || type === "runner_refused" || type === "runner_suspended") void notice.sync("cause", role)
        else if (type === "runner_resumed") void notice.sync("resume")
        return event
      }
      const command = processCommand(process.pid)
      const reads = readRules()
      const noteStart = (gate: { runner: string; why: string }) => board.note("server_started", {
        pid: process.pid, runner: gate.runner, why: gate.why,
        require_configured_model: config().runner.require_configured_model,
        ...(command ? { command } : {}),
        ...(reads.removed.length ? { allow_read: reads.removed } : {}),
        ...(config().sandbox.network === "deny" ? { network: "deny" as const } : {}),
        ...(config().sandbox.env_allow.length ? { env_allow: config().sandbox.env_allow } : {}),
        lock_start: processStart(process.pid) ?? "unknown",
        ...(info.takeover ? { takeover: true, ...(info.previous ? { previous: info.previous } : {}) } : {}),
      })
      if (info.takeover) noteStart(runnerAvailability(config().runner, process.env, sandbox, existsSync(join(boardDir, "runner.stop"))))
      if (sandbox === "off") board.note("sandbox_disabled", { reason: "OPENBOARD_UNSAFE_NO_SANDBOX=1" })
      for (const audit of reconcileAudit(installedDomains(root), board.events)) board.note(audit.type, audit.data)
      projections = new Projections(boardDir, board)
      projections.attach()
      try { pruneActivity(boardDir, config().observability?.keep_days ?? 14, new Date()) } catch {}
      try {
        runner = new Runner({
          board, boardDir, now: () => new Date(), sandbox, env: process.env, client: runnerClient, project: root,
          config: () => board.config.runner, familyOfAgent: familyOfRole, fingerprint, credentialFingerprint, providerOf, modelOf, modelProblem: modelProblemOf,
          activityText: () => board.config.observability?.show.includes("text") === true,
          onSessionEnd: (id) => { try { transcript?.finishSession(id) } catch { /* transcript finish */ } try { transcript?.flush() } catch { /* transcript flush */ } },
        })
        attachRunner(runner)
        if (!info.takeover) noteStart(runner.gate())
      } catch { runner = undefined }
      publishWriter(principal, board, runner)
      board.releaseOrphanLeases()
      if (config().push.enabled) push.seed(board.list({ needsYou: true }), board)
      writerStop = new AbortController()
      const live = runner
      transcript?.close()
      if (live) {
      transcript = attachTranscript(boardDir, {
        owns: (sid) => live.tracking(sid),
        adopt: (parent, child) => live.noteChild(parent, child),
        show: () => config().observability.show,
        roots: (sid) => [fileRoot(sid), root],
      })
      void (async () => {
        for await (const ev of ctx.event.subscribe({ types: LOG_EVENT_TYPES, signal: writerStop.signal })) {
          const data = ev?.data as { sessionID?: string; info?: { sessionID?: string } } | undefined
          const id = data?.sessionID ?? data?.info?.sessionID
          if (typeof id !== "string") continue
          live.noteActivity(id)
          const text = activityText(ev)
          if (text) live.noteText(id, text.body, text.final)
          try { transcript?.onEvent(ev) } catch { /* one session cannot stop the subscription */ }
          const kind = ev?.type
          const status = ev?.data as { status?: unknown; state?: unknown } | undefined
          if (childSessionEnded(kind, status) && (live.children.has(id) || live.retained.has(id))) live.childDone(id)
        }
      })().catch(() => {})
      }
      void (async () => {
        for await (const ev of ctx.event.subscribe({ types: ["form.replied"], signal: writerStop.signal })) {
          const d: any = ev.data
          const hit = [...forms].find(([, f]) => f.formID === (d.formID ?? d.id ?? d.form?.id))
          if (!hit) continue
          try {
            await presence.claim()
            const approve = d.answer?.approve === true
            presence.board.runStamped({ via: "form" }, () => {
              presence.board.decide(hit[0], approve ? "approve" : "reject", approve ? undefined : "form reply")
            })
            presence.board.note("decided", { id: hit[0], via: "form" })
          } catch {}
          await flush()
        }
      })().catch(() => {})
      await flush()
      void runner?.trigger()
      await notice.sync("resume")
      await drainInbox(board, boardDir, { runner, resolveProposal, deferChat: true }).catch(() => {})
    }
    presence = await Presence.open({
      logPath, config: initialConfig,
      eager: isPrincipal,
      sweepMs: Number(process.env.OPENBOARD_SWEEP_MS) || 30_000,
      readerStatePath: join(boardDir, "state", "reader.json"),
      ready: (p) => { presence = p },
      onWriter: armWriter,
      onDemote: async (board, write) => {
        forgetWriter(principal, board)
        writerStop.abort()
        transcript?.close()
        transcript = undefined
        await runner?.halt(write, stopReason())
        projections?.detach()
        for (const open of forms.values())
          await ctx.session.form.cancel({ sessionID: open.sessionID, formID: open.formID, message: "server read-only" }).catch(() => {})
        forms.clear()
        runner = undefined
        projections = undefined
        void board
        // presence flips to reader after onDemote returns; the new board is unbound until then.
        setImmediate(() => {
          bindStatus(presence.board, facts)
          void notice.sync("resume")
        })
      },
      onSweep: async () => { await flush(); await runner?.sweep(); try { pruneActivity(boardDir, config().observability?.keep_days ?? 14) } catch { /* keep sweeping */ } },
    })
    bindStatus(presence.board, facts)
    if (isPrincipal) publishPrincipal(principal, async () => { await presence.claim(); return presence.board })
    await notice.sync("start")

    await ctx.tool.transform((editor: any) => {
      for (const def of [...TOOLS, ...OWNER_TOOLS])
        editor.add({
          name: def.name,
          description: def.description,
          input: def.input,
          options: { codemode: false },
          async execute(input: unknown, c: any) {
            const activityStarted = Date.now()
            try { checkToolRole(def.name, config().roles[c.agent]) }
            catch (error) {
              if (!(error instanceof BoardError)) throw error
              throw refusal(error.code, error.message, "Use a tool allowed for this role.")
            }
            const shared = !isPrincipal ? writerFor(principal) : undefined
            let claimed: Board | undefined
            if (!READ_TOOLS.has(def.name)) {
              if (!isPrincipal) {
                const blocked = worktreeWriteBlock(principal)
                if (blocked) throw refusal("board_locked", blocked.message, blocked.remedy)
                try { claimed = shared?.claim ? await shared.claim() : shared?.board }
                catch (e) {
                  if (!(e instanceof BoardError) || e.code !== "board_locked") throw e
                  throw refusal("board_locked", `${e.message} This server is read-only: only board_list, board_get, board_status, board_health and board_next are available.`, e.next!)
                }
              } else {
                try { await presence.claim() }
                catch (e) {
                  if (!(e instanceof BoardError) || e.code !== "board_locked") throw e
                  throw refusal("board_locked", `${e.message} This server is read-only: only board_list, board_get, board_status, board_health and board_next are available.`, e.next!)
                }
              }
            }
            const toolBoard = claimed ?? shared?.board ?? (!READ_TOOLS.has(def.name) ? presence.board : currentBoard())
            if (OWNER_ONLY.has(def.name) && c.agent !== "owner") throw refusal("owner_only", `${def.name} is for the owner agent only.`, "Use board_request_approval and wait for the owner.")
            const sessionID = String(c.sessionID)
            const runner = locationRunner()
            const watch = runner?.needsModelCheck(sessionID) === true
            let model = ""
            let actual: string | undefined
            let configured: string | undefined
            if (watch || def.name === "board_claim" || def.name === "board_answer") {
              const read = modelOfMessage(await ctx.session.context({ sessionID: c.sessionID }).catch(() => []), c.messageID)
              if (watch) actual = read
              if (def.name === "board_claim" || def.name === "board_answer") model = read ?? ""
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
            const writing = !READ_TOOLS.has(def.name)
            const who: Actor = { session: sessionID, agent: String(c.agent), model, root: fileRoot(sessionID) }
            if (def.name === "board_claim" || def.name === "board_context_suggest" || def.name === "board_rule_suggest" || def.name === "board_context_draft" || def.name === "board_note") {
              const card = runner?.cardOf(sessionID)
              if (card) who.card = card
            }
            if (runner && watch && !READ_TOOLS.has(def.name)) {
              const verdict = runner.checkModel(sessionID, actual, configured)
              if (verdict === "mismatch") {
                await flush()
                throw refusal("model_mismatch", `The model in use is ${actual}, the configured model is ${configured}.`, "The runner stopped this session and released the record if this session held it.")
              }
            }
            const r = def.name === "board_decide" || def.name === "board_requeue"
              ? toolBoard.runStamped({ via: "owner_agent" }, () => runTool(def, toolBoard, who, input))
              : runTool(def, toolBoard, who, input)
            if (runner && watch && r.ok && def.name === "board_claim")
              try { if (JSON.parse(r.text).none !== true) runner.noteClaim(sessionID) } catch {}
            if (runner) try {
              const none = r.ok && def.name === "board_claim" && JSON.parse(r.text).none === true
              const call = typeof c.callID === "string" && c.callID ? c.callID : typeof c.id === "string" && c.id ? c.id : ""
              runner.toolCalled(sessionID, def.name, r.ok, none, { target: toolTarget(input, [fileRoot(sessionID), root]), ms: Date.now() - activityStarted, ...(call ? { call } : {}) })
            } catch {}
            if (r.ok && def.name === "board_decide") toolBoard.note("decided", { id: (input as any).id, via: "owner_agent", session: String(c.sessionID) })
            await flush()
            if (!r.ok) throw new Error(r.text)
            return { content: r.text }
          },
        })
    })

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
      session: async (i: any) => {
        const id = typeof i?.id === "string" ? i.id : ""
        const showText = currentBoard().config.observability.show.includes("text")
        const command = `opencode session export ${id}`
        try {
          const sessionApi = ctx.session as { messages?: (input: { sessionID: string }) => Promise<unknown>; context?: (input: { sessionID: string }) => Promise<unknown> }
          const read = sessionApi.messages ?? sessionApi.context
          if (!id || typeof read !== "function") return strict({ id, parts: [], export: command })
          const raw = await read.call(sessionApi, { sessionID: id })
          return strict({ id, parts: sessionParts(raw, { showText }) })
        } catch {
          return strict({ id, parts: [], export: command })
        }
      },
    })

    const original = new Map<string, string>() // wrapped command -> the command the agent wrote
    const toolStarts = new Map<string, { at: number; target?: string }>()
    const leases = (shellLeases = createShellLeaseTracker())
    const guardsFor = (sid: string, strict = false) => {
      const base = fileRoot(sid)
      const paths = strict ? protectedPaths(root, process.env, { strict: true }) : guarded()
      if (base === root || base === principal) return paths
      return [...paths, join(base, ".board"), join(base, ".opencode")]
    }
    await ctx.tool.hook("execute.before", (e: any) => {
      const sid = String(e.sessionID ?? "")
      const runner = locationRunner()
      const base = fileRoot(sid)
      if (!isPrincipal && outsideProject(base, e.tool, e.input)) {
        throw refusal("outside_project", "A worktree session can write only inside its worktree.", "Write inside the worktree. The journal is the main checkout's.")
      }
      if (runner?.owns(sid) && outsideProject(base, e.tool, e.input)) {
        runner.noteDenial(sid, { action: String(e.tool ?? ""), resource: writeResource(e.input) })
        throw refusal("outside_project", "A runner session can write only inside its worktree.", "Write inside the worktree.")
      }
      if (runner && typeof e.tool === "string" && !e.tool.startsWith("board_"))
        toolStarts.set(typeof e.id === "string" && e.id ? e.id : `${sid}\0${e.tool}`, { at: Date.now(), target: toolTarget(e.input, [base, root]) })
      if (writesProtected(base, guardsFor(sid, true), e.tool, e.input)) throw refusal("protected_path", "The board and opencode's project files change only through board_* tools and by people.", "Work only through board_* tools.")
      if (sandbox === "on" && READ_ROLES.has(String(e.agent ?? "")) && FILE_READ_TOOLS.has(String(e.tool ?? ""))) {
        try { enforceReadTools({ sandbox, role: String(e.agent), tool: String(e.tool), root: base, input: e.input, allow: readToolAllow(root) }) }
        catch (err) {
          guardReadFailure(err, () => { if (runner?.owns(sid)) runner.noteDenial(sid, { action: String(e.tool), resource: writeResource(e.input) || base }) }, (message) => refusal("outside_project", message, "Read inside the project."), () => readConfinementLine(sandbox, base, readToolAllow(root)))
        }
      }
    })
    await ctx.tool.hook("execute.after", (e: any) => {
      const sid = String(e.sessionID ?? "")
      if (e.tool === "bash" || e.tool === "shell") leases.release(e)
      const runner = locationRunner()
      if (!runner || typeof e.tool !== "string" || e.tool.startsWith("board_")) return
      const key = typeof e.id === "string" && e.id ? e.id : `${sid}\0${e.tool}`
      const started = toolStarts.get(key)
      toolStarts.delete(key)
      const ok = e.ok === false || e.error ? false : true
      try { runner.toolCalled(sid, e.tool, ok, undefined, { target: started?.target ?? toolTarget(e.input, [fileRoot(sid), root]), ...(started ? { ms: Date.now() - started.at } : {}), ...(typeof e.id === "string" && e.id ? { call: e.id } : {}) }) } catch {}
    })
    await ctx.shell.hook("create.before", (e: any) => {
      const sb = config().sandbox
      if (sandbox === "unavailable" || (sandbox === "on" && sandboxStatus(sb) === "unavailable")) throw noSandbox()
      e.env.OPENBOARD_PROXY_TOKEN = undefined
      if (sandbox === "off") return
      for (const k of Object.keys(e.env)) if (k === "OPENCODE" || k.startsWith("OPENCODE_") || k.startsWith("OB_SB_")) e.env[k] = undefined
      const command = e.command
      const sid = String(e.sessionID ?? "")
      const tree = locationRunner()?.directoryOf(sid) ?? (!isPrincipal ? locationDir : undefined)
      const held = leases.acquire(e, () => {
        const reads = readDenies(process.env, config().sandbox.deny_read, config().sandbox.allow_read, process.platform, { strict: true })
        const dirs = effectiveSandboxDirs(protectedPaths(root, process.env, { strict: true }))
        const denied = effectiveSandboxDirs(reads.active)
        const boxed = tree
          ? worktreeSandboxEnv(principal, gitWriteRoots(tree), guardsFor(sid, true), process.platform, denied, dirname(tree), sb)
          : sandboxEnv(dirs, process.platform, denied, sb)
        return { protectedDirs: dirs, readDeniedDirs: denied, value: { boxed, wrapped: wrapShell(command, e.shell || "/bin/bash", dirs, process.platform, denied, sb) } }
      })
      for (const [k, v] of Object.entries(held.boxed)) e.env[k] = v
      e.command = held.wrapped
      original.set(e.command, command)
      if (original.size > 200) original.delete(original.keys().next().value!)
    })
    try { writePluginSandbox(root) } catch { /* pairing stays closed until a marker exists */ }
    const FILE = new Set(["edit", "write", "patch", "apply_patch", "multiedit"])
    await ctx.permission.hook("evaluate", async (e: any) => {
      const sid = String(e.sessionID ?? "")
      const runner = locationRunner()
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
      } else if (sandbox === "on" && READ_ROLES.has(String(e.agent ?? "")) && FILE_READ_TOOLS.has(String(e.action)) && readTargetsOutside(fileRoot(sid), String(e.action), e.input, resources, readToolAllow(root))) {
        e.effect = confineReadEffect(e.effect === "deny" || e.effect === "allow" || e.effect === "ask" ? e.effect : "ask", true)
        e.message = readConfinementLine("on", fileRoot(sid), readToolAllow(root))
        if (owned) deny(String(e.action), String(resources[0] ?? (writeResource(e.input) || fileRoot(sid))))
      } else if (owned && FILE.has(String(e.action)) && (resources.some((r) => outsideProject(fileRoot(sid), e.action, { path: String(r) })) || outsideProject(fileRoot(sid), String(e.action), e.input) || writesProtected(fileRoot(sid), guardsFor(sid, true), String(e.action), e.input))) {
        e.effect = "deny"
        e.message = "outside_project"
        const fromInput = writeResource(e.input)
        deny(String(e.action), fromInput || String(resources[0] ?? ""))
      } else if (owned) {
        const tree = locationRunner()?.directoryOf(sid)
        const asked = ["read", "grep", "glob", "edit", "external_directory"]
        if (asked.includes(String(e.action)) && resources.length > 0 && resources.every((resource) => (!!tree && worktreeResource(tree, String(resource))) || (["read", "grep", "glob", "external_directory"].includes(String(e.action)) && worktreeResource(join(root, ".board", "attachments"), String(resource)))) && e.effect !== "deny") e.effect = "allow"
      }
      if (owned && e.effect === "ask") {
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

    inboxWatch = watchInbox({
      boardDir,
      holding: () => presence.mode === "writer",
      claim: () => presence.claim(),
      board: () => presence.board,
      runner: () => runner,
      primary,
      resolveProposal,
    })
    const noteConfig = (type: string, data: Record<string, unknown>) => {
      const board = presence.board
      const owner = board.lockOwner
      if (presence.mode === "writer" && board.writable && owner && readLock(dirname(logPath))?.id === owner.id) board.note(type, data)
    }
    let agentBurst: { files: string; at: number } | undefined
    configWatch = watchConfig(boardDir, initialConfig, {
      ignoreRemoteError: true,
      agentsDir: join(root, ".opencode", "agents"),
      onConfig(next, changed, recovered) {
        if (changed.length) {
          presence.reconfigure(next)
          void refreshFamilies()
          try { pruneActivity(boardDir, next.observability.keep_days, new Date()) } catch {}
        }
        noteConfig("config_reloaded", recovered ? { changed, recovered } : { changed })
        const board = presence.board
        const owner = board.lockOwner
        if (presence.mode === "writer" && board.writable && owner && readLock(dirname(logPath))?.id === owner.id)
          for (const audit of reconcileAudit(installedDomains(root), board.events)) board.note(audit.type, audit.data)
      },
      onError: (error) => noteConfig("config_reload_failed", { error }),
      onAgents(files, modelChanges) {
        const repeat = repeatedAgentChange(agentBurst, files, Date.now())
        agentBurst = repeat.mark
        if (repeat.skip) return
        void refreshFamilies()
        noteConfig("agents_changed", modelChanges.length ? { files, models: modelChanges } : { files })
        const board = presence.board
        if (presence.mode !== "writer" || !board.writable) return
        let resumed = false
        for (const file of files) {
          const role = file.replace(/\.md$/, "")
          const suspended = board.runner.suspended[role]
          if (suspended?.cause?.kind !== "model_unavailable") continue
          const model = readAgentModels(root, [role])[role]
          const hash = model ? createHash("sha256").update(model).digest("hex") : "unread"
          if (suspended.fingerprint?.model === hash) continue
          board.note("runner_resumed", { role, via: "model_changed" })
          resumed = true
        }
        if (resumed) void runner?.trigger()
      },
    })
    return async () => {
      shellLeases?.releaseAll()
      configWatch.close(); stop.abort(); writerStop.abort(); inboxWatch.close()
      transcript?.close(); transcript = undefined
      const stopping = runner?.halt(presence.mode === "writer" && presence.board.writable, stopReason())
      await presence.close(); await stopping
    }
    } catch (e) {
      shellLeases?.releaseAll()
      configWatch?.close(); stop.abort(); writerStop.abort(); inboxWatch?.close()
      transcript?.close(); transcript = undefined
      const stopping = runner?.halt(!!presence && presence.mode === "writer" && presence.board.writable, stopReason())
      await presence?.close(); await stopping
      throw e
    }
  },
}
