import { useEffect, useRef, useState } from "preact/hooks"
import { offline, postAction } from "../data.ts"
import { toast } from "../ui/toast.tsx"
import { say } from "../ui/use-action.tsx"
import { stale, type Sug } from "./model.ts"
import { RefusedList } from "./refused-list.tsx"
import { SuggestionRow } from "./row.tsx"
import { ACCENT, BT, Btn, Div, Spn } from "../log/dom.tsx"

export function SuggestionGroup(props: {
  mode: "rules" | "context"
  rows: Sug[]
  refused: Sug[]
  version: number
  write: boolean
  nextRuleId?: string
  changedAt?: string | null
  gone?: (row: Sug) => boolean
  currentOf?: (row: Sug) => string
  cap?: number
  approveAll?: boolean
  reload: () => Promise<Sug[]>
}) {
  const [busy, setBusy] = useState<Record<string, string>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [leftNote, setLeftNote] = useState("")
  const focus = useRef("")
  const seen = useRef(props.rows.length)
  const head = props.mode === "rules" ? "rules-pending-h" : "suggestions-h"
  useEffect(() => {
    if (props.rows.length > seen.current) {
      const added = props.rows.length - seen.current
      say(added === 1 ? `New suggestion: ${props.rows[0]?.ref || props.rows[0]?.id}.` : `${added} new suggestions.`, "polite")
    }
    seen.current = props.rows.length
    if (!focus.current) return
    const id = focus.current
    focus.current = ""
    window.setTimeout(() => document.getElementById(id)?.focus(), 0)
  }, [props.rows])
  useEffect(() => {
    if (props.rows.length === 0 && leftNote) {
      const timer = window.setTimeout(() => setLeftNote(""), 4000)
      return () => window.clearTimeout(timer)
    }
  }, [props.rows.length, leftNote])
  const after = (id: string) => {
    const ids = props.rows.map((row) => row.id)
    const index = ids.indexOf(id)
    const next = props.rows[index + 1]?.id ?? props.rows[index - 1]?.id
    focus.current = next ? `sug-${next}` : head
  }
  const run = async (id: string, kind: string, body: Record<string, unknown>, done: (left: number) => void): Promise<boolean> => {
    setBusy((prev) => ({ ...prev, [id]: kind }))
    setErrors((prev) => ({ ...prev, [id]: "" }))
    try {
      const result = await postAction(body)
      if (result.status !== 202) {
        const staleHit = result.code === "stale" || /stale/i.test(result.outcome)
        const message = staleHit ? (props.mode === "rules" ? "Rules changed since you opened this. Reload" : "Context changed since you opened this. Reload") : (result.outcome || "Couldn't save. Try again")
        setErrors((prev) => ({ ...prev, [id]: message }))
        if (staleHit) say(props.mode === "rules" ? "Rules changed. Reload to see the latest." : "Context changed. Reload to see the latest.", "polite")
        return false
      }
      if (offline.value) { say("Saved offline. Will send when back online.", "polite"); return true }
      let left: Sug[] = []
      for (let i = 0; i < 20; i++) {
        left = await props.reload()
        const hit = left.find((row) => row.id === id)
        const ready = kind === "note" || kind === "cancel" ? hit?.status === (kind === "note" ? "revising" : "pending") : kind === "restore" ? Boolean(hit) : !hit
        if (ready) break
        await new Promise((resolve) => setTimeout(resolve, 400))
      }
      done(left.filter((row) => row.status !== "refused").length)
      return true
    } catch {
      setErrors((prev) => ({ ...prev, [id]: "Couldn't save. Try again" }))
      return false
    } finally { setBusy((prev) => ({ ...prev, [id]: "" })) }
  }
  const approve = (row: Sug, finalText?: string, version = props.version) => {
    after(row.id)
    const expect = { target: row.target, version }
    return run(row.id, "approve", { action: "suggestion.approve", id: row.id, expect, ...(finalText ? { finalText } : {}) }, (left) => {
      const name = row.target === "rule" ? (row.kind === "add" ? `Rule ${props.nextRuleId || row.ref || ""} added.` : row.kind === "decline" ? `${row.ref} declined.` : `${row.ref} changed.`) : `${label(row)} updated.`
      toast(row.target === "rule" ? (row.kind === "add" ? `Rule ${props.nextRuleId || ""} added.` : row.kind === "decline" ? `${row.ref} declined.` : `${row.ref} changed.`) : `${label(row)} updated.`)
      say(`Approved. ${name} ${left} suggestions left.`, "polite")
      if (left === 0) setLeftNote("No suggestions left.")
    })
  }
  const approveAll = async () => {
    const batch = props.rows.slice()
    let nextVersion = props.version
    for (const row of batch) {
      const ok = await approve(row, undefined, nextVersion)
      if (!ok) return
      nextVersion += 1
    }
  }
  const fresh = props.approveAll && props.rows.length > 1 && props.rows.every((row) => row.source === "scan" && row.batch && row.batch === props.rows[0]?.batch && row.status === "pending" && !stale(row, props.version) && !props.gone?.(row))
  return (
    <>
      {props.mode === "context" && (props.rows.length || leftNote) ? (
        <section class="card" id="suggestions" aria-labelledby={head} data-suggestions>
          <Div class="note-head">
            <h3 id={head} tabIndex={-1}>{leftNote && !props.rows.length ? "No suggestions left." : <>Suggestions <Spn class="count">{props.rows.length}</Spn></>}</h3>
            <Spn class="sub">From agents. Nothing changes until you approve.</Spn>
            {fresh ? <Btn {...BT} class={ACCENT} onClick={() => { void approveAll() }}>Approve all {props.rows.length}</Btn> : null}
          </Div>
          {props.rows.map((row) => <SuggestionRow key={row.id} row={{ ...row, from: props.currentOf ? props.currentOf(row) : row.from }} version={props.version} write={props.write} gone={props.gone?.(row) === true} stale={stale(row, props.version)} changedAt={props.changedAt} nextRuleId={props.nextRuleId} busy={busy[row.id] ?? ""} error={errors[row.id] ?? ""} prefill="" onApprove={(text) => approve(row, text)} onNote={(text) => note(row, text)} onRefuse={(reason) => refuse(row, reason)} onCancelRevision={() => cancel(row)} />)}
        </section>
      ) : null}
      {props.mode === "rules" && props.rows.length ? (
        <Div class="sug-pending" role="region" aria-labelledby={head}>
          <p class="sub" id={head} tabIndex={-1}>Suggested · not sent to agents <Spn class="count">{props.rows.length}</Spn></p>
          {props.cap && props.rows.length >= props.cap ? <p class="sub">10 suggestions waiting. Agents stop suggesting until you decide some.</p> : null}
          {fresh ? <Btn {...BT} class={ACCENT} onClick={() => { void approveAll() }}>Approve all {props.rows.length}</Btn> : null}
          {props.rows.map((row) => <SuggestionRow key={row.id} row={{ ...row, from: props.currentOf ? props.currentOf(row) : row.from }} version={props.version} write={props.write} gone={props.gone?.(row) === true} stale={stale(row, props.version)} changedAt={props.changedAt} nextRuleId={props.nextRuleId} busy={busy[row.id] ?? ""} error={errors[row.id] ?? ""} prefill="" onApprove={(text) => approve(row, text)} onNote={(text) => note(row, text)} onRefuse={(reason) => refuse(row, reason)} onCancelRevision={() => cancel(row)} />)}
        </Div>
      ) : null}
      <RefusedList rows={props.refused} write={props.write} onRestore={(id) => {
        void run(id, "restore", { action: "suggestion.restore", id }, () => { toast("Restored."); say("Restored.", "polite") })
      }} />
    </>
  )

  function note(row: Sug, text: string) {
    void run(row.id, "note", { action: "suggestion.note", id: row.id, text }, () => {
      toast("Note sent. An agent will revise it.")
      say("Note sent. Revision started.", "polite")
    })
  }
  function refuse(row: Sug, reason: string) {
    after(row.id)
    void run(row.id, "refuse", { action: "suggestion.refuse", id: row.id, ...(reason ? { note: reason } : {}) }, (left) => {
      toast("Suggestion refused.")
      say(`Refused. ${left} suggestions left.`, "polite")
      if (left === 0) setLeftNote("No suggestions left.")
    })
  }
  function cancel(row: Sug) {
    void run(row.id, "cancel", { action: "suggestion.cancel_revision", id: row.id }, () => say("Revision cancelled.", "polite"))
  }
}

function label(row: Sug): string {
  if (row.target === "note") return "Note"
  if (row.ref === "pitch") return "Pitch"
  if (row.ref === "focus") return "Focus"
  if (row.ref === "guidance") return "Guidance"
  if (row.ref === "stage") return "Stage"
  return "Context"
}
