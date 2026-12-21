import { useEffect, useState } from "react"
import type { RuleItem } from "@openboard/api"
import { waitForAction } from "../board/card-model"
import { Dialog } from "../components/ui"
import { useInstances } from "../instances/context"
import { ruleScanStatus, type ContextScan } from "./context-model"
import { captureDisplayedRulesRev } from "./model"

const mark = (r: RuleItem) =>
  r.status === "declined" ? `Declined${r.note ? ` · ${r.note}` : ""}`
  : r.status === "changed" ? (r.note ? `Changed · ${r.note}` : "Changed")
  : r.status === "added" ? "This repo" : "Standard"

const tone = (s?: string) => s === "changed" ? "info" : s === "declined" ? "warn" : s === "added" ? "accent" : "neutral"
const STALE = "Rules changed since you opened this. Reload"
const SAVE = "Couldn't save. Try again"
const Ico = () => <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" />

export function RulesPanel({ rules, write, rev, scan, otherBusy, onSaved }: {
  rules: RuleItem[]
  write: boolean
  rev: string
  scan?: ContextScan
  otherBusy?: boolean
  onSaved?: () => void
}) {
  const { client } = useInstances()
  const [edit, setEdit] = useState<RuleItem | "new" | null>(null)
  const [id, setId] = useState(""), [text, setText] = useState(""), [note, setNote] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false)
  const [editRev, setEditRev] = useState(captureDisplayedRulesRev(rev))
  const [asked, setAsked] = useState(false)
  const [scanErr, setScanErr] = useState("")
  const [live, setLive] = useState("")
  const cur = edit && edit !== "new" ? edit : null
  const close = () => { setEdit(null); setErr("") }
  const open = (rule?: RuleItem) => {
    setEdit(rule ?? "new"); setId(""); setText(rule?.text ?? ""); setNote(rule?.note ?? ""); setErr("")
    setEditRev(captureDisplayedRulesRev(rev))
  }
  const scanState = scan?.state || "idle"
  useEffect(() => {
    if (scanState === "queued" || scanState === "running" || scanState === "finished" || scanState === "nothing_new" || scanState === "error" || scanState === "cancelled") {
      setAsked(false)
      setScanErr("")
    }
  }, [scanState])
  const effective = asked && (scanState === "idle" || !scan?.state) ? { ...(scan ?? {}), state: "queued" } : (scan ?? { state: "idle" })
  const status = scanErr ? { text: scanErr, tone: "danger" } : ruleScanStatus(effective, otherBusy === true)
  const scanning = effective.state === "queued" || effective.state === "running"
  const failScan = (msg: string) => {
    setAsked(false)
    setScanErr(msg)
    setLive("Rule scan failed.")
  }
  const startScan = () => {
    if (!write || busy || scanning || otherBusy) return
    setScanErr("")
    setAsked(true)
    setLive("Generating rule suggestions.")
    void client.postAction({ action: "scan.start", target: "rules" }).then(async (result) => {
      if (result.status !== 202) return failScan(result.outcome || "Couldn't generate.")
      onSaved?.()
      if (!result.requestId) return
      const outcome = await waitForAction(() => client.getInbox(), result.requestId)
      if (outcome.ok) { onSaved?.(); return }
      failScan(outcome.reason || "Couldn't generate.")
    }).catch(() => {
      setAsked(false)
      setScanErr(SAVE)
      setLive(SAVE)
    })
  }
  const save = async (status: string) => {
    const rid = cur?.id ?? id.trim()
    if (status === "declined" && !note.trim()) return setErr("A declined rule needs a note.")
    if (status !== "declined" && !text.trim()) return setErr("Write the statement.")
    if (!cur && !/^[A-Z][A-Z0-9]{0,15}$/.test(rid)) return setErr("Use an id such as L1.")
    setBusy(true); setErr("")
    try {
      const result = await client.postAction({ action: "rule_change", id: rid, status, text: text.trim(), note: note.trim(), version: editRev })
      if (result.status !== 202 && result.status !== 200) {
        const stale = result.status === 409 || result.code === "stale_rules" || /stale|changed/i.test(result.outcome || "")
        setErr(stale ? STALE : (result.outcome || "Could not save the rule."))
        if (stale) onSaved?.()
        return
      }
      for (let i = 0; i < 20; i++) {
        const body = await client.getRules().catch(() => null)
        const row = body?.rules?.find((r) => r.id === rid)
        if (row && (status === "declined" ? row.status === "declined" : row.text === text.trim())) {
          close()
          onSaved?.()
          return
        }
        await new Promise((r) => setTimeout(r, 400))
      }
      setErr("Saved, but the list has not caught up yet.")
      onSaved?.()
    } catch (e) { setErr(e instanceof Error ? e.message : "Could not save the rule.") }
    finally { setBusy(false) }
  }
  const label = scanning ? (effective.state === "queued" ? "Queued…" : "Generating…") : scanErr ? "Try again" : "Generate more"
  return (
    <section className="card rules" aria-labelledby="rules-title">
      <header className="card-head">
        <h2 id="rules-title">Rules agents follow</h2>
        {write ? (
          <div className="card-actions">
            <button type="button" className="btn btn-secondary btn-sm" aria-label={label} disabled={busy || scanning || otherBusy} onClick={startScan}><Ico />{label}</button>
            <button type="button" className="btn btn-accent btn-sm" aria-label="Add rule" onClick={() => open()}><Ico />Add rule</button>
          </div>
        ) : null}
        {status.text ? <p className="scan-status" id="rules-scan-status" data-tone={status.tone}><span className="scan-dot" aria-hidden="true" /><span className="txt">{status.text}</span></p> : null}
      </header>
      <div className="vh" aria-live="polite" data-live="polite">{live}</div>
      {err && !edit ? <p className="hot" role="alert">{err}</p> : null}
      <ul className="rule-list">
        {rules.map((rule) => (
          <li className="rule-row" data-rule={rule.id} key={rule.id}>
            <span className="rule-id">{rule.id}</span>
            <span className="rule-text">{rule.text}</span>
            <span className={`pill pill-${tone(rule.status)}`}>{mark(rule)}</span>
            {write ? <button type="button" className="btn btn-ghost btn-sm" aria-label={`Edit ${rule.id}`} onClick={() => open(rule)}>Edit</button> : null}
          </li>
        ))}
      </ul>
      {rules.length ? null : <p className="empty">No rules.</p>}
      <Dialog open={Boolean(edit)} onClose={close} title={cur ? `Edit ${cur.id}` : "Add rule"} className="dialog" focusSelector={cur ? "#rule-note" : "#rule-id"}>
        {cur ? null : <div className="field"><label htmlFor="rule-id">Id</label><input id="rule-id" value={id} onChange={(e) => setId(e.currentTarget.value)} /></div>}
        <div className="field"><label htmlFor="rule-text">Statement</label><textarea id="rule-text" rows={3} value={text} onChange={(e) => setText(e.currentTarget.value)} /></div>
        <div className="field"><label htmlFor="rule-note">Note</label><input id="rule-note" value={note} onChange={(e) => setNote(e.currentTarget.value)} /></div>
        {err ? <p className="hot" role="alert">{err}</p> : null}
        <div className="dialog-actions">
          <button type="button" onClick={close} disabled={busy}>Cancel</button>
          {cur ? <button type="button" className="btn btn-danger" aria-label="Decline rule" disabled={busy} onClick={() => { void save("declined") }}>Decline rule</button> : null}
          <button type="button" className="btn btn-accent" disabled={busy} onClick={() => { void save(cur ? (cur.status === "added" ? "added" : "changed") : "added") }}>{cur ? "Save change" : "Add rule"}</button>
        </div>
      </Dialog>
    </section>
  )
}
