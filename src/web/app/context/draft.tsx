import { useState } from "preact/hooks"
import { TriangleAlert } from "lucide-preact"
import { postAction } from "../data.ts"
import { DRAFT_FIELDS, DRAFT_LABELS, contextSaveFromDraft, saveFieldsLabel } from "../context-model.ts"
import { Button } from "../ui/button.tsx"
import { AH, Div, Spn } from "../log/dom.tsx"

export type DraftField = { value: string; current: string; evidence: { label: string; ref: string }[] }
export type ContextDraft = {
  id: string
  status: "generating" | "ready"
  baseVersion: number
  stale: boolean
  run: { agent: string | null; model: string | null; startedAt: string | null; costUsd: number | null; sources: string[] }
  fields: Partial<Record<(typeof DRAFT_FIELDS)[number], DraftField>>
}
export type ContextStale = null | { reason: string }

const STALE_REVIEW = "The context changed after this draft started. Discard it and draft again."
const STALE_SAVE = "The context changed while you reviewed. Reload to see both."

function rowsOf(draft: ContextDraft) {
  return DRAFT_FIELDS.flatMap((field) => {
    const row = draft.fields[field]
    return row ? [{ field, label: DRAFT_LABELS[field], ...row }] : []
  })
}

export function ContextDraftPanels(props: {
  write: boolean
  empty: boolean
  loaded: boolean
  stale: ContextStale
  draft: ContextDraft | null
  pending: boolean
  onError: (message: string, next?: string) => void
  onGenerate: (mode: "fill" | "update") => void
  onSettled: () => void
}) {
  const draft = props.draft
  const rows = draft?.status === "ready" ? rowsOf(draft) : []
  const [off, setOff] = useState<{ id: string; fields: string[] }>({ id: "", fields: [] })
  const [busy, setBusy] = useState(false)
  const skipped = off.id === draft?.id ? off.fields : []
  const checked = rows.map((row) => row.field).filter((field) => !skipped.includes(field))
  const toggle = (field: string) => {
    const id = draft?.id ?? ""
    const fields = skipped.includes(field) ? skipped.filter((item) => item !== field) : [...skipped, field]
    setOff({ id, fields })
  }
  const save = () => {
    if (!props.write || !draft || draft.status !== "ready" || busy || draft.stale || checked.length === 0) return
    setBusy(true)
    const payload = contextSaveFromDraft(draft.id, draft.baseVersion, rows.map((row) => row.field), new Set(checked))
    void postAction(payload).then((result) => {
      setBusy(false)
      if (result.status === 202) { props.onSettled(); return }
      props.onError(result.status === 409 ? STALE_SAVE : result.outcome, result.code === "no_workflow" ? result.next : undefined)
    })
  }
  const discard = () => {
    if (!props.write || !draft || busy) return
    setBusy(true)
    void postAction({ action: "context_draft_discard", id: draft.id }).then((result) => {
      setBusy(false)
      if (result.status !== 202) { props.onError(result.outcome, result.code === "no_workflow" ? result.next : undefined); return }
      props.onSettled()
    })
  }
  const generating = draft?.status === "generating" || props.pending
  const open = !draft && !props.pending
  const run = [draft?.run.agent, draft?.run.model].filter(Boolean).join(" · ")
  return (
    <>
      {props.write && props.loaded && props.empty && open ? <Div class="callout callout-accent context-banner"><Spn class="callout-title"><TriangleAlert size={16} {...AH} /><strong>No context yet</strong></Spn><Spn>Write a pitch, a stage and a focus so every agent starts from the same picture. Nothing is saved until you press Save.</Spn><Button label="Generate from the repo" variant="accent" onClick={() => props.onGenerate("fill")} /></Div> : null}
      {props.write && props.loaded && !props.empty && open && props.stale ? <Div class="callout context-banner" role="status"><Spn class="callout-title"><strong>Context may be out of date</strong></Spn><Spn>{props.stale.reason}</Spn><Button label="Update from the repo" onClick={() => props.onGenerate("update")} /></Div> : null}
      {generating ? <Div class="callout context-banner" role="status"><Spn class="callout-title"><strong>Drafting from the repo</strong></Spn>{run ? <Spn>{run}</Spn> : null}</Div> : null}
      {draft?.status === "ready" ? <section class="card context-draft" aria-label="Review the draft">
        <h2>Review the draft</h2>
        {draft.stale ? <p class="callout" role="alert">{STALE_REVIEW}</p> : null}
        {rows.length === 0 ? <p>Nothing to change.</p> : <ul class="note-list">
          {rows.map((row) => (
            <li class="note-row" key={row.field}>
              <Spn />
              <Div>
                <strong>{row.label}</strong>
                <Div class="meta">Now {row.current || "Not set"}</Div>
                <p class={row.field === "guidance" ? "clamp lines-4" : undefined} title={row.value}>New {row.value}</p>
                {row.evidence.length ? <Div class="meta">From {row.evidence.map((item) => item.label).join(", ")}</Div> : null}
                {props.write ? <label class="draft-use"><input type="checkbox" aria-label={`Use ${row.label}`} checked={checked.includes(row.field)} onChange={() => toggle(row.field)} /> Use</label> : null}
              </Div>
            </li>
          ))}
        </ul>}
        {props.write ? <Div class="dialog-actions">
          {rows.length > 0 ? <Button label={saveFieldsLabel(checked.length)} variant={checked.length && !draft.stale && !busy ? "accent" : "ghost"} disabled={busy || draft.stale || checked.length === 0} onClick={save} /> : null}
          <Button label="Discard" disabled={busy} onClick={discard} />
        </Div> : null}
      </section> : null}
    </>
  )
}
