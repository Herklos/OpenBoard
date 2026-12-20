import { useEffect, useState } from "react"
import { Platform } from "react-native"
import { useInstances } from "../instances/context"
import { actionErrorMessage } from "../board/card-model"
import {
  DRAFT_FIELDS, DRAFT_LABELS, contextSaveFromDraft, saveFieldsLabel, scanStatusLine,
  type ContextDraft, type ContextScan, type ContextStale,
} from "./context-model"

const STALE_REVIEW = "The context changed after this draft started. Discard it and draft again."
const STALE_SAVE = "The context changed while you reviewed. Reload to see both."

export function ContextDraftPanels(props: {
  write: boolean
  empty: boolean
  loaded: boolean
  stale: ContextStale
  draft: ContextDraft | null
  scan: ContextScan
  pending: boolean
  onError: (message: string) => void
  onSettled: () => void
}) {
  const { client } = useInstances()
  const draft = props.draft
  const rows = draft?.status === "ready"
    ? DRAFT_FIELDS.flatMap((field) => {
      const row = draft.fields[field]
      return row ? [{ field, label: DRAFT_LABELS[field], ...row }] : []
    })
    : []
  const [off, setOff] = useState<{ id: string; fields: string[] }>({ id: "", fields: [] })
  const [busy, setBusy] = useState(false)
  // Optimistic queued state until /api/context reports scan.queued|running (Preact useScan parity).
  const [asked, setAsked] = useState(false)
  const skipped = off.id === draft?.id ? off.fields : []
  const checked = rows.map((row) => row.field).filter((field) => !skipped.includes(field))
  const scanState = props.scan.state || "idle"
  useEffect(() => {
    if (scanState === "queued" || scanState === "running" || scanState === "finished" || scanState === "nothing_new" || scanState === "error" || scanState === "cancelled") setAsked(false)
  }, [scanState])
  if (Platform.OS !== "web") return null

  const toggle = (field: string) => {
    const id = draft?.id ?? ""
    const fields = skipped.includes(field) ? skipped.filter((item) => item !== field) : [...skipped, field]
    setOff({ id, fields })
  }

  const generate = (mode: "fill" | "update") => {
    if (!props.write || busy) return
    setBusy(true)
    setAsked(true)
    void client.postAction({ action: "scan.start", target: "context" }).then((result) => {
      setBusy(false)
      const failed = actionErrorMessage(result)
      if (failed) { setAsked(false); props.onError(failed); return }
      props.onSettled()
    }).catch((reason) => {
      setBusy(false)
      setAsked(false)
      props.onError(reason instanceof Error ? reason.message : "Could not generate")
    })
  }

  const save = () => {
    if (!props.write || !draft || draft.status !== "ready" || busy || draft.stale || checked.length === 0) return
    setBusy(true)
    const payload = contextSaveFromDraft(draft.id, draft.baseVersion, rows.map((row) => row.field), new Set(checked))
    void client.postAction(payload).then((result) => {
      setBusy(false)
      if (result.status === 202) { props.onSettled(); return }
      props.onError(result.status === 409 ? STALE_SAVE : (result.sentence || result.outcome || "Could not save"))
    }).catch((reason) => {
      setBusy(false)
      props.onError(reason instanceof Error ? reason.message : "Could not save")
    })
  }

  const discard = () => {
    if (!props.write || !draft || busy) return
    setBusy(true)
    void client.postAction({ action: "context_draft_discard", id: draft.id }).then((result) => {
      setBusy(false)
      const failed = actionErrorMessage(result)
      if (failed) { props.onError(failed); return }
      props.onSettled()
    }).catch((reason) => {
      setBusy(false)
      props.onError(reason instanceof Error ? reason.message : "Could not discard")
    })
  }

  const effectiveScan = asked && (scanState === "idle" || !props.scan.state) ? { ...props.scan, state: "queued" as const } : props.scan
  const pending = props.pending || asked || effectiveScan.state === "queued" || effectiveScan.state === "running"
  const generating = draft?.status === "generating" || pending
  const open = !draft && !pending
  const run = [draft?.run.agent, draft?.run.model].filter(Boolean).join(" · ")
  const scanLine = scanStatusLine(effectiveScan, Date.now())
  const scanBusy = effectiveScan.state === "queued" || effectiveScan.state === "running"

  return (
    <>
      {props.write && props.loaded && props.empty && open ? (
        <div className="callout callout-accent context-banner">
          <span className="callout-title"><strong>No context yet</strong></span>
          <span>Write a pitch, a stage and a focus so every agent starts from the same picture. Nothing is saved until you press Save.</span>
          <button type="button" aria-label="Generate from the repo" onClick={() => generate("fill")}>Generate from the repo</button>
        </div>
      ) : null}
      {props.write && props.loaded && !props.empty && open && props.stale ? (
        <div className="callout context-banner" role="status">
          <span className="callout-title"><strong>Context may be out of date</strong></span>
          <span>{props.stale.reason}</span>
          <button type="button" aria-label="Update from the repo" onClick={() => generate("update")}>Update from the repo</button>
        </div>
      ) : null}
      {generating ? (
        <div className="callout context-banner" role="status">
          <span className="callout-title"><strong>Drafting from the repo</strong></span>
          {run ? <span>{run}</span> : null}
          {scanBusy && scanLine ? <span>{scanLine}</span> : null}
          {scanBusy && !scanLine ? <span>Generating…</span> : null}
        </div>
      ) : null}
      {scanBusy && !generating ? (
        <div className="callout context-banner" role="status"><span>{scanLine || "Generating…"}</span></div>
      ) : null}
      {draft?.status === "ready" ? (
        <section className="card context-draft" aria-label="Review the draft">
          <h2>Review the draft</h2>
          {draft.stale ? <p className="callout" role="alert">{STALE_REVIEW}</p> : null}
          {rows.length === 0 ? <p>Nothing to change.</p> : (
            <ul className="note-list">
              {rows.map((row) => (
                <li className="note-row" key={row.field}>
                  <div>
                    <strong>{row.label}</strong>
                    <div className="meta">Now {row.current || "Not set"}</div>
                    <p title={row.value}>New {row.value}</p>
                    {row.evidence.length ? <div className="meta">From {row.evidence.map((item) => item.label).join(", ")}</div> : null}
                    {props.write ? (
                      <label className="draft-use">
                        <input type="checkbox" aria-label={`Use ${row.label}`} checked={checked.includes(row.field)} onChange={() => toggle(row.field)} /> Use
                      </label>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {props.write ? (
            <div className="dialog-actions">
              {rows.length > 0 ? (
                <button type="button" aria-label={saveFieldsLabel(checked.length)} disabled={busy || draft.stale || checked.length === 0} onClick={save}>
                  {saveFieldsLabel(checked.length)}
                </button>
              ) : null}
              <button type="button" aria-label="Discard" disabled={busy} onClick={discard}>Discard</button>
            </div>
          ) : null}
        </section>
      ) : null}
    </>
  )
}
