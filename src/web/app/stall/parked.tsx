import { CirclePause } from "lucide-preact"
import { needs } from "../data.ts"
import { logHref, openLog } from "../log/open.ts"
import { decidePayload, type Seen } from "../model.ts"
import { toast } from "../ui/toast.tsx"
import { say } from "../ui/use-action.tsx"
import { deliverStall } from "./act.ts"
import { loopPauseLabel } from "./face.ts"
import { formatReset } from "./time.ts"
import type { ParkedInfo } from "./types.ts"

const ARCHIVE_UNDO_MS = 6000
const archiveTimers = new Map<string, ReturnType<typeof setTimeout>>()

export function readSeen(record: { seen?: unknown } | null | undefined): Seen | undefined {
  const seen = record?.seen
  if (!seen || typeof seen !== "object") return
  const row = seen as { phase?: unknown; step?: unknown; pendingHash?: unknown }
  if (typeof row.phase !== "string" || typeof row.step !== "string" || typeof row.pendingHash !== "string") return
  return { phase: row.phase, step: row.step, pendingHash: row.pendingHash }
}

function seenFor(id: string, record?: { seen?: unknown }): Seen | undefined {
  return readSeen(record) ?? readSeen((needs.value.items ?? []).find((item) => item.id === id) as { seen?: unknown } | undefined)
}

export type { ParkedInfo }

function parkedBody(id: string, action: "requeue" | "cancel", seen?: Seen): Record<string, unknown> {
  if (action === "requeue" && seen) return decidePayload("requeue", id, seen)
  if (seen) return { action, id, seen }
  return { action, id }
}

async function sendParked(id: string, action: "requeue" | "cancel", seen?: Seen) {
  const result = await deliverStall(parkedBody(id, action, seen))
  if (result.queued) {
    const line = "Saved offline. Will send when back online."
    toast(line)
    say(line, "polite")
    return
  }
  if (result.status !== 202) { toast(result.outcome || "Couldn't update the card."); return }
  if (action === "requeue") {
    const line = `${id} re-queued.`
    toast(line)
    say(line, "polite")
  }
}

function parkedAct(id: string, action: "requeue" | "cancel", record?: { seen?: unknown }) {
  const seen = seenFor(id, record)
  if (action === "cancel") {
    say(`${id} archived.`, "polite")
    toast(`${id} archived.`, () => {
      const timer = archiveTimers.get(id)
      if (timer) clearTimeout(timer)
      archiveTimers.delete(id)
      say(`${id} archive undone.`, "polite")
    })
    const timer = setTimeout(() => {
      archiveTimers.delete(id)
      void sendParked(id, "cancel", seen)
    }, ARCHIVE_UNDO_MS)
    archiveTimers.set(id, timer)
    return
  }
  void sendParked(id, "requeue", seen)
}

export function ParkActs({ id, record }: { id: string; record?: { seen?: unknown } }) {
  return (
    <div class="attn-acts">
      <button type="button" data-act onClick={(event) => { event.preventDefault(); event.stopPropagation(); parkedAct(id, "requeue", record) }}>Re-queue</button>
      <button type="button" class="is-quiet" data-act onClick={(event) => { event.preventDefault(); event.stopPropagation(); parkedAct(id, "cancel", record) }}>Archive</button>
    </div>
  )
}

export function ParkCallout({ id, parked, role, limit, record }: { id: string; parked: ParkedInfo; role: string; limit?: number; record?: { seen?: unknown } }) {
  const n = parked.attempts ?? parked.sessions?.length ?? 0
  const when = parked.last ? formatReset(parked.last) : ""
  const sessions = parked.sessions?.length ? parked.sessions : []
  const copy = () => {
    void navigator.clipboard?.writeText(parked.error ?? "")
    toast("Error copied.")
  }
  const copyCli = () => { void navigator.clipboard?.writeText(`openboard requeue ${id}`) }
  return (
    <div class="callout callout-warn park" role="note">
      <span class="callout-title"><CirclePause size={16} aria-hidden="true" /><strong>{loopPauseLabel(parked.attempts, n)}</strong></span>
      <p>The runner stopped retrying {id} so other Ready cards can run. Each attempt ended with the same error.</p>
      <div class="park-errhead"><span>Error · same in all {n} attempts</span><button type="button" class="btn btn-ghost" onClick={copy}>Copy</button></div>
      <pre class="park-err">{parked.error}</pre>
      <dl class="park-facts">
        <dt>Role</dt><dd>{role || "builder"}</dd>
        <dt>Attempts</dt><dd>{n}{parked.first && parked.last ? ` · ${formatReset(parked.first)} to ${formatReset(parked.last)}` : ""}</dd>
        <dt>Sessions used</dt><dd>{parked.sessions?.length ?? n}{typeof limit === "number" ? ` of today's ${limit}` : ""}</dd>
      </dl>
      <p class="need-hint">Re-queue after fixing the cause. Archive it if {id} is no longer needed.</p>
      <details class="park-tries">
        <summary>Attempts · {n}</summary>
        <ol>
          {(sessions.length ? sessions : ["session"]).map((session, index) => {
            const stamp = parked.attemptTimes?.[index] ?? parked.last
            const at = stamp ? formatReset(stamp) : ""
            return (
              <li key={session}>{at || "—"} · {session} · {parked.errorCode || "error"} · <a class="btn btn-ghost" href={logHref(session, id)} onClick={(event) => { event.preventDefault(); openLog(session, id, event.currentTarget) }}>View log</a></li>
            )
          })}
        </ol>
      </details>
      {when ? <p class="meta">{role} · parked {when}</p> : null}
      <div class="park-acts">
        <button type="button" class="btn btn-accent" onClick={() => { parkedAct(id, "requeue", record) }}>Re-queue</button>
        <button type="button" class="btn btn-ghost" onClick={() => { parkedAct(id, "cancel", record) }}>Archive</button>
        <button type="button" class="btn btn-ghost" onClick={copyCli}>Copy CLI</button>
      </div>
    </div>
  )
}
