import { closeSync, fstatSync, openSync, readSync, watch, type FSWatcher } from "node:fs"
import { basename, dirname, join } from "node:path"
import { loadConfig } from "./config.ts"
import { ownershipMap } from "./domain.ts"
import type { BoardEvent } from "./events.ts"
import { waitingLine } from "./status.ts"
import { duration, formatEvent, groupAuthSuspensions, logText, repeatedAgentChange } from "./tail.ts"
import { clip } from "./text.ts"

export type UpLogLevel = "quiet" | "info" | "verbose"

export function upLine(at: Date, tag: string, message: string, max = 200): string {
  const tty = process.stdout.isTTY
  const time = tty ? at.toTimeString().slice(0, 8) : at.toISOString().replace(/Z$/, "+00:00")
  const line = clip(`${time}  ${tag.padEnd(8)}  ${message}`, max)
  return tty ? `\x1b[2m${time}\x1b[0m${clip(line.slice(time.length), max - 8 - time.length)}` : line
}

type Options = {
  root: string
  logPath: string
  level: UpLogLevel
  out: (line: string) => void
  now: () => Date
  domainTitles?: ReadonlyMap<string, string>
  secrets?: readonly string[]
  reloadModels?: (roles: string[]) => boolean
}

export function startUpLog({ root, logPath, level, out, now, domainTitles, secrets = [], reloadModels }: Options): { stop(): void } {
  if (level === "quiet") return { stop() {} }

  const records = new Map<string, { kind: string; domain: string; phase: string }>()
  const held = new Map<string, string>()
  const engaged = new Set<string>()
  const running = new Map<string, { role: string; at: number; card?: string }>()
  const daily = new Map<string, number>()
  const domainTitle = (name: string) => domainTitles?.get(name) ?? name
  let agentMark: { files: string; at: number } | undefined
  let reloadedAt = -Infinity
  let reloadedOk = false
  let limit: number | undefined
  let owners: ReadonlyMap<string, string> | undefined
  try {
    const config = loadConfig(join(root, ".board"))
    limit = config.runner.max_sessions_per_day
    owners = ownershipMap(Object.values(config.domains))
  } catch { /* a missing config leaves names and limits unavailable */ }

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
    if (live) {
      const from = (d.handoff as { from?: string } | undefined)?.from
      let entry = formatEvent(event, {
        card: type === "runner_stopped" && typeof d.record === "string" ? d.record : held.get(session) ?? active?.card,
        runnerClaim: !!leaseSession && running.has(leaseSession),
        elapsed: active && Number.isFinite(at) ? at - active.at : undefined,
        source: from ? records.get(from) : undefined,
        target: records.get(id),
        domainTitle,
        secrets,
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
        out(upLine(Number.isFinite(at) ? new Date(at) : now(), entry.tag, entry.message))
    }

    if (type === "runner_started" || (type === "runner_stopped" && d.reason === "start_failed" && !session && d.outcome === "failed")) {
      if (Number.isFinite(at)) {
        const day = new Date(at).toISOString().slice(0, 10)
        daily.set(day, (daily.get(day) ?? 0) + 1)
      }
    }
    if (type === "runner_started" && session) running.set(session, { role: typeof d.role === "string" ? d.role : "?", at: Number.isFinite(at) ? at : now().getTime(), card: held.get(session) })
    if (type === "runner_stopped") running.delete(session)
    if (type === "server_started") { running.clear(); engaged.clear() }
    const tool = typeof d.tool === "string" ? d.tool : typeof d.last_tool === "string" ? d.last_tool : ""
    const actor = session || leaseSession
    if (tool && actor) engaged.add(actor)
    const record = records.get(id)
    if (type === "claimed") {
      if (leaseSession) {
        held.set(leaseSession, id)
        engaged.add(leaseSession)
        const run = running.get(leaseSession)
        if (run) run.card = id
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
        engaged.clear()
        running.clear()
        daily.clear()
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
      let i = 0
      while (i < batch.length) {
        const row = batch[i]!
        const provider = row.live && row.event.type === "runner_suspended"
          && (row.event.data.cause as { kind?: string; provider?: string } | undefined)?.kind === "auth"
          ? (row.event.data.cause as { provider?: string }).provider : undefined
        if (!provider) { consume(row.event, row.live); i++; continue }
        let j = i + 1
        while (j < batch.length) {
          const next = batch[j]!
          const nextProvider = next.live && next.event.type === "runner_suspended"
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

  let lastPulse = -Infinity
  let lastTick = now().getTime()
  let waiting: string | undefined
  let waitingCheckedAt = -Infinity
  let waitingPosition = ""
  const counts = (at: Date) => {
    let needs = 0
    let queued = 0
    for (const { phase } of records.values()) {
      if (phase === "queued") queued++
      if (phase === "awaiting_approval" || phase === "held") needs++
    }
    const sessions = daily.get(at.toISOString().slice(0, 10)) ?? 0
    const activity = [...running].map(([session, run]) => {
      const card = held.get(session)
      const fresh = !card && !engaged.has(session)
      return `${logText(run.role, 40, secrets)}${card ? ` on ${logText(card, 32, secrets)}` : ""}, ${duration(at.getTime() - run.at)}${fresh ? ", no claim yet" : ""}`
    }).join("; ")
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
    return { queued, pulse: logText(`pulse · ${running.size} running${activity ? ` (${activity})` : ""} · ${needs} need you · ${queued} queued · ${sessions}${limit === undefined ? "" : `/${limit}`} sessions today${reason ? ` · ${reason}` : ""}`, 500, secrets) }
  }

  read(false)
  let previousPulse = counts(now()).pulse
  function refresh() {
    read(true)
    const at = now()
    const time = at.getTime()
    const tickDue = level === "verbose" && time - lastTick >= 30_000
    if (!tickDue && time - lastPulse < 60_000) return
    const { queued, pulse } = counts(at)
    if (tickDue) {
      lastTick = time
      out(upLine(at, "runner", logText(`tick: ${running.size} running, ${queued} queued`)))
    }
    if (pulse !== previousPulse && time - lastPulse >= 60_000) {
      previousPulse = pulse
      lastPulse = time
      out(upLine(at, "up", pulse, 540))
    }
  }

  let watcher: FSWatcher | undefined
  try {
    const name = basename(logPath)
    watcher = watch(dirname(logPath), (_, changed) => { if (!changed || changed === name) refresh() })
    watcher.on("error", () => watcher?.close())
  } catch { /* poll also handles a missing directory */ }
  const poll = setInterval(refresh, 1000)
  return { stop() { clearInterval(poll); watcher?.close() } }
}
