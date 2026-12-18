import { CirclePause } from "lucide-preact"
import { postAction } from "../data.ts"
import { toast } from "../ui/toast.tsx"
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

export function ParkCallout({ id, parked, role, limit }: { id: string; parked: ParkedInfo; role: string; limit?: number }) {
  const n = parked.attempts ?? parked.sessions?.length ?? 0
  const when = parked.last ? formatReset(parked.last) : ""
  const copy = () => {
    void navigator.clipboard?.writeText(parked.error ?? "")
    toast("Error copied.")
  }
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
      {when ? <p class="meta">{role} · parked {when}</p> : null}
      <div class="park-acts">
        <button type="button" class="btn btn-accent" onClick={() => { void postAction({ action: "requeue", id }) }}>Re-queue</button>
        <button type="button" class="btn btn-ghost" onClick={() => { void postAction({ action: "cancel", id }) }}>Archive</button>
      </div>
    </div>
  )
}
