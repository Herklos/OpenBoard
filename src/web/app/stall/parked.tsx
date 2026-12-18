import { CirclePause } from "lucide-preact"
import { go, postAction } from "../data.ts"
import { toast } from "../ui/toast.tsx"
import { say } from "../ui/use-action.tsx"
import { formatReset } from "./time.ts"

export type ParkedInfo = {
  reason?: string
  attempts?: number
  first?: string
  last?: string
  error?: string
  errorCode?: string
  sessions?: string[]
}

async function parkedAct(id: string, action: "requeue" | "cancel") {
  try {
    const result = await postAction({ action, id })
    if (result.status !== 202) { toast(result.outcome || "Couldn't update the card."); return }
    const line = action === "requeue" ? `${id} re-queued.` : `${id} archived.`
    toast(line)
    say(line, "polite")
  } catch {
    toast("Couldn't update the card.")
  }
}

export function ParkActs({ id }: { id: string }) {
  return (
    <div class="attn-acts">
      <button type="button" data-act onClick={(event) => { event.preventDefault(); event.stopPropagation(); void parkedAct(id, "requeue") }}>Re-queue</button>
      <button type="button" class="is-quiet" data-act onClick={(event) => { event.preventDefault(); event.stopPropagation(); void parkedAct(id, "cancel") }}>Archive</button>
    </div>
  )
}

export function ParkCallout({ id, parked, role, limit }: { id: string; parked: ParkedInfo; role: string; limit?: number }) {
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
      <span class="callout-title"><CirclePause size={16} aria-hidden="true" /><strong>Paused after {n} identical failures</strong></span>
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
          {(sessions.length ? sessions : ["session"]).map((session) => (
            <li key={session}>{when || "—"} · {session} · {parked.errorCode || "error"} · <button type="button" class="btn btn-ghost" onClick={() => go("#/activity")}>View log</button></li>
          ))}
        </ol>
      </details>
      {when ? <p class="meta">{role} · parked {when}</p> : null}
      <div class="park-acts">
        <button type="button" class="btn btn-accent" onClick={() => { void parkedAct(id, "requeue") }}>Re-queue</button>
        <button type="button" class="btn btn-ghost" onClick={() => { void parkedAct(id, "cancel") }}>Archive</button>
        <button type="button" class="btn btn-ghost" onClick={copyCli}>Copy CLI</button>
      </div>
    </div>
  )
}
