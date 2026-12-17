import { useEffect, useState } from "preact/hooks"
import { offline, postAction } from "../data.ts"
import { say } from "../ui/use-action.tsx"
import { elapsed, type ScanView } from "./model.ts"

export function ScanBar(props: {
  target: "rules" | "context"
  empty?: boolean
  write: boolean
  scan: ScanView
  otherBusy: boolean
  onReload: () => Promise<unknown>
}) {
  const [asked, setAsked] = useState<"start" | "cancel" | "">("")
  const [now, setNow] = useState(Date.now())
  const [error, setError] = useState("")
  const scan = props.scan ?? { state: "idle" as const }
  const state = asked === "cancel" && (scan.state === "queued" || scan.state === "running") ? "cancelling" : asked === "start" && (scan.state === "idle" || !scan.state) ? "queued" : (scan.state || "idle")
  useEffect(() => {
    if (scan.state === "queued" || scan.state === "running" || scan.state === "finished" || scan.state === "nothing_new" || scan.state === "error" || scan.state === "cancelled") setAsked("")
  }, [scan.state])
  useEffect(() => {
    if (state !== "running" && state !== "queued" && state !== "cancelling") return
    const timer = window.setInterval(() => { setNow(Date.now()); void props.onReload() }, 1000)
    return () => window.clearInterval(timer)
  }, [state, props.onReload])
  if (!props.write) return <p class="sub">Read-only board. Suggestions can be read, not decided.</p>
  const idle = props.target === "rules" ? "Generate more" : props.empty ? "Generate from the repo" : "Update from the repo"
  const button = state === "queued" ? "Queued…" : state === "running" ? "Generating…" : state === "cancelling" ? "Cancelling…" : state === "error" ? "Try again" : idle
  const disabled = offline.value || props.otherBusy || state === "queued" || state === "running" || state === "cancelling"
  const status = statusLine(props.target, state, scan, now, props.otherBusy, offline.value)
  const described = disabled ? `${props.target}-scan-status` : undefined
  const start = () => {
    if (disabled) return
    setError("")
    setAsked("start")
    say(props.target === "rules" ? "Generating rule suggestions." : "Generating context suggestions.", "polite")
    void postAction({ action: "scan.start", target: props.target }).then((result) => {
      if (result.status !== 202) { setAsked(""); setError(result.outcome || "Couldn't generate."); say(props.target === "rules" ? "Rule scan failed." : "Context scan failed.", "polite"); return }
      void props.onReload()
    }).catch(() => { setAsked(""); setError("Couldn't save. Try again") })
  }
  const cancel = () => {
    setAsked("cancel")
    void postAction({ action: "scan.cancel", target: props.target, ...(scan.taskId ? { id: scan.taskId } : {}) }).then(() => props.onReload())
  }
  return (
    <div class="scan-bar">
      <button type="button" class="btn btn-ghost" aria-label={button} disabled={disabled} aria-describedby={described} onClick={start}>{button}</button>
      {status ? <p class="sub" id={`${props.target}-scan-status`}>{status}{(state === "queued" || state === "running") ? <button type="button" class="btn btn-ghost" onClick={cancel}>Cancel</button> : null}{state === "error" ? <a href="#/activity">View log</a> : null}</p> : null}
      {error ? <p class="hot" role="alert">{error}</p> : null}
    </div>
  )
}

function statusLine(target: "rules" | "context", state: string, scan: ScanView, now: number, other: boolean, off: boolean): string {
  if (off) return "Offline. Generating needs the board server."
  if (other && (state === "idle" || !state)) return target === "rules" ? "Waiting for the context scan to finish" : "Waiting for the rules scan to finish"
  if (state === "queued") return "Waiting for a free agent"
  if (state === "running") {
    const run = [scan.role, scan.model, elapsed(scan.startedAt, now)].filter(Boolean).join(" · ")
    const line = target === "rules" ? "Reading the repo and recent send-backs" : "Reading the repo"
    return run ? `${line} · ${run}` : line
  }
  const when = clockish(scan.finishedAt || scan.startedAt)
  if (state === "finished") {
    const n = scan.count ?? 0
    return n === 1 ? `1 new suggestion above · ${when}` : `${n} new suggestions above · ${when}`
  }
  if (state === "nothing_new") return target === "rules" ? `No new rules to suggest · ${when}` : `Context matches the repo · ${when}`
  if (state === "error") return `Couldn't generate: ${scan.reason || "the agent stopped before finishing"}.`
  if (state === "cancelled") return `Cancelled · ${when}`
  return ""
}

function clockish(iso: string | null | undefined): string {
  if (!iso) return ""
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`
}
