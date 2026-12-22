import { useCallback, useEffect, useRef, useState } from "react"
import type { LiveAgent, Snapshot } from "@openboard/api"
import { useInstances } from "../instances/context"
import { subscribeBoardLive } from "../instances/recovery"
import { derivePresence, presenceTone, type Presence } from "./presence"

export type RailTeammate = { agent: string; presence: Presence; line: string }
export type RailRunner = { on: boolean; paused: boolean; busy: number; max: number }

const FALLBACK_SEED = "v1-0000000000000000"

function agentSummaryLine(a: LiveAgent, p: Presence): string {
  if (p.kind === "working" || p.kind === "lease_low") return a.card?.id ? `${a.card.id}${a.card.title ? ` · ${a.card.title}` : ""}` : "Working"
  if (p.kind === "lease_out") return "Lease expired"
  if (p.kind === "waiting_you") return a.why || "Waiting for you"
  if (p.kind === "suspended") return a.why || "Suspended"
  if (p.kind === "paused") return "Paused"
  if (p.kind === "runner_paused") return "Runner paused"
  return a.why || "Ready"
}

export function useRailAgents() {
  const { client, booted, token, generation, status } = useInstances()
  const terminal = status === "revoked" || status === "expired"
  const genRef = useRef(generation)
  genRef.current = generation
  const [seed, setSeed] = useState(FALLBACK_SEED)
  const [team, setTeam] = useState<RailTeammate[]>([])
  const [runner, setRunner] = useState<RailRunner>({ on: false, paused: false, busy: 0, max: 1 })
  const [toggling, setToggling] = useState(false)
  const [dataGen, setDataGen] = useState(-1)
  const loadRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    setSeed(FALLBACK_SEED)
    setTeam([])
    setRunner({ on: false, paused: false, busy: 0, max: 1 })
    setToggling(false)
    setDataGen(-1)
    if (!booted || !token || terminal) return
    let live = true
    let ctrl: AbortController | null = null
    const load = () => {
      ctrl?.abort()
      ctrl = new AbortController()
      const { signal } = ctrl
      void Promise.all([
        client.getAgents({ signal }),
        client.getSnapshot({ signal }).catch(() => null),
      ]).then(([agentsRes, snap]) => {
        if (!live || signal.aborted) return
        setSeed(agentsRes.avatarSeed || FALLBACK_SEED)
        const rows = agentsRes.agents ?? []
        const s = snap as (Snapshot & { runner?: { state?: string; why?: string; paused?: boolean; slots?: { used?: number; max?: number } } }) | null
        const runnerOn = s?.runner?.state === "on"
        const paused = s?.runner?.paused === true || s?.runner?.state === "paused" || (s?.runner?.state === "off" && s?.runner?.why === "stop file")
        const busy = typeof s?.runner?.slots?.used === "number" ? s.runner.slots.used : rows.filter((r) => r.state === "running").length
        const cfgMax = typeof s?.runner?.slots?.max === "number" && s.runner.slots.max > 0 ? s.runner.slots.max : undefined
        const max = cfgMax ?? Math.max(busy, 1)
        const ctx = {
          now: Date.now(),
          runner: paused ? "paused" as const : "on" as const,
          slots: { used: busy, max, holders: rows.filter((r) => r.state === "running").map((r) => ({ role: r.role, card: r.card?.id ?? "" })) },
          sessions: { used: 0, limit: 100 },
        }
        setTeam(rows.map((a) => {
          const presence = derivePresence(a, ctx)
          return { agent: a.role, presence, line: agentSummaryLine(a, presence) }
        }))
        setRunner({ on: runnerOn, paused, busy, max })
        setDataGen(generation)
      }).catch(() => { /* keep last known */ })
    }
    loadRef.current = load
    load()
    const off = subscribeBoardLive((ev) => {
      if (ev.type === "changed" || ev.type === "activity" || ev.type === "poll" || ev.type === "reset") load()
    })
    return () => { live = false; off(); ctrl?.abort() }
  }, [client, booted, token, generation, terminal])

  const togglePause = useCallback(async () => {
    if (toggling) return
    const g = genRef.current
    setToggling(true)
    try {
      const next = !runner.paused
      const res = await client.postSettingsPause({ paused: next })
      if (genRef.current !== g) return
      setRunner((prev) => ({ ...prev, paused: res.paused }))
      loadRef.current?.()
    } catch { /* ignore */ } finally {
      if (genRef.current === g) setToggling(false)
    }
  }, [client, runner.paused, toggling])

  const stale = dataGen !== generation || !booted || !token || terminal
  const shownTeam = stale ? [] : team
  const dot: "ok" | "warn" | "danger" | null =
    shownTeam.some((t) => presenceTone(t.presence) === "danger") ? "danger"
    : shownTeam.some((t) => presenceTone(t.presence) === "warn") ? "warn"
    : shownTeam.some((t) => presenceTone(t.presence) === "ok") ? "ok"
    : null

  return stale
    ? { seed: FALLBACK_SEED, team: shownTeam, runner: { on: false, paused: false, busy: 0, max: 1 }, toggling: false, togglePause, dot }
    : { seed, team: shownTeam, runner, toggling, togglePause, dot }
}
