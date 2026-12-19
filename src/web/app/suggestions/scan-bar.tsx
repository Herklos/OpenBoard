import type { VNode } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { LoaderCircle, RefreshCw, RotateCcw, Sparkles } from "lucide-preact"
import { offline, postAction } from "../data.ts"
import { Button } from "../ui/button.tsx"
import { say } from "../ui/use-action.tsx"
import { elapsed, type ScanView } from "./model.ts"
import { AH, BT, Btn, Spn } from "../log/dom.tsx"

export type ScanProps = {
  target: "rules" | "context"
  empty?: boolean
  write: boolean
  scan: ScanView
  otherBusy: boolean
  onReload: () => Promise<unknown>
}

const READ_ONLY = "Read-only board. Suggestions can be read, not decided."

export function useScan(props: ScanProps): { action: VNode | null; status: VNode | null } {
  const [asked, setAsked] = useState<"start" | "cancel" | "">("")
  const [now, setNow] = useState(Date.now())
  const [error, setError] = useState("")
  const seen = useRef("")
  const scan = props.scan ?? { state: "idle" as const }
  const state = asked === "cancel" && (scan.state === "queued" || scan.state === "running") ? "cancelling" : asked === "start" && (scan.state === "idle" || !scan.state) ? "queued" : (scan.state || "idle")
  useEffect(() => {
    if (scan.state === "queued" || scan.state === "running" || scan.state === "finished" || scan.state === "nothing_new" || scan.state === "error" || scan.state === "cancelled") { setAsked(""); setError("") }
  }, [scan.state])
  useEffect(() => {
    if (state !== "running" && state !== "queued" && state !== "cancelling") return
    const timer = window.setInterval(() => { setNow(Date.now()); void props.onReload() }, 1000)
    return () => window.clearInterval(timer)
  }, [state, props.onReload])
  useEffect(() => {
    const prev = seen.current
    seen.current = state
    if (!prev || prev === state) return
    if (state !== "finished" && state !== "nothing_new" && state !== "error") return
    const line = statusLine(props.target, state, scan, Date.now(), props.otherBusy, offline.value)
    if (line) say(line, "polite")
  }, [state, props.target, props.otherBusy, scan])
  const idle = props.target === "rules" ? "Generate more" : props.empty ? "Generate from the repo" : "Update from the repo"
  const button = state === "queued" ? "Queued…" : state === "running" ? "Generating…" : state === "cancelling" ? "Cancelling…" : state === "error" ? "Try again" : idle
  const disabled = offline.value || props.otherBusy || state === "queued" || state === "running" || state === "cancelling"
  const base = statusLine(props.target, state, scan, now, props.otherBusy, offline.value)
  const line = !props.write ? READ_ONLY : error || base
  const tone = !props.write ? undefined : error ? "danger" : base ? toneOf(state, offline.value) : undefined
  const busy = state === "queued" || state === "running" || state === "cancelling"
  const icon = busy ? LoaderCircle : state === "error" ? RotateCcw : props.target === "context" && !props.empty ? RefreshCw : Sparkles
  const start = () => {
    if (disabled) return
    setError("")
    setAsked("start")
    say(props.target === "rules" ? "Generating rule suggestions." : "Generating context suggestions.", "polite")
    void postAction({ action: "scan.start", target: props.target }).then((result) => {
      if (result.status !== 202) { setAsked(""); setError(result.outcome || "Couldn't generate."); say(props.target === "rules" ? "Rule scan failed." : "Context scan failed.", "polite"); return }
      void props.onReload()
    }).catch(() => { setAsked(""); setError("Couldn't save. Try again"); say("Couldn't save. Try again", "polite") })
  }
  const cancel = () => {
    setAsked("cancel")
    void postAction({ action: "scan.cancel", target: props.target, ...(scan.taskId ? { id: scan.taskId } : {}) }).then(() => props.onReload())
  }
  const action = props.write ? <Button variant="secondary" size="sm" icon={icon} iconClass={busy ? "act-spin" : undefined} label={button} disabled={disabled} describedBy={disabled ? `${props.target}-scan-status` : undefined} onClick={start} /> : null
  const status = line ? <p class="scan-status" id={`${props.target}-scan-status`} data-tone={tone}><Spn class="scan-dot" {...AH} /><Spn class="txt">{line}</Spn>{props.write && (state === "queued" || state === "running") ? <Btn {...BT} class="link-btn" onClick={cancel}>Cancel</Btn> : null}{props.write && state === "error" ? <a class="link-btn" href="#/activity">View log</a> : null}</p> : null
  return { action, status }
}

function toneOf(state: string, off: boolean): string | undefined {
  if (off) return "warn"
  if (state === "running") return "live"
  if (state === "finished") return "accent"
  if (state === "nothing_new") return "ok"
  if (state === "error") return "danger"
  return undefined
}

function statusLine(target: "rules" | "context", state: string, scan: ScanView, now: number, other: boolean, off: boolean): string {
  if (off) return "Offline. Generating needs the board server."
  if (other && (state === "idle" || !state)) return target === "rules" ? "Waiting for the context scan to finish" : "Waiting for the rules scan to finish"
  if (state === "queued") return "Waiting for a free agent"
  if (state === "cancelling") return "Cancelling the scan"
  if (state === "running") {
    const run = [scan.role, scan.model, elapsed(scan.startedAt, now)].filter(Boolean).join(" · ")
    const line = target === "rules" ? "Reading the repo and recent send-backs" : "Reading the repo"
    return run ? `${line} · ${run}` : line
  }
  const when = clockish(scan.finishedAt || scan.startedAt)
  if (state === "finished") {
    const n = scan.count ?? 0
    const place = target === "rules" ? "below" : "above"
    return n === 1 ? `1 new suggestion ${place} · ${when}` : `${n} new suggestions ${place} · ${when}`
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
