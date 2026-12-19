import { useState } from "preact/hooks"
import { boardCards, openId } from "../data.ts"
import type { RefusedFile } from "./model.ts"
import { ageLabel } from "../model.ts"
import { IdChip } from "../ui/id-chip.tsx"
import { BT, Btn, GHOST, Spn } from "../log/dom.tsx"

function when(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" })
}

export default function RejectedFacts({ item, line }: { item: RefusedFile; line: string }) {
  const [copy, setCopy] = useState("")
  const whenIso = item.rejectedAt || item.createdAt || ""
  const stamp = whenIso ? when(whenIso) : ""
  const cards = boardCards.value
  const copyPath = () => {
    const done = (label: string) => setCopy(label)
    const clip = navigator.clipboard
    if (!clip?.writeText) { done("Copy failed"); return }
    void clip.writeText(item.path).then(() => done("Copied"), () => done("Copy failed"))
  }
  return (
    <dl class="rejected-facts">
      {item.proposal !== undefined ? <><dt>Proposal</dt><dd><pre class="rejected-payload" tabindex={0}>{JSON.stringify(item.proposal, null, 2)}</pre></dd></> : null}
      {item.ids.length ? <><dt>Cards</dt><dd><ul class="rejected-cards">{item.ids.map((id) => {
        const title = cards.find((card) => card.id === id)?.title
        return <li key={id}><IdChip id={id} />{title ? <Spn>{title}</Spn> : null}<Btn {...BT} class={GHOST} aria-describedby={line} onClick={() => { openId.value = id }}>Open</Btn></li>
      })}</ul></dd></> : null}
      {item.message || item.next || item.code ? <><dt>Reason</dt><dd>{[item.message, item.next].filter(Boolean).join(" ")}{item.code ? <code> {item.code}</code> : null}</dd></> : null}
      {item.submitter ? <><dt>Proposed by</dt><dd>{item.submitter}</dd></> : null}
      {stamp ? <><dt>Rejected</dt><dd><time datetime={whenIso}>{stamp}</time> ({ageLabel(item.ageMs / 1000)})</dd></> : null}
      {item.path ? <><dt>File</dt><dd><code class="rejected-path">{item.path}</code><Btn {...BT} class={GHOST} onClick={copyPath}>{copy || "Copy path"}</Btn></dd></> : null}
    </dl>
  )
}
