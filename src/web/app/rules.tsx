import { useEffect, useState } from "preact/hooks"
import { getJson, postAction, writeMode } from "./data.ts"
import { Button } from "./ui/button.tsx"
import { Dialog } from "./ui/dialog.tsx"

type Rule = { id: string; text: string; status: string; note?: string }
type Body = { version?: string; rules?: Rule[] }

function mark(rule: Rule): string {
  if (rule.status === "declined") return `Declined · ${rule.note ?? ""}`
  if (rule.status === "changed") return rule.note ? `Changed · ${rule.note}` : "Changed"
  if (rule.status === "added") return "This repo"
  return "Standard"
}

export function RulesSection() {
  const write = writeMode.value
  const [body, setBody] = useState<Body>({})
  const [edit, setEdit] = useState<Rule | "new" | null>(null)
  const [ruleId, setRuleId] = useState("")
  const [text, setText] = useState("")
  const [note, setNote] = useState("")
  const [err, setErr] = useState("")
  useEffect(() => { void getJson("/api/rules").then((next) => setBody(next as Body)).catch(() => setErr("Could not load rules.")) }, [])
  const rules = body.rules ?? []
  const count = (status: string) => rules.filter((rule) => rule.status === status).length
  const current = edit && edit !== "new" ? edit : null
  const save = async (status: string) => {
    const id = current?.id ?? ruleId.trim()
    if (status === "declined" && !note.trim()) { setErr("A declined rule needs a note."); return }
    if (status !== "declined" && !text.trim()) { setErr("Write the statement."); return }
    if (!current && !/^[A-Z][A-Z0-9]{0,15}$/.test(id)) { setErr("Use an id such as L1."); return }
    const result = await postAction({ action: "rule_change", id, status, text: text.trim(), note: note.trim(), version: body.version ?? "0" })
    if (result.status !== 202) { setErr(result.outcome || "Could not save the rule."); return }
    for (let i = 0; i < 20; i++) {
      const next = await getJson("/api/rules").catch(() => null) as Body | null
      const row = next?.rules?.find((rule) => rule.id === id)
      if (row && (status === "declined" ? row.status === "declined" : row.text === text.trim())) { setBody(next!); setEdit(null); setErr(""); return }
      await new Promise((resolve) => setTimeout(resolve, 400))
    }
    setErr("Saved, but the list has not caught up yet.")
  }
  return (
    <section class="card rules" aria-labelledby="rules-title">
      <div class="note-head">
        <h2 id="rules-title">Rules agents follow</h2>
        {write ? <Button label="Add rule" onClick={() => { setEdit("new"); setRuleId(""); setText(""); setNote(""); setErr("") }} /> : null}
      </div>
      <p class="sub">Standard set from OpenBoard, plus this repo's changes. Reviewers cite a rule id when they send work back. Saved in .board/rules.yaml.</p>
      <p class="count">{count("standard")} standard · {count("changed")} changed · {count("declined")} declined · {count("added")} this repo</p>
      {err && !edit ? <p class="hot" role="alert">{err}</p> : null}
      <ul class="rule-list">
        {rules.map((rule) => (
          <li class="rule-row" data-rule={rule.id} key={rule.id}>
            <span class="rule-id">{rule.id}</span>
            <span class="rule-text">{rule.text}</span>
            <span class={`pill pill-${rule.status === "changed" ? "info" : rule.status === "declined" ? "warn" : rule.status === "added" ? "accent" : "neutral"}`}>{mark(rule)}</span>
            {write ? <Button label={`Edit ${rule.id}`} onClick={() => { setEdit(rule); setText(rule.text); setNote(rule.note ?? ""); setErr("") }} /> : null}
          </li>
        ))}
      </ul>
      {edit ? <Dialog title={current ? `Edit ${current.id}` : "Add rule"} bare onClose={() => setEdit(null)}>
        {current ? null : <div class="field"><label for="rule-id">Id</label><input id="rule-id" value={ruleId} onInput={(event) => setRuleId(event.currentTarget.value)} /></div>}
        <div class="field"><label for="rule-text">Statement</label><textarea id="rule-text" rows={3} value={text} onInput={(event) => setText(event.currentTarget.value)} /></div>
        <div class="field"><label for="rule-note">Note</label><input id="rule-note" value={note} onInput={(event) => setNote(event.currentTarget.value)} /></div>
        {err ? <p class="hot" role="alert">{err}</p> : null}
        <div class="dialog-actions">
          <Button label="Cancel" onClick={() => setEdit(null)} />
          {current ? <Button label="Decline rule" variant="danger" onClick={() => { void save("declined") }} /> : null}
          <Button label={current ? "Save change" : "Add rule"} variant="accent" onClick={() => { void save(current ? (current.status === "added" ? "added" : "changed") : "added") }} />
        </div>
      </Dialog> : null}
    </section>
  )
}
