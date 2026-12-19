import { useState } from "preact/hooks"
import { needs, openId, postAction, writeMode } from "../data.ts"
import { ageLabel, cardTitle, type NeedRow } from "../model.ts"
import { IdChip } from "../ui/id-chip.tsx"
import { Pill } from "../ui/pill.tsx"
import { say } from "../ui/use-action.tsx"
import { toast } from "../ui/toast.tsx"

type Question = { ref?: number; text?: string; askedBy?: string; route?: string; why?: string }

export function QuestionCard({ item }: { item: NeedRow }) {
  const question = item.question as Question
  const id = String(item.id ?? "")
  const asker = question.askedBy || "agent"
  const text = question.text || ""
  const title = (typeof item.summary === "string" && item.summary.trim()) || text.split(/(?<=[.!?])\s/)[0] || cardTitle(item)
  const passed = Boolean(question.why || (typeof question.route === "string" && question.route.includes("passed")))
  const mode = needs.value.settled?.mode
  const [draft, setDraft] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const errId = `q-err-${id}`
  const send = async () => {
    const answer = draft.trim()
    if (!answer) {
      setError("Pick a choice or write an answer.")
      say("Pick a choice or write an answer.", "polite")
      return
    }
    setError("")
    setBusy(true)
    const result = await postAction({ action: "answer", id, ...(typeof question.ref === "number" ? { ref: question.ref } : {}), text: answer })
    setBusy(false)
    if (result.status !== 202) {
      setError(result.sentence || "Couldn't send. Try again.")
      return
    }
    toast(`Answer sent. ${id} can continue.`)
    say(`Answer sent to ${asker}.`, "polite")
  }
  return (
    <article class="need q" data-row data-id={id} aria-labelledby={`qh-${id}`}>
      <header class="need-head">
        <IdChip id={id} />
        <h3 id={`qh-${id}`} tabIndex={-1}>{title}</h3>
        <span class="age">{ageLabel(item.ageSeconds)}</span>
      </header>
      <ol class="route" aria-label="How this reached you">
        <li><b>{asker}</b> asked</li>
        {passed ? <li><b>planner</b> passed it on</li> : null}
        <li class="you">you</li>
      </ol>
      {question.why ? <p class="q-why"><b>Planner:</b> “{question.why}”</p> : mode === "owner" ? <p class="q-why">Sent straight to you · Questions is set to <a href="#/settings">Always ask me</a></p> : null}
      <div class="status-line"><Pill kind="question" /><span>{asker} is waiting on this</span></div>
      <div class="q-ask"><p class="q-label">{asker} asks · written by the agent</p><p class="q-text">{text}</p></div>
      {writeMode.value ? (
        <label class="qf"><span>Your answer <span class="hint-i">· {asker} reads it as written.</span></span>
          <textarea rows={2} placeholder="Write your answer" value={draft} onInput={(event) => setDraft((event.currentTarget as HTMLTextAreaElement).value)} />
        </label>
      ) : <p class="meta">Read-only board</p>}
      <div class="actions q-acts">
        {writeMode.value ? <button type="button" class="btn btn-accent" aria-describedby={error ? errId : undefined} onClick={() => { void send() }}>{busy ? "Sending…" : "Answer"}</button> : null}
        <button type="button" class="btn btn-ghost" onClick={() => { openId.value = id }}>Open {id}</button>
      </div>
      {error ? <p class="q-err" id={errId} role="alert">{error}</p> : null}
    </article>
  )
}
