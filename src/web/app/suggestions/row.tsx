import { useState } from "preact/hooks"
import { openId } from "../data.ts"
import { SuggestionDiff } from "./diff-view.tsx"
import { RefuseForm, SuggestForm } from "./forms.tsx"
import { clock, FIELD_LABEL, fieldOf, kindPill, titleOf, type Sug } from "./model.ts"
import { ACCENT, BT, Btn, Div, GHOST, Spn } from "../log/dom.tsx"

function evidenceLink(ref: string) {
  const card = /^[A-Z]+-\d+/.test(ref)
  if (!card) return <Spn>{ref}</Spn>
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
      <Div class="sug-head">
        <Spn class="pill pill-info">{kindPill(row)}</Spn>
        <h4 id={head} tabIndex={-1}>{title}</h4>
        {row.target === "rule" && row.kind === "add" ? <Spn class="sug-ref">id on approve</Spn> : null}
        {row.revises || row.source === "revise" ? <Spn class="pill pill-accent">Revised after your note</Spn> : null}
        {revising ? <Spn class="pill pill-warn">Revising</Spn> : null}
        <Spn class="sug-meta">{row.role ? row.role : ""}{row.task ? <>{row.role ? " · " : ""}<a href="#/board" onClick={(event) => { event.preventDefault(); if (row.task) openId.value = row.task }}>{row.task}</a></> : null}{row.at ? <>{(row.role || row.task) ? " · " : ""}{clock(row.at)}</> : null}</Spn>
      </Div>
      {props.stale && !props.gone ? <p class="sug-flag" role="note"><Spn>{staleCopy(row, tag)} <Btn {...BT} class={GHOST} onClick={() => { setSeed(prefillFor(row)); setForm("suggest") }}>Ask the agent to update it</Btn></Spn></p> : null}
      {props.gone ? <p class="sug-flag" role="note"><Spn>{row.ref} was declined after this was suggested.</Spn></p> : null}
      {row.flags?.includes("sent_back_citing_ref") ? <p class="sug-flag" role="note"><Spn>This agent's card was sent back citing {row.ref}.</Spn></p> : null}
      {failed ? <p class="sug-flag" role="note"><span>Couldn't revise: {failed.text}. Decide on this version or send the note again.</span></p> : null}
      {revising ? <p class="line">{`Revising after your note · ${row.role ?? ""} · ${row.model ?? ""}`}{props.write ? <Btn {...BT} class={GHOST} onClick={props.onCancelRevision}>Cancel revision</Btn> : null}</p> : null}
      <SuggestionDiff row={row} current={props.gone ? "" : current} tag={tag || undefined} />
      <p class="sug-why"><b>Why</b>{row.reason} {row.evidence?.length ? row.evidence.map((ref, i) => <>{i > 0 ? " · " : ""}{evidenceLink(ref)}</>) : null}</p>
      {props.error ? <p class="hot" role="alert">{props.error}</p> : null}
      {props.write ? <Div class="sug-actions">
        <Btn {...BT} class={ACCENT} disabled={revising || props.gone || props.busy === "approve"} onClick={() => props.onApprove()}>{props.busy === "approve" ? "Approving…" : approve}</Btn>
        <Btn {...BT} class={GHOST} aria-expanded={form === "suggest" ? "true" : "false"} aria-controls={`${row.id}-suggest`} disabled={revising} onClick={() => setForm(form === "suggest" ? "" : "suggest")}>{secondary}</Btn>
        <Btn {...BT} class={GHOST} aria-expanded={form === "refuse" ? "true" : "false"} aria-controls={`${row.id}-refuse`} disabled={revising} onClick={() => setForm(form === "refuse" ? "" : "refuse")}>Refuse</Btn>
      </Div> : null}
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
