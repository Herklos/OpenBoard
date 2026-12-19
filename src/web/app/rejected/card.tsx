import { useEffect, useRef, useState } from "preact/hooks"
import { dismissRejected, inboxRefused, openId, retryRejected, writeMode } from "../data.ts"
import { ageLabel } from "../model.ts"
import { composerReadOnly } from "../../text.ts"
import { loadScreen } from "../states.tsx"
import { ActionButton } from "../ui/action-button.tsx"
import { focusAfterLeave } from "../ui/action.ts"
import { IdChip } from "../ui/id-chip.tsx"
import { revealRejected, type RefusedFile } from "./model.ts"
import { AH, BT, Btn, Div, GHOST, Spn } from "../log/dom.tsx"

const Facts = loadScreen(() => import("./facts.tsx"), "quiet")

function Row({ item, startOpen }: { item: RefusedFile; startOpen: boolean }) {
  const row = useRef<HTMLLIElement>(null)
  const [open, setOpen] = useState(startOpen)
  const line = `rejected-${item.id}`
  const write = writeMode.value
  const leave = () => { if (row.current) focusAfterLeave(row.current) }
  useEffect(() => { if (startOpen) setOpen(true) }, [startOpen])
  return (
    <li ref={row} data-row data-id={item.id} tabIndex={-1}>
      <strong class="rejected-what" id={line}>{item.action}{item.target ? <> <IdChip id={item.target} /></> : null}</strong>
      <Spn class="rejected-age">{ageLabel(item.ageMs / 1000)}</Spn>
      {!write ? <p class="rejected-note">{composerReadOnly}</p> : null}
      {item.message ? <p class="rejected-why">{item.message}</p> : null}
      {item.next ? <p class="rejected-next">{item.next}</p> : null}
      {item.path ? <code class="rejected-path">{item.path}</code> : null}
      <Div class="rejected-actions">
        <ActionButton cardId={item.id} action="retry" label="Retry" variant="secondary" describedBy={line} disabled={!write} title={write ? "Retry" : undefined} onExit={leave} send={async () => { await retryRejected(item.id); leave(); return { status: 202 } }} />
        {item.target ? <Btn {...BT} class={GHOST} aria-label={`Open ${item.target}`} aria-describedby={line} onClick={() => { openId.value = item.target }}>Open {item.target}</Btn> : null}
        <ActionButton cardId={item.id} action="dismiss" label="Dismiss" variant="ghost" describedBy={line} disabled={!write} title={write ? "Dismiss" : undefined} onExit={leave} send={async () => { await dismissRejected(item.id); leave(); return { status: 202 } }} />
      </Div>
      <details class="rejected-more" open={open} onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
        <summary>Details</summary>
        {open ? <Facts item={item} line={line} /> : null}
      </details>
    </li>
  )
}

export function RejectedCard() {
  const items = inboxRefused.value
  const card = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const hold = useRef(0)
  const [solo, setSolo] = useState(false)
  useEffect(() => () => window.clearTimeout(hold.current), [])
  useEffect(() => {
    if (!revealRejected.value || !items.length) return
    const node = card.current
    node?.scrollIntoView({ block: "start" })
    heading.current?.focus({ preventScroll: true })
    node?.classList.add("is-revealed")
    if (items.length === 1) setSolo(true)
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    window.clearTimeout(hold.current)
    hold.current = window.setTimeout(() => node?.classList.remove("is-revealed"), reduced ? 4000 : 2400)
    revealRejected.value = 0
  }, [revealRejected.value, items.length])
  if (!items.length) return null
  return (
    <section ref={card} class="card rejected" data-rejected-files>
      <header>
        <h2 ref={heading} tabIndex={-1}>Rejected inbox files</h2>
        <Spn class="pill pill-neutral" {...AH}>{items.length}</Spn>
      </header>
      <ul class="rejected-list" role="list">
        {items.map((item) => <Row key={item.id} item={item} startOpen={solo && items.length === 1} />)}
      </ul>
    </section>
  )
}
