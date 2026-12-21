import { useEffect, useRef, useState } from "react"
import { waitForAction } from "../board/card-model"
import { useInstances } from "../instances/context"
import { subscribeBoardLive } from "../instances/recovery"
import { contextScanStatus, effectiveScanOf, ruleScanStatus, type ContextScan } from "./context-model"

const SAVE = "Couldn't save. Try again"
const LIVE = new Set(["queued", "running", "finished", "nothing_new", "error", "cancelled"])

export function ScanStatus({ id, text, tone, onCancel }: { id: string; text?: string; tone?: string; onCancel?: () => void }) {
  if (!text) return null
  return (
    <p className="scan-status" id={id} data-tone={tone}>
      <span className="scan-dot" aria-hidden="true" /><span className="txt">{text}</span>
      {onCancel ? <button type="button" className="link-btn" onClick={onCancel}>Cancel</button> : null}
    </p>
  )
}

export function useScanRequest(opts: {
  target: "rules" | "context"
  scan?: ContextScan
  otherBusy?: boolean
  write: boolean
  empty?: boolean
  onSaved?: () => void
  onFail?: (msg: string) => void
}) {
  const { client } = useInstances()
  const [asked, setAsked] = useState<"" | "start" | "cancel">("")
  const [err, setErr] = useState("")
  const watch = useRef<string | null>(null)
  const op = useRef(0)
  const saved = useRef(opts.onSaved)
  const failCb = useRef(opts.onFail)
  saved.current = opts.onSaved
  failCb.current = opts.onFail
  const state = opts.scan?.state || "idle"
  const other = opts.otherBusy === true
  const askedRef = useRef(asked)
  askedRef.current = asked

  useEffect(() => {
    if (!LIVE.has(state)) return
    if ((state === "queued" || state === "running") && askedRef.current === "cancel") return
    setAsked("")
    if (state === "queued" || state === "running") {
      watch.current = null
      return
    }
    setErr("")
  }, [state])
  useEffect(() => () => { op.current++; watch.current = null }, [])

  const active = state === "queued" || state === "running"
  const cancelling = asked === "cancel" && active
  const view = cancelling ? { ...effectiveScanOf(opts.scan, false), state: "cancelling" } : effectiveScanOf(opts.scan, asked === "start")
  const busy = view.state === "queued" || view.state === "running" || view.state === "cancelling"

  const fail = (msg: string) => { setAsked(""); watch.current = null; setErr(msg); failCb.current?.(msg) }
  const settle = (id: string, o: { ok: boolean; reason: string; code?: string }) => {
    if (watch.current !== id) return
    if (o.ok) { setAsked(""); watch.current = null; saved.current?.(); return }
    if (o.code === "pending" || o.code === "timeout") return
    fail(o.reason || "Couldn't generate.")
  }

  useEffect(() => subscribeBoardLive((ev) => {
    const id = watch.current
    if (!id || (ev.type !== "poll" && ev.type !== "inbox" && ev.type !== "changed")) return
    void waitForAction(() => client.getInbox(), id, { attempts: 2, delayMs: 0 }).then((o) => settle(id, o))
  }), [client])

  const start = () => {
    if (!opts.write || busy || other) return
    const n = (watch.current = null, ++op.current)
    setErr(""); setAsked("start")
    void client.postAction({ action: "scan.start", target: opts.target }).then(async (r) => {
      if (n !== op.current) return
      if (r.status !== 202) return fail(r.outcome || "Couldn't generate.")
      saved.current?.()
      if (!r.requestId) { setAsked(""); return }
      watch.current = r.requestId
      settle(r.requestId, await waitForAction(() => client.getInbox(), r.requestId))
    }).catch(() => { if (n === op.current) fail(SAVE) })
  }

  const cancel = () => {
    if (!opts.write || !active || cancelling) return
    const n = (watch.current = null, ++op.current)
    setErr(""); setAsked("cancel")
    void client.postAction({ action: "scan.cancel", target: opts.target, ...(opts.scan?.taskId ? { id: opts.scan.taskId } : {}) }).then(async (r) => {
      if (n !== op.current) return
      if (r.status !== 202 && r.status !== 200) return fail(r.outcome || "Couldn't cancel.")
      saved.current?.()
      if (!r.requestId) { setAsked(""); return }
      watch.current = r.requestId
      settle(r.requestId, await waitForAction(() => client.getInbox(), r.requestId))
    }).catch(() => { if (n === op.current) fail(SAVE) })
  }

  const status = err ? { text: err, tone: "danger" as const } : (opts.target === "rules" ? ruleScanStatus : contextScanStatus)(view, other)
  const label = busy ? (view.state === "queued" ? "Queued…" : view.state === "cancelling" ? "Cancelling…" : "Generating…") : err ? "Try again" : opts.target === "rules" ? "Generate more" : opts.empty ? "Generate from the repo" : "Update from the repo"
  const icon = (busy ? "loader" : err ? "rotate" : opts.target === "context" && !opts.empty ? "refresh" : "sparkles") as "loader" | "rotate" | "refresh" | "sparkles"

  return {
    err, effective: view, busy, start, cancel, label, icon, status,
    showCancel: opts.write && active && !cancelling,
  }
}
