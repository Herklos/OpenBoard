import { useState } from "react"
import type { ContextSuggestion } from "@openboard/api"
import { suggestionSummary } from "./model"

type Act = string
type Props = {
  mode?: "context" | "rules"
  rows: ContextSuggestion[]
  refused?: ContextSuggestion[]
  write: boolean
  busyId?: string | null
  version: number
  errors?: Record<string, string>
  onAct: (id: string, action: Act, body?: Record<string, unknown>) => void | Promise<boolean>
}

const btn = (cls: string, label: string, onClick: () => void, disabled?: boolean, extra?: Record<string, string>) => (
  <button type="button" className={cls} disabled={disabled} onClick={onClick} {...extra}>{label}</button>
)

const kindLabel = (row: ContextSuggestion) =>
  row.target !== "rule" ? "" : row.kind === "add" ? "Add" : row.kind === "change" ? "Change" : row.kind === "decline" ? "Decline" : ""

const approveLabel = (row: ContextSuggestion) =>
  row.target === "rule" && row.kind === "decline" ? "Approve decline"
  : row.target === "rule" && row.kind === "change" ? "Approve change" : "Approve"

export function SuggestionRows({ mode = "context", rows, refused = [], write, busyId, version, errors = {}, onAct }: Props) {
  const [form, setForm] = useState<Record<string, "note" | "refuse" | "">>({})
  const busy = Boolean(busyId)
  const expect = (row: ContextSuggestion, ver = version) => ({ target: row.target || (mode === "rules" ? "rule" : "context"), version: ver })
  const approve = (row: ContextSuggestion, ver = version) => onAct(row.id, "suggestion.approve", { expect: expect(row, ver) })
  const toggle = (id: string, kind: "note" | "refuse", open: string) => setForm((p) => ({ ...p, [id]: open === kind ? "" : kind }))
  const batch = rows[0]?.batch
  const fresh = write && rows.length > 1 && Boolean(batch) && rows.every((row) => row.source === "scan" && row.batch === batch && row.status === "pending" && (typeof row.baseVersion !== "number" || row.baseVersion === version))
  const approveAll = () => {
    void (async () => {
      const batch = rows.slice()
      let ver = version
      for (const row of batch) {
        const ok = await Promise.resolve(approve(row, ver))
        if (ok === false) return
        ver += 1
      }
    })()
  }
  const allBtn = fresh ? btn("btn btn-accent", `Approve all ${rows.length}`, approveAll, busy) : null
  return (
    <>
      {rows.length ? (
        <section className="card" data-suggestions={mode === "context" ? "1" : undefined}>
          {mode === "rules" ? (
            <>
              <p className="sub">Suggested · not sent to agents <span className="count">{rows.length}</span></p>
              {allBtn}
            </>
          ) : (
            <div className="note-head"><h3>Suggestions <span className="count">{rows.length}</span></h3>
              <span className="sub">From agents. Nothing changes until you approve.</span>{allBtn}</div>
          )}
          {rows.map((row) => {
            const revising = row.status === "revising", open = form[row.id] || "", off = busy || revising
            const op = mode === "rules" ? kindLabel(row) : ""
            return (
              <article key={row.id} className="sug" data-suggestion={row.id}>
                <div className="sug-head">
                  {op ? <span className="pill pill-info">{op}</span> : null}
                  <h4>{suggestionSummary(row)}</h4>
                  {mode === "rules" && row.target === "rule" && row.kind === "add" ? <span className="sug-ref">id on approve</span> : null}
                  {mode === "rules" && row.target === "rule" && row.kind !== "add" && row.ref ? <span className="sug-ref">{row.ref}</span> : null}
                  {revising ? <span className="pill pill-warn">Revising</span> : null}
                </div>
                {row.kind === "decline" && row.ref ? <p className="line">Decline {row.ref}</p> : null}
                {row.kind === "change" && row.from ? <p className="line"><del>{row.from}</del> → {row.to}</p> : null}
                {row.reason ? <p className="sug-why"><b>Why</b>{row.reason}</p> : null}
                {errors[row.id] ? <p className="hot" role="alert">{errors[row.id]}</p> : null}
                {revising ? <p className="line">Revising after your note{write ? btn("btn btn-ghost", "Cancel revision", () => { void onAct(row.id, "suggestion.cancel_revision") }, busy) : null}</p> : null}
                {write ? (
                  <div className="sug-actions">
                    {btn("btn btn-accent", approveLabel(row), () => { void approve(row) }, off)}
                    {btn("btn btn-ghost", "Suggest update", () => toggle(row.id, "note", open), off, { "aria-expanded": open === "note" ? "true" : "false" })}
                    {btn("btn btn-ghost", "Refuse", () => toggle(row.id, "refuse", open), off, { "aria-expanded": open === "refuse" ? "true" : "false" })}
                  </div>
                ) : null}
                {open === "note" && write ? (
                  <form className="sug-form" id={`${row.id}-suggest`} onSubmit={(e) => e.preventDefault()}>
                    <label htmlFor={`${row.id}-note`}>Note for the agent</label>
                    <textarea id={`${row.id}-note`} rows={2} defaultValue="" />
                    <div className="row">{btn("btn btn-ghost", "Send note", () => {
                      const text = (document.getElementById(`${row.id}-note`) as HTMLTextAreaElement | null)?.value.trim() || ""
                      if (text) { onAct(row.id, "suggestion.note", { text }); setForm((p) => ({ ...p, [row.id]: "" })) }
                    }, busy)}</div>
                  </form>
                ) : null}
                {open === "refuse" && write ? (
                  <form className="sug-form" id={`${row.id}-refuse`} onSubmit={(e) => {
                    e.preventDefault()
                    const note = (document.getElementById(`${row.id}-why`) as HTMLInputElement | null)?.value.trim()
                    onAct(row.id, "suggestion.refuse", { ...(note ? { note } : {}) })
                    setForm((p) => ({ ...p, [row.id]: "" }))
                  }}>
                    <label htmlFor={`${row.id}-why`}>Why refuse?</label>
                    <input id={`${row.id}-why`} defaultValue="" />
                    <div className="row"><button type="submit" className="btn btn-danger" disabled={busy}>Refuse</button></div>
                  </form>
                ) : null}
              </article>
            )
          })}
        </section>
      ) : null}
      {refused.length ? (
        <details className="refused">
          <summary>{refused.length} refused</summary>
          <ul>
            {refused.map((row) => (
              <li key={row.id}>
                <span>“{row.to || row.from || suggestionSummary(row)}”</span>
                {write ? btn("btn btn-ghost", "Restore", () => onAct(row.id, "suggestion.restore"), busy) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  )
}
