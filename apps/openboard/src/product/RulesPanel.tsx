import { useState } from "react"
import type { RuleItem } from "@openboard/api"
import { waitForAction } from "../board/card-model"
import { Dialog, Icon } from "../components/ui"
import { useInstances } from "../instances/context"
import type { ContextScan } from "./context-model"
import { captureDisplayedRulesRev } from "./model"
import { ScanStatus, useScanRequest } from "./use-scan-request"

const mark = (r: RuleItem) =>
  r.status === "declined" ? `Declined${r.note ? ` · ${r.note}` : ""}`
  : r.status === "changed" ? (r.note ? `Changed · ${r.note}` : "Changed")
  : r.status === "added" ? "This repo" : "Standard"

const tone = (s?: string) => s === "changed" ? "info" : s === "declined" ? "warn" : s === "added" ? "accent" : "neutral"
const STALE = "Rules changed since you opened this. Reload"
const SAVE = "Couldn't save. Try again"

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
  const [live, setLive] = useState("")
  const cur = edit && edit !== "new" ? edit : null
  const close = () => { setEdit(null); setErr("") }
  const open = (rule?: RuleItem) => {
    setEdit(rule ?? "new"); setId(""); setText(rule?.text ?? ""); setNote(rule?.note ?? ""); setErr("")
    setEditRev(captureDisplayedRulesRev(rev))
  }
  const req = useScanRequest({
    target: "rules", scan, otherBusy: otherBusy === true, write, onSaved,
    onFail: (msg) => setLive(msg === SAVE ? SAVE : "Rule scan failed."),
  })
  const startScan = () => { setLive("Generating rule suggestions."); req.start() }
  const save = async (status: string) => {
    const rid = cur?.id ?? id.trim()
    if (status === "declined" && !note.trim()) return setErr("A declined rule needs a note.")
    if (status !== "declined" && !text.trim()) return setErr("Write the statement.")
    if (!cur && !/^[A-Z][A-Z0-9]{0,15}$/.test(rid)) return setErr("Use an id such as L1.")
    setBusy(true); setErr("")
    try {
      const want = text.trim(), wantNote = note.trim()
      const result = await client.postAction({ action: "rule_change", id: rid, status, text: want, note: wantNote, version: editRev })
      if (result.status !== 202 && result.status !== 200) {
        const stale = result.status === 409 || result.code === "stale_rules" || /stale|changed/i.test(result.outcome || "")
        setErr(stale ? STALE : (result.outcome || "Could not save the rule."))
        if (stale) onSaved?.()
        return
      }
      if (result.requestId) {
        const o = await waitForAction(() => client.getInbox(), result.requestId)
        if (!o.ok && o.code !== "pending" && o.code !== "timeout") {
          setErr(o.reason || "Could not save the rule.")
          return
        }
      }
      for (let i = 0; i < 20; i++) {
        const body = await client.getRules().catch(() => null)
        const row = body?.rules?.find((r) => r.id === rid)
        const textOk = status === "declined" ? row?.status === "declined" : row?.text === want
        if (row && textOk && (row.note ?? "") === wantNote) {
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
  return (
    <section className="card rules" aria-labelledby="rules-title">
      <header className="card-head">
        <h2 id="rules-title">Rules agents follow</h2>
        {write ? (
          <div className="card-actions">
            <button type="button" className="btn btn-secondary btn-sm" aria-label={req.label} disabled={busy || req.busy || otherBusy} onClick={startScan}><Icon name={req.icon} />{req.label}</button>
            <button type="button" className="btn btn-accent btn-sm" aria-label="Add rule" onClick={() => open()}><Icon name="plus" />Add rule</button>
          </div>
        ) : null}
        <ScanStatus id="rules-scan-status" text={req.status.text} tone={req.status.tone} onCancel={req.showCancel ? req.cancel : undefined} />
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
