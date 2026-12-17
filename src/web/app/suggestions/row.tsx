import { useState } from "preact/hooks"
import { openId } from "../data.ts"
import { SuggestionDiff } from "./diff-view.tsx"
import { RefuseForm, SuggestForm } from "./forms.tsx"
import { clock, FIELD_LABEL, fieldOf, kindPill, titleOf, type Sug } from "./model.ts"

function evidenceLink(ref: string) {
  const card = /^[A-Z]+-\d+/.test(ref)
  if (!card) return <span>{ref}</span>
  return <a href={`#/board`} onClick={(event) => { event.preventDefault(); openId.value = ref }}>{ref}</a>
}

export function SuggestionRow(props: {
  row: Sug
  version: number
  write: boolean
  gone: boolean
  stale: boolean
  changedAt?: string | null
  nextRuleId?: string
  busy: string
  error: string
  prefill: string
  onApprove: (finalText?: string) => void
  onNote: (text: string) => void
  onRefuse: (note: string) => void
  onCancelRevision: () => void
}) {
  const row = props.row
  const [form, setForm] = useState<"suggest" | "refuse" | "">("")
  const [seed, setSeed] = useState(props.prefill)
  const title = titleOf(row, props.nextRuleId)
  const head = `sug-${row.id}`
  const revising = row.status === "revising"
  const current = row.target === "context" || row.target === "note" ? (row.from ?? "") : (row.from ?? "")
  const tag = props.stale ? clock(props.changedAt) : ""
  const failed = (row.thread ?? []).find((entry) => entry.text.startsWith("Couldn't revise"))
  const secondary = row.target === "rule" ? "Suggest change" : "Suggest update"
  const approve = row.target === "rule" && row.kind === "add" ? `Approve as ${props.nextRuleId || title}` : "Approve"
  const steps = history(row)
  return (
    <article class="sug" aria-labelledby={head} data-suggestion={row.id}>
      <div class="sug-head">
        <span class="pill pill-info">{kindPill(row)}</span>
        <h4 id={head} tabIndex={-1}>{title}</h4>
        {row.target === "rule" && row.kind === "add" ? <span class="sug-ref">id on approve</span> : null}
        {row.revises || row.source === "revise" ? <span class="pill pill-accent">Revised after your note</span> : null}
        {revising ? <span class="pill pill-warn">Revising</span> : null}
        <span class="sug-meta">{row.role ? row.role : ""}{row.task ? <>{row.role ? " · " : ""}<a href="#/board" onClick={(event) => { event.preventDefault(); if (row.task) openId.value = row.task }}>{row.task}</a></> : null}{row.at ? <>{(row.role || row.task) ? " · " : ""}{clock(row.at)}</> : null}</span>
      </div>
      {props.stale && !props.gone ? <p class="sug-flag" role="note"><span>{staleCopy(row, tag)} <button type="button" class="btn btn-ghost" onClick={() => { setSeed(prefillFor(row)); setForm("suggest") }}>Ask the agent to update it</button></span></p> : null}
      {props.gone ? <p class="sug-flag" role="note"><span>{row.ref} was declined after this was suggested.</span></p> : null}
      {row.flags?.includes("sent_back_citing_ref") ? <p class="sug-flag" role="note"><span>This agent's card was sent back citing {row.ref}.</span></p> : null}
      {failed ? <p class="sug-flag" role="note"><span>Couldn't revise: {failed.text}. Decide on this version or send the note again.</span></p> : null}
      {revising ? <p class="line">{`Revising after your note · ${row.role ?? ""} · ${row.model ?? ""}`}{props.write ? <button type="button" class="btn btn-ghost" onClick={props.onCancelRevision}>Cancel revision</button> : null}</p> : null}
      <SuggestionDiff row={row} current={props.gone ? "" : current} tag={tag || undefined} />
      <p class="sug-why"><b>Why</b>{row.reason} {row.evidence?.length ? row.evidence.map((ref, i) => <>{i > 0 ? " · " : ""}{evidenceLink(ref)}</>) : null}</p>
      {props.error ? <p class="hot" role="alert">{props.error}</p> : null}
      {props.write ? <div class="sug-actions">
        <button type="button" class="btn btn-accent" disabled={revising || props.gone || props.busy === "approve"} onClick={() => props.onApprove()}>{props.busy === "approve" ? "Approving…" : approve}</button>
        <button type="button" class="btn btn-ghost" aria-expanded={form === "suggest" ? "true" : "false"} aria-controls={`${row.id}-suggest`} disabled={revising} onClick={() => setForm(form === "suggest" ? "" : "suggest")}>{secondary}</button>
        <button type="button" class="btn btn-ghost" aria-expanded={form === "refuse" ? "true" : "false"} aria-controls={`${row.id}-refuse`} disabled={revising} onClick={() => setForm(form === "refuse" ? "" : "refuse")}>Refuse</button>
      </div> : null}
      {form === "suggest" && props.write ? <SuggestForm row={row} prefill={seed} busy={props.busy === "note"} onSend={(text) => props.onNote(text)} onApprove={(text) => props.onApprove(text)} onCancel={() => setForm("")} /> : null}
      {form === "refuse" && props.write ? <RefuseForm row={row} busy={props.busy === "refuse"} onRefuse={(note) => props.onRefuse(note)} onCancel={() => setForm("")} /> : null}
      {steps.length ? <details class="sug-trail"><summary>History · {steps.length} steps</summary><ol>{steps.map((line) => <li>{line}</li>)}</ol></details> : null}
    </article>
  )
}

function prefillFor(row: Sug): string {
  const name = FIELD_LABEL[fieldOf(row)] ?? row.ref ?? "It"
  return `${name} changed since you suggested this. Redo it against the current text.`
}

function staleCopy(row: Sug, tag: string): string {
  const when = tag ? ` at ${tag}` : ""
  if (row.target === "rule") return `${row.ref ?? "This rule"} changed${when}, after this was suggested. The diff is against the current text.`
  const name = FIELD_LABEL[fieldOf(row)] ?? "This field"
  return `You changed ${name}${when}, after this was suggested. The diff is against your current text, so your newer lines show as removed.`
}

function history(row: Sug): string[] {
  const lines: string[] = []
  if (!row.revises && row.source !== "revise") lines.push(`${clock(row.at)} · ${row.role ?? "agent"} suggested “${row.to}”`)
  for (const entry of row.thread ?? []) {
    if (entry.text.startsWith("Couldn't revise")) continue
    lines.push(entry.by === "owner" ? `${clock(entry.at)} · you: “${entry.text}”` : `${clock(entry.at)} · ${row.role ?? "agent"} suggested “${entry.text}”`)
  }
  if (row.revises || row.source === "revise") lines.push(`${clock(row.at)} · ${row.role ?? "agent"} revised it (this version)`)
  return lines.filter((line) => line.trim())
}
