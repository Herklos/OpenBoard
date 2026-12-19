import { useState } from "preact/hooks"
import { go, needs, openId, postAction, writeMode } from "../data.ts"
import { IdChip } from "../ui/id-chip.tsx"
import { say } from "../ui/use-action.tsx"
import { toast } from "../ui/toast.tsx"

type Row = NonNullable<NonNullable<typeof needs.value.settled>["rows"]>[number]

function clock(iso?: string): string {
  if (!iso) return ""
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  return date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false })
}

export function SettledSection() {
  const view = needs.value.settled
  const rows = view?.rows ?? []
  const [open, setOpen] = useState<number | null>(null)
  const [form, setForm] = useState<number | null>(null)
  const [drafts, setDrafts] = useState<Record<number, string>>({})
  const [sendBack, setSendBack] = useState<Record<number, boolean>>({})
  const [error, setError] = useState("")
  if (!rows.length) return null
  const pending = rows.filter((row) => row.state === "open").length
  const stats = view?.stats
  const settled = stats?.settled ?? rows.length
  const overruled = stats?.overruled ?? rows.filter((row) => row.state === "overruled").length
  const pct = settled > 0 ? Math.round((stats?.overruleRate ?? overruled / settled) * 100) : 0
  const ack = async (row: Row) => {
    const result = await postAction({ action: "settled_ack", seq: row.seq })
    if (result.status !== 202) return
    toast("Marked fine.")
    say(`Marked fine. ${Math.max(0, pending - 1)} left to check.`, "polite")
  }
  const overrule = async (row: Row, field: HTMLTextAreaElement | null) => {
    const text = (field?.value || drafts[row.seq] || "").trim()
    if (!text) {
      setError("Write your answer, or pick a different choice.")
      say("Write your answer, or pick a different choice.", "polite")
      return
    }
    setError("")
    const result = await postAction({ action: "overrule", seq: row.seq, id: row.id, ...(typeof row.ref === "number" ? { ref: row.ref } : {}), text, ...(sendBack[row.seq] ? { sendBack: true } : {}) })
    if (result.status !== 202) { setError(result.sentence || "Couldn't save. Try again."); return }
    setForm(null)
    toast(`Overruled. ${row.askedBy || "The asker"} notified.`)
    say(`Overruled. ${row.id} updated, ${row.askedBy || "the asker"} notified.`, "polite")
  }
  return (
    <section class="settled">
      <div class="s-head">
        <h2 id="settled-h">Settled without you{pending ? <span class="count">{pending}</span> : null}</h2>
        {settled >= 1 ? <p class="trust"><span class="bar" aria-hidden="true"><i style={`width:${pct}%`} /></span><span>Last 7 days: {settled} settled · you overruled {overruled} ({pct}%)</span></p> : null}
      </div>
      <p class="s-cap">The planner answered these from the spec, rules and context, and the agents went ahead. Check them when you have a moment.</p>
      {settled >= 5 && pct >= 20 ? <p class="s-hint">You overruled {overruled} of {settled} this week. The planner may be missing context. <a href="#/product/context" onClick={(event) => { event.preventDefault(); go("#/product/context") }}>Edit context</a> · <a href="#/settings" onClick={(event) => { event.preventDefault(); go("#/settings") }}>Always ask me</a></p> : null}
      <ul class="card s-list" aria-labelledby="settled-h">
        {rows.map((row) => {
          const asker = row.askedBy || "agent"
          const shown = open === row.seq
          const editing = form === row.seq
          return (
            <li class="srow" key={row.seq} data-st={row.state}>
              <article aria-labelledby={`sh-${row.seq}`}>
                <div class="s-line">
                  <button type="button" class="idchip" onClick={() => { openId.value = row.id }}>{row.id}</button>
                  <div>
                    <h3 class="s-q" id={`sh-${row.seq}`}>{row.question}</h3>
                    {row.state === "overruled" ? null : <p class="s-a"><span class="vh">Planner answered: </span>{row.answer}</p>}
                  </div>
                  <span class="s-meta">{asker} asked · <time>{clock(row.at)}</time>{row.model ? <span class="s-model"> · planner · {row.model}</span> : null}</span>
                  <div class="s-acts">
                    <button type="button" class="btn btn-ghost" aria-expanded={shown ? "true" : "false"} aria-controls={`sd-${row.seq}`} aria-label={`Details: ${row.id}`} onClick={() => setOpen(shown ? null : row.seq)}>Details</button>
                    {writeMode.value && row.state === "open" ? <button type="button" class="btn btn-ghost" aria-label={`Fine: ${row.id}`} onClick={() => { void ack(row) }}>Fine</button> : null}
                    {writeMode.value && row.state !== "overruled" ? <button type="button" class="btn btn-secondary" aria-expanded={editing ? "true" : "false"} aria-label={`Overrule: ${row.id}`} onClick={() => { setError(""); setForm(editing ? null : row.seq) }}>Overrule</button> : null}
                    {row.state === "fine" ? <span class="pill pill-ok">Fine</span> : null}
                    {row.state === "overruled" ? <span class="pill pill-info">Overruled</span> : null}
                  </div>
                </div>
                {shown ? (
                  <dl class="s-dl" id={`sd-${row.seq}`}>
                    <div><dt>Question</dt><dd>{row.question}</dd></div>
                    <div><dt>Planner answered</dt><dd>{row.answer}</dd></div>
                    {row.model ? <div><dt>Session</dt><dd>{row.model}</dd></div> : null}
                  </dl>
                ) : null}
                {editing && writeMode.value ? (
                  <div class="s-form">
                    <p class="callout callout-warn" role="note">{row.canSendBack ? `${row.id} has moved on. Overruling can send ${row.id} back to Ready with your answer.` : `${asker} hasn't used this answer yet. Yours replaces it before it does.`}</p>
                    <label class="qf"><span>Your answer <span class="hint-i">· replaces the planner's. Required.</span></span>
                      <textarea rows={2} placeholder={`What should ${asker} do instead?`} value={drafts[row.seq] ?? ""} onInput={(event) => setDrafts({ ...drafts, [row.seq]: (event.currentTarget as HTMLTextAreaElement).value })} />
                    </label>
                    {row.canSendBack ? <label><input type="checkbox" checked={sendBack[row.seq] === true} onChange={(event) => setSendBack({ ...sendBack, [row.seq]: (event.currentTarget as HTMLInputElement).checked })} /> Send card back to Ready</label> : null}
                    {error ? <p class="q-err" role="alert">{error}</p> : null}
                    <div class="actions">
                      <button type="button" class="btn btn-accent" onClick={(event) => { void overrule(row, (event.currentTarget as HTMLElement).closest(".s-form")?.querySelector("textarea") ?? null) }}>Overrule</button>
                      <button type="button" class="btn btn-ghost" onClick={() => { setForm(null); setError("") }}>Cancel</button>
                    </div>
                  </div>
                ) : null}
                {row.state === "overruled" ? (
                  <div class="s-over">
                    <p><del><span class="vh">Planner's answer, replaced: </span>{row.answer}</del><span class="s-who">Planner · {clock(row.at)}</span></p>
                    <p><ins><span class="vh">Your answer: </span>{row.overruledText}</ins><span class="s-who">You</span></p>
                  </div>
                ) : null}
              </article>
            </li>
          )
        })}
      </ul>
      {writeMode.value ? null : <p class="meta">Read-only board</p>}
    </section>
  )
}
