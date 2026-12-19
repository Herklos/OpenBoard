import { useEffect, useRef, useState } from "preact/hooks"
import { go, home, liveAgents, needs, openId, postAction, shellStatus, writeMode } from "../data.ts"
import { logHref, openLog } from "../log/open.ts"
import { formatElapsed } from "../present.ts"
import { agentsPopover, type AgentPill, type SessionRow } from "../states.ts"
import { IdChip } from "../ui/id-chip.tsx"
import { runStallAction } from "./act.ts"
import { popBlock, rankBlockers } from "./copy.ts"
import { asBlockers, type StallBlocker } from "./types.ts"

function Ico({ d, n = 14, c }: { d: string; n?: number; c?: string }) {
  return <svg class={c} width={n} height={n} viewBox="0 0 24 24" aria-hidden="true"><path d={d} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
}

const ALERT = "M12 3 2.5 20.5h19L12 3zM12 10v4M12 17h.01"
const FILEX = "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9.5 12.5l5 5M14.5 12.5l-5 5"
const CHEV = "m9 6 6 6-6 6"
const PAUSE = "M7 5v14M17 5v14"
const PLAY = "M8 5v14l11-7z"

function headerMark(pill: AgentPill): string {
  if (pill.kind === "paused" || pill.kind === "idle" || pill.kind === "offline" || pill.kind === "no-server") return "ring"
  if (pill.kind === "suspended" || pill.kind === "limit" || pill.kind === "stopped") return "warn"
  if (pill.mark === "octagon") return "stop"
  if (pill.mark === "limit") return "clock"
  return pill.mark
}

function elapsedOf(row: SessionRow, now: number): string {
  if (!row.startedAt) return row.elapsed
  const start = Date.parse(row.startedAt)
  return Number.isFinite(start) ? formatElapsed(Math.max(0, now - start)) : row.elapsed
}

export function AgentsPop({ pill, onClose }: { pill: AgentPill; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null)
  const [now, setNow] = useState(() => Date.now())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [said, setSaid] = useState("")
  const [opt, setOpt] = useState<"" | "pause" | "resume">("")
  const blockers = asBlockers(shellStatus.value.blockers ?? needs.value?.blockers)
  const rows = liveAgents.value.filter((agent) => agent.state === "running").map((agent) => ({
    role: agent.role,
    card: agent.card?.id ?? "",
    title: agent.card?.title ?? "",
    elapsed: "",
    startedAt: agent.startedAt,
    session: agent.session,
  }))
  const facts = home.value.todayFacts
  const runnerPaused = pill.kind === "paused" || blockers.some((row) => row.reason === "paused")
  const shown = opt ? { ...pill, kind: opt === "pause" ? "paused" : rows.length ? "running" : "idle" } : pill
  const model = agentsPopover({ running: rows, sessions: facts?.sessions, limit: facts?.limit, pill: shown })
  const paused = opt ? opt === "pause" : runnerPaused || model.paused
  const pop = { ...model, paused, pause: paused ? "Resume all" : "Pause all" }
  const rejected = shellStatus.value.rejected
  const files = `${rejected} rejected inbox ${rejected === 1 ? "file" : "files"}`
  const blocks = rankBlockers(blockers).map((row) => ({ row, ...popBlock(row) })).filter((block) => !block.skip)
  const pct = pop.limit > 0 ? Math.min(100, Math.round((pop.used / pop.limit) * 100)) : 0
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])
  useEffect(() => {
    if ((opt === "pause" && runnerPaused) || (opt === "resume" && !runnerPaused)) setOpt("")
  }, [opt, runnerPaused])
  useEffect(() => {
    const node = root.current
    const focus = node?.querySelector<HTMLElement>(".ap-row:not(:disabled)") ?? node?.querySelector<HTMLElement>(".pop-acts .btn-accent") ?? node?.querySelector<HTMLElement>(".ap-foot a")
    focus?.focus()
    const onDown = (event: MouseEvent) => {
      const target = event.target
      if (!(target instanceof Node) || node?.contains(target)) return
      if (target instanceof Element && target.closest("[data-status]")) return
      onClose()
    }
    document.addEventListener("mousedown", onDown)
    return () => {
      document.removeEventListener("mousedown", onDown)
      const active = document.activeElement
      const opener = document.querySelector<HTMLElement>("[data-status]")
      if (opener && (!active || active === document.body || node?.contains(active))) opener.focus()
    }
  }, [])
  const goHash = (hash: string) => { onClose(); go(hash) }
  const openCard = (card: string) => { onClose(); openId.value = card }
  const act = (id: string, row: StallBlocker) => {
    if (!writeMode.value && id !== "inspect_card" && id !== "open_agents") return
    void runStallAction(id, row, row.triggerCard?.id ?? ""); onClose()
  }
  const onPause = () => {
    if (busy || !writeMode.value) return
    setBusy(true)
    setError("")
    const verb = pop.paused ? "resume" : "pause"
    const run = pop.paused
      ? runStallAction("resume_runner", undefined, "").then((result) => ({ ok: result.ok, queued: Boolean(result.queued), reason: result.reason }))
      : postAction({ action: "runner_stop" }).then((result) => ({ ok: result.status === 202, queued: false, reason: result.outcome }))
    void run.then((result) => {
      if (!result.ok) setError(`Couldn't ${verb}: ${result.reason || "failed"}.`)
      else if (result.queued) setSaid("Resume queued.")
      else { setOpt(verb); if (verb === "pause") setSaid("Paused") }
    }).catch(() => setError(`Couldn't ${verb}: failed.`)).finally(() => setBusy(false))
  }
  return (
    <>
    <div class="ap-scrim" />
    <div class="menu agents-pop" role="dialog" aria-labelledby="ap-title" data-agents-pop ref={root}>
      <span class="vh" aria-live="polite">{said}</span>
      <header class="ap-head">
        <div class="ap-title">
          <span class="agents-mark" data-mark={headerMark(shown)} data-degraded={shown.degraded && shown.kind === "running" ? "" : undefined} aria-hidden="true" />
          <h2 id="ap-title">{pop.title}</h2>
        </div>
        {pop.limit > 0 ? <div class="ap-budget">
          <span class="ap-meter" role="meter" aria-valuemin={0} aria-valuemax={pop.limit} aria-valuenow={Math.min(pop.used, pop.limit)} aria-label={pop.detail} data-tone={pop.used / pop.limit >= 0.8 ? "warn" : undefined}>
            <i style={`width:${pct}%${pop.used > 0 ? "" : ";min-width:0"}`} />
          </span>
          <span><b>{pop.used}</b> of {pop.limit} sessions today</span>
        </div> : null}
      </header>
      {blocks.map((block) => (
        <div class="pop-block" role="status" key={block.row.reason} data-blocker={block.row.reason}>
          <Ico d={ALERT} n={16} />
          <div>
            <p><strong>{block.lead}</strong>{block.rest ? <> <span>{block.rest}</span></> : null}</p>
            {block.primary || block.secondary ? <div class="pop-acts">
              {block.primary ? <button type="button" class="btn btn-accent" aria-disabled={!writeMode.value && block.primary.id !== "inspect_card" && block.primary.id !== "open_agents" || undefined} onClick={() => act(block.primary!.id, block.row)}>{block.primary.label}</button> : null}
              {block.secondary ? <button type="button" class="btn btn-ghost" aria-disabled={!writeMode.value && block.secondary.id !== "inspect_card" && block.secondary.id !== "open_agents" || undefined} onClick={() => act(block.secondary!.id, block.row)}>{block.secondary.label}</button> : null}
            </div> : null}
          </div>
        </div>
      ))}
      {pop.rows.length ? <section class="ap-sessions">
        <div class="ap-label"><span>Live sessions</span><span>{pop.rows.length}</span></div>
        <ul class="ap-list">
          {pop.rows.map((row) => {
            const elapsed = elapsedOf(row, now)
            return <li key={`${row.role}-${row.card}`}>
              <button type="button" class="ap-row" aria-label={`Open ${row.card}: ${row.title}. ${row.role}, running ${elapsed}`} disabled={!row.card} onClick={() => openCard(row.card)}>
                <span class="ap-meta">
                  <span class="ap-role">{row.role}</span>
                  {row.card ? <IdChip id={row.card} /> : null}
                  <span class="ap-time">{elapsed}</span>
                  <Ico d={CHEV} c="ap-chev" />
                </span>
                <span class="ap-name">{row.title}</span>
              </button>
              {row.session ? <a class="linkish" href={logHref(row.session, row.card)} onClick={(event) => { event.preventDefault(); openLog(row.session!, row.card, event.currentTarget); onClose() }}>View log</a> : null}
            </li>
          })}
        </ul>
      </section> : <p class="ap-empty"><span>No live sessions{pop.paused ? <small>Nothing starts until you resume.</small> : null}</span></p>}
      {rejected > 0 ? <a class="ap-strip" href="#/needs" onClick={(event) => { event.preventDefault(); goHash("#/needs") }}>
        <Ico d={FILEX} />
        {files}
        <strong>Show in Needs me</strong>
        <Ico d={CHEV} />
      </a> : null}
      {error ? <p class="ap-error" role="alert">{error}</p> : null}
      <footer class="ap-foot">
        <a class="btn btn-ghost" href="#/agents" onClick={(event) => { event.preventDefault(); goHash("#/agents") }}>{pop.all} ›</a>
        <button type="button" class={pop.paused ? "btn btn-accent" : "btn btn-secondary"} aria-busy={busy || undefined} aria-disabled={busy || !writeMode.value || undefined} onClick={onPause}>
          <Ico d={pop.paused ? PLAY : PAUSE} />
          {busy ? (pop.paused ? "Resuming…" : "Pausing…") : pop.pause}
        </button>
      </footer>
    </div>
    </>
  )
}
