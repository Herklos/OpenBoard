import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readdirSync, readSync, watch, type FSWatcher } from "node:fs"
import { basename, dirname, isAbsolute, join } from "node:path"
import type { ActivityLine } from "./activity.ts"
import { localDayStart } from "./clock.ts"
import { watchConfig } from "./config-watch.ts"
import { loadConfig, type UsageWarn } from "./config.ts"
import { ownershipMap } from "./domain.ts"
import type { BoardEvent } from "./events.ts"
import { usageWarnings } from "./stats.ts"
import { waitingLine } from "./status.ts"
import { formatEvent, formatStatus, formatToolGroup, groupAuthSuspensions, logText, repeatedAgentChange, tailMatch, type TailFilter } from "./tail.ts"
import { clip } from "./text.ts"

export type UpLogLevel = "quiet" | "info" | "normal" | "verbose"

export function upLine(at: Date, tag: string, message: string, max = 200): string {
  const tty = process.stdout.isTTY
  const time = at.toTimeString().slice(0, 8)
  const line = clip(`${time}  ${tag.padEnd(8)}  ${message}`, max)
  return tty ? `\x1b[2m${time}\x1b[0m${clip(line.slice(time.length), max - 8 - time.length)}` : line
}

type Options = {
  root: string
  logPath: string
  level?: UpLogLevel
  pinned?: boolean
  out: (line: string) => void
  now: () => Date
  domainTitles?: ReadonlyMap<string, string>
  secrets?: readonly string[]
  reloadModels?: (roles: string[]) => boolean
  filter?: TailFilter
  json?: boolean
}

type Run = { role: string; at: number; card?: string; step?: string; model?: string; steps: number; lastTool?: string; lastToolAt?: number }
type ToolBuf = { role: string; calls: { tool?: string; target?: string }[]; last: number }

export function startUpLog({ root, logPath, level: levelOption, pinned: pinnedOption, out, now, domainTitles, secrets = [], reloadModels, filter, json }: Options): { stop(): void } {
  const pinned = pinnedOption ?? levelOption !== undefined
  let level: UpLogLevel = levelOption ?? "normal"
  let show = ["sessions", "tools", "flow", "config"]
  let logFile = ""
  const records = new Map<string, { kind: string; domain: string; phase: string; title?: string }>()
  const held = new Map<string, string>()
  const cardRoles = new Map<string, string[]>()
  const engaged = new Set<string>()
  const running = new Map<string, Run>()
  const tools = new Map<string, ToolBuf>()
  const daily = new Map<string, number>()
  let usageEvents: BoardEvent[] = []
  const warned = new Set<keyof UsageWarn>()
  const warnUsage = !filter && !json
  let usageDay = localDayStart(now())
  let warn: UsageWarn | undefined
  const domainTitle = (name: string) => domainTitles?.get(name) ?? name
  let agentMark: { files: string; at: number } | undefined
  let reloadedAt = -Infinity
  let reloadedOk = false
  let limit: number | undefined
  let owners: ReadonlyMap<string, string> | undefined
  const applyConfig = (config: ReturnType<typeof loadConfig>) => {
    warn = config.usage?.warn
    limit = config.runner.max_sessions_per_day
    owners = ownershipMap(Object.values(config.domains))
    if (!pinned && config.observability) level = config.observability.terminal
    if (config.observability) {
      show = [...config.observability.show]
      logFile = config.observability.log_file
    }
  }
  let initial: ReturnType<typeof loadConfig> | undefined
  try {
    initial = loadConfig(join(root, ".board"))
    applyConfig(initial)
  } catch { /* a missing config leaves names and limits unavailable */ }

  let lastOut = now().getTime()
  let lastStatus = ""
  const emit = (at: Date, tag: string, message: string, max = 200) => {
    out(upLine(at, tag, message, max))
    lastOut = now().getTime()
    if (!logFile) return
    try {
      const path = isAbsolute(logFile) ? logFile : join(root, logFile)
      mkdirSync(dirname(path), { recursive: true })
      appendFileSync(path, JSON.stringify({ ts: at.toISOString(), tag, message }) + "\n")
    } catch { /* a log file must not stop the stream */ }
  }

  const flushTools = (session: string, at: number, force: boolean) => {
    const buf = tools.get(session)
    if (!buf || (!force && at - buf.last < 5_000)) return
    tools.delete(session)
    if (level !== "verbose" && !show.includes("tools")) return
    if (level === "quiet") return
    emit(new Date(buf.last), buf.role, formatToolGroup(buf.calls))
  }

  function consume(event: BoardEvent, live: boolean) {
    const { type, data: d, ts } = event
    const id = typeof d.id === "string" ? d.id : ""
    const session = typeof d.session === "string" ? d.session : ""
    const at = Date.parse(ts)
    const active = running.get(session)
    const leaseSession = (d.lease as { session?: string } | undefined)?.session
    if (type === "filed" && id) {
      const kind = typeof d.kind === "string" ? d.kind : ""
      records.set(id, { kind, domain: typeof d.domain === "string" ? d.domain : owners?.get(kind) ?? "", phase: "queued" })
    }
    if (type === "filed" && id && typeof d.title === "string") {
      const known = records.get(id)
      if (known) known.title = d.title
    }
    if (type === "claimed" && id) {
      const role = (d.lease as { role?: string } | undefined)?.role
      const stack = cardRoles.get(id) ?? []
      if (role && stack.at(-1) !== role) stack.push(role)
      cardRoles.set(id, stack)
    }
    const matched = !filter || tailMatch(event, filter)
    if (live && json && matched) {
      out(JSON.stringify(event))
      lastOut = now().getTime()
    }
    const showLive = live && !json && matched
    if (showLive && session && type !== "runner_tool") flushTools(session, Number.isFinite(at) ? at : now().getTime(), true)
    if (showLive) {
      const from = (d.handoff as { from?: string } | undefined)?.from
      const stack = cardRoles.get(id)
      let entry = formatEvent(event, {
        card: type === "runner_stopped" && typeof d.record === "string" ? d.record : held.get(session) ?? active?.card,
        runnerClaim: !!leaseSession && running.has(leaseSession),
        elapsed: active && Number.isFinite(at) ? at - active.at : undefined,
        source: from ? records.get(from) : undefined,
        target: records.get(id),
        sentTo: type === "advanced" && stack ? (stack.length >= 2 ? stack.at(-2) : stack.at(-1)) : undefined,
        level, show, domainTitle, secrets,
      })
      if (type === "agents_changed" && entry) {
        const when = Number.isFinite(at) ? at : now().getTime()
        const repeat = repeatedAgentChange(agentMark, d.files, when)
        agentMark = repeat.mark
        if (repeat.skip) entry = undefined
        else {
          const models = Array.isArray(d.models) ? d.models.filter((item): item is string => typeof item === "string" && item.length > 0) : []
          if (models.length && reloadModels) {
            let ok = reloadedOk
            if (when - reloadedAt >= 1500) {
              reloadedAt = when
              try { ok = reloadModels(models) } catch { ok = false }
              reloadedOk = ok
            }
            if (ok) {
              out(upLine(Number.isFinite(at) ? new Date(at) : now(), entry.tag, entry.message.replace(/ \(run opencode reload[\s\S]*$/, "")))
              out(upLine(Number.isFinite(at) ? new Date(at) : now(), entry.tag, `reloaded opencode: ${models.join(", ")} model changed`))
              entry = undefined
            }
          }
        }
      }
      if (entry && (entry.level !== "verbose" || level === "verbose"))
        emit(Number.isFinite(at) ? new Date(at) : now(), entry.tag, entry.message)
    }

    if ((type === "runner_started" && d.retry !== true) || (type === "runner_stopped" && d.counted !== true && d.reason === "start_failed" && !session && d.outcome === "failed")) {
      if (Number.isFinite(at)) {
        const day = new Date(at).toISOString().slice(0, 10)
        daily.set(day, (daily.get(day) ?? 0) + 1)
      }
    }
    if (type === "runner_started" && session && !running.has(session)) running.set(session, { role: typeof d.role === "string" ? d.role : "?", at: Number.isFinite(at) ? at : now().getTime(), card: held.get(session), steps: 0 })
    if (type === "runner_stopped") {
      running.delete(session)
      if (warnUsage && at >= usageDay) usageEvents.push(event)
    }
    if (type === "server_started") { running.clear(); engaged.clear() }
    const tool = typeof d.tool === "string" ? d.tool : typeof d.last_tool === "string" ? d.last_tool : ""
    const actor = session || leaseSession
    if (tool && actor) {
      engaged.add(actor)
      const run = running.get(actor)
      if (run && type === "runner_tool") {
        run.lastTool = tool
        run.lastToolAt = Number.isFinite(at) ? at : now().getTime()
      }
    }
    const record = records.get(id)
    if (type === "claimed") {
      if (leaseSession) {
        held.set(leaseSession, id)
        engaged.add(leaseSession)
        const run = running.get(leaseSession)
        if (run) {
          run.card = id
          if (typeof d.step === "string") run.step = d.step
        }
      }
      if (record) record.phase = "leased"
    } else if (["advanced", "held", "released", "lease_expired", "lease_released", "requeued"].includes(type)) {
      for (const [holder, card] of held) if (card === id) held.delete(holder)
      if (record) record.phase = typeof d.phase === "string" ? d.phase : "queued"
    }
  }

  let offset = 0
  let identity: string | undefined
  let startupTail: Buffer | undefined
  const buffer = Buffer.alloc(64 * 1024)

  function read(live: boolean) {
    let fd: number
    try { fd = openSync(logPath, "r") } catch { return }
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile()) return
      const key = `${stat.dev}:${stat.ino}`
      if (identity !== key || stat.size < offset) {
        offset = 0
        identity = key
        startupTail = undefined
        records.clear()
        held.clear()
        cardRoles.clear()
        engaged.clear()
        running.clear()
        tools.clear()
        daily.clear()
        usageEvents.length = 0
      }
      const batch: { event: BoardEvent; live: boolean }[] = []
      let pending: Buffer = Buffer.alloc(0)
      let cursor = offset
      while (cursor < stat.size) {
        const count = readSync(fd, buffer, 0, Math.min(buffer.length, stat.size - cursor), cursor)
        if (!count) break
        cursor += count
        const bytes = pending.length ? Buffer.concat([pending, buffer.subarray(0, count)]) : buffer.subarray(0, count)
        let start = 0
        for (let end = bytes.indexOf(10); end !== -1; end = bytes.indexOf(10, start)) {
          const line = bytes.subarray(start, end)
          offset += end - start + 1
          start = end + 1
          const historical = startupTail && line.subarray(0, startupTail.length).equals(startupTail)
          startupTail = undefined
          let event: BoardEvent
          try { event = JSON.parse(line.toString("utf8")) as BoardEvent } catch { continue }
          if (typeof event?.type === "string" && typeof event.ts === "string" && event.data && typeof event.data === "object")
            batch.push({ event, live: live && !historical })
        }
        pending = Buffer.from(bytes.subarray(start))
      }
      if (json) {
        for (const row of batch) consume(row.event, row.live)
      }
      let i = 0
      while (!json && i < batch.length) {
        const row = batch[i]!
        const provider = row.live && row.event.type === "runner_suspended" && !String(row.event.data.reason ?? "").startsWith("Needs you:")
          && (row.event.data.cause as { kind?: string; provider?: string } | undefined)?.kind === "auth"
          ? (row.event.data.cause as { provider?: string }).provider : undefined
        if (!provider) { consume(row.event, row.live); i++; continue }
        let j = i + 1
        while (j < batch.length) {
          const next = batch[j]!
          const nextProvider = next.live && next.event.type === "runner_suspended" && !String(next.event.data.reason ?? "").startsWith("Needs you:")
            ? (next.event.data.cause as { kind?: string; provider?: string } | undefined)?.provider : undefined
          if (nextProvider?.toLowerCase() !== provider.toLowerCase()) break
          j++
        }
        const shown = groupAuthSuspensions(batch.slice(i, j).map((item) => item.event))[0]!
        consume(shown, true)
        for (let k = i + 1; k < j; k++) consume(batch[k]!.event, false)
        i = j
      }
      if (!live && pending.length) startupTail = pending
    } finally { closeSync(fd) }
  }

  const activityDir = join(root, ".board", "state", "activity")
  const actOffsets = new Map<string, number>()

  function onActivity(line: ActivityLine, live: boolean) {
    const at = Date.parse(line.ts)
    const when = Number.isFinite(at) ? at : now().getTime()
    const matched = !filter || tailMatch(line, filter)
    if (live && json && matched) {
      out(JSON.stringify(line))
      lastOut = now().getTime()
    }
    const showLive = live && !json && matched
    if (showLive && line.type !== "tool") flushTools(line.session, when, true)
    let run = running.get(line.session)
    if (line.type === "start") {
      run = { role: line.role, at: when, model: line.model, steps: run?.steps ?? 0, card: run?.card, step: run?.step, lastTool: run?.lastTool, lastToolAt: run?.lastToolAt }
      running.set(line.session, run)
    } else if (line.type === "claim") {
      run = run ?? { role: line.role, at: when, steps: 0 }
      if (line.card) run.card = line.card
      if (line.step) run.step = line.step
      run.role = line.role || run.role
      running.set(line.session, run)
      if (line.card) {
        held.set(line.session, line.card)
        const stack = cardRoles.get(line.card) ?? []
        if (stack.at(-1) !== line.role) stack.push(line.role)
        cardRoles.set(line.card, stack)
      }
    } else if (line.type === "tool") {
      run = run ?? { role: line.role, at: when, steps: 0 }
      run.steps++
      run.lastTool = line.tool
      run.lastToolAt = when
      run.role = line.role || run.role
      running.set(line.session, run)
      engaged.add(line.session)
      if (!showLive || level === "quiet") return
      if (level === "verbose") {
        const entry = formatEvent(line, { level, show, domainTitle, secrets })
        if (entry && typeof entry !== "string") emit(new Date(when), entry.tag, entry.message)
        return
      }
      const buf = tools.get(line.session)
      if (buf && when - buf.last > 5_000) flushTools(line.session, when, true)
      const next = tools.get(line.session) ?? { role: line.role, calls: [], last: when }
      next.calls.push({ tool: line.tool, target: line.target })
      next.last = when
      next.role = line.role
      tools.set(line.session, next)
      return
    } else if (line.type === "end") {
      const card = run?.card ?? held.get(line.session)
      if (showLive) {
        const entry = formatEvent(line, { level, show, domainTitle, secrets, card, model: run?.model })
        if (entry && typeof entry !== "string") emit(new Date(when), entry.tag, entry.message)
      }
      running.delete(line.session)
      return
    }
    if (!showLive || !run) return
    const card = run.card ?? held.get(line.session)
    const entry = formatEvent(line, { level, show, domainTitle, secrets, card, title: card ? records.get(card)?.title : undefined, model: run.model, step: run.step })
    if (entry && typeof entry !== "string") emit(new Date(when), entry.tag, entry.message)
  }

  function readActivity(live: boolean) {
    let names: string[] = []
    try { names = readdirSync(activityDir).filter((name) => /^\d{4}-\d{2}-\d{2}\.ndjson$/.test(name)).sort() }
    catch { return }
    for (const name of names) {
      const path = join(activityDir, name)
      let fd: number
      try { fd = openSync(path, "r") } catch { continue }
      try {
        const stat = fstatSync(fd)
        let origin = actOffsets.get(path) ?? 0
        if (stat.size < origin) origin = 0
        let cursor = origin
        const chunks: Buffer[] = []
        while (cursor < stat.size) {
          const count = readSync(fd, buffer, 0, Math.min(buffer.length, stat.size - cursor), cursor)
          if (!count) break
          chunks.push(Buffer.from(buffer.subarray(0, count)))
          cursor += count
        }
        const bytes = chunks.length ? Buffer.concat(chunks) : Buffer.alloc(0)
        let start = 0
        for (let end = bytes.indexOf(10); end !== -1; end = bytes.indexOf(10, start)) {
          const text = bytes.subarray(start, end).toString("utf8")
          start = end + 1
          let row: ActivityLine
          try { row = JSON.parse(text) as ActivityLine } catch { continue }
          if (row && typeof row.ts === "string" && typeof row.session === "string" && typeof row.type === "string") onActivity(row, live)
        }
        actOffsets.set(path, origin + start)
      } finally { closeSync(fd) }
    }
  }

  let waiting: string | undefined
  let waitingCheckedAt = -Infinity
  let waitingPosition = ""
  const statusText = (at: Date) => {
    let needs = 0
    let queued = 0
    for (const { phase } of records.values()) {
      if (phase === "queued") queued++
      if (phase === "awaiting_approval" || phase === "held") needs++
    }
    const sessions = daily.get(at.toISOString().slice(0, 10)) ?? 0
    let reason: string | undefined
    if (queued && !running.size) {
      const position = `${identity}:${offset}`
      if (position !== waitingPosition || at.getTime() - waitingCheckedAt >= 10_000) {
        waitingPosition = position
        waitingCheckedAt = at.getTime()
        try { waiting = waitingLine(root, logPath, at) } catch { waiting = undefined }
      }
      reason = waiting
    }
    const rows = [...running.entries()].map(([session, run]) => ({
      role: logText(run.role, 40, secrets),
      card: logText(held.get(session) ?? run.card, 40, secrets) || undefined,
      step: logText(run.step, 80, secrets) || undefined,
      elapsedMs: Math.max(0, at.getTime() - run.at),
      steps: run.steps,
      lastTool: logText(run.lastTool, 40, secrets) || undefined,
      lastToolMs: run.lastToolAt === undefined ? undefined : Math.max(0, at.getTime() - run.lastToolAt),
    }))
    return logText(formatStatus({ running: rows, needs, queued, sessions, waiting: rows.length ? undefined : reason }), 500, secrets)
  }

  read(false)
  readActivity(false)
  function refresh() {
    if (warnUsage) {
      const day = localDayStart(now())
      if (day !== usageDay) {
        usageDay = day
        warned.clear()
        usageEvents = usageEvents.filter((event) => Date.parse(event.ts) >= day)
      }
    }
    read(true)
    readActivity(true)
    const at = now()
    if (warnUsage && ((warn?.tokens !== undefined && !warned.has("tokens")) || (warn?.cost !== undefined && !warned.has("cost")))) {
      for (const { key, text } of usageWarnings(usageEvents, warn, at)) {
        if (warned.has(key)) continue
        warned.add(key)
        emit(at, "status", text)
      }
    }
    for (const session of [...tools.keys()]) flushTools(session, at.getTime(), false)
    if (at.getTime() - lastOut < 60_000) return
    const text = statusText(at)
    if (!text || text === lastStatus) return
    lastStatus = text
    emit(at, "status", text, 540)
  }

  let watcher: FSWatcher | undefined
  let actWatch: FSWatcher | undefined
  try {
    const name = basename(logPath)
    watcher = watch(dirname(logPath), (_, changed) => { if (!changed || changed === name) refresh() })
    watcher.on("error", () => watcher?.close())
  } catch { /* poll also handles a missing directory */ }
  try {
    actWatch = watch(activityDir, () => refresh())
    actWatch.on("error", () => actWatch?.close())
  } catch { /* the poll reads the directory once it exists */ }
  let configWatch: { close(): void } | undefined
  if (initial) {
    try {
      configWatch = watchConfig(join(root, ".board"), initial, { debounceMs: 30, onConfig: applyConfig })
    } catch { /* config is optional for a bare log */ }
  }
  const poll = setInterval(refresh, 1000)
  return { stop() { clearInterval(poll); watcher?.close(); actWatch?.close(); configWatch?.close() } }
}
