import { useRef, useState } from "preact/hooks"
import { go, needs, openId, writeMode } from "../data.ts"
import { focusAfterLeave } from "../ui/action.ts"
import { say } from "../ui/use-action.tsx"
import { toast } from "../ui/toast.tsx"
import { el, overruleImpact, settledRowKey } from "./copy.ts"
import { useBoardAction } from "./follow.tsx"

type Row = NonNullable<NonNullable<typeof needs.value.settled>["rows"]>[number]

const NEED_TEXT = "Write your answer, or pick a different choice."
const tell = (message: string) => say(message, "polite")
const on = (open: boolean) => open ? "true" : "false"

function btn(className: string, label: string, props: Record<string, unknown>, text: string) {
  return el("button", { type: "button", class: className, "aria-label": label, ...props }, text)
}

function pair(term: string, value: unknown) {
  return el("div", null, el("dt", null, term), el("dd", null, value as string))
}

function clock(iso?: string): string {
  if (!iso) return ""
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  return date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false })
}

function stop(event: Event, hash: string) {
  event.preventDefault()
  go(hash)
}

export function SettledSection() {
  const view = needs.value.settled
  const rows = view?.rows ?? []
  const [open, setOpen] = useState<string | null>(null)
  const [form, setForm] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [sendBack, setSendBack] = useState<Record<string, boolean>>({})
  const [localError, setLocalError] = useState("")
  const action = useBoardAction("Fine")
  const overruleAction = useBoardAction("Overruled")
  const overruleButton = useRef<HTMLButtonElement>(null)
  if (!rows.length) return null
  const pending = rows.filter((row) => row.state === "open").length
  const week = view?.week
  const settled = week?.settled ?? 0
  const overruled = week?.overruled ?? 0
  const pct = settled > 0 ? Math.round((week?.overruleRate ?? overruled / settled) * 100) : 0
  const ack = (row: Row) => {
    const card = document.getElementById(`sr-${settledRowKey(row.seq, row.ref)}`)
    void action.send({ action: "settled_ack", seq: row.seq }, () => {
      if (card) focusAfterLeave(card)
      toast("Marked fine.")
      tell("Marked fine.")
    })
  }
  const overrule = (row: Row, key: string) => {
    const text = (drafts[key] || "").trim()
    if (!text) {
      setLocalError(NEED_TEXT)
      tell(NEED_TEXT)
      return
    }
    setLocalError("")
    const card = document.getElementById(`sr-${key}`)
    const asker = row.askedBy || "the asker"
    void overruleAction.send({ action: "overrule", seq: row.seq, id: row.id, ...(typeof row.ref === "number" ? { ref: row.ref } : {}), text, ...(sendBack[key] ? { sendBack: true } : {}) }, () => {
      setForm(null)
      setDrafts((prev) => ({ ...prev, [key]: "" }))
      if (card) focusAfterLeave(card)
      const line = `Overruled. ${asker} notified.`
      toast(line)
      tell(line)
    })
  }
  const error = localError || action.error || overruleAction.error
  const writable = writeMode.value
  return el("section", { class: "settled" },
    el("div", { class: "s-head" },
      el("h2", { id: "settled-h" }, "Settled without you", pending ? el("span", { class: "count" }, pending) : null),
      settled >= 1 ? el("p", { class: "trust" }, el("span", { class: "bar", "aria-hidden": "true" }, el("i", { style: `width:${pct}%` })), `Last 7 days: ${settled} settled · you overruled ${overruled} (${pct}%)`) : null,
    ),
    el("p", { class: "s-cap" }, "The planner answered these. Check them when you can."),
    settled >= 5 && pct >= 20 ? el("p", { class: "s-hint" },
      `You overruled ${overruled} of ${settled} this week. The planner may be missing context. `,
      el("a", { href: "#/product/context", onClick: (event: Event) => stop(event, "#/product/context") }, "Edit context"),
      " · ",
      el("a", { href: "#/settings", onClick: (event: Event) => stop(event, "#/settings") }, "Always ask me"),
    ) : null,
    el("ul", { class: "card s-list", "aria-labelledby": "settled-h" },
      rows.map((row) => {
        const key = settledRowKey(row.seq, row.ref)
        const asker = row.askedBy || "agent"
        const shown = open === key
        const editing = form === key
        return el("li", { class: "srow", key, "data-st": row.state },
          el("article", { id: `sr-${key}`, "data-row": true, "data-id": row.id, tabIndex: -1, "aria-labelledby": `sh-${key}` },
            el("div", { class: "s-line" },
              el("button", { type: "button", class: "idchip", onClick: () => { openId.value = row.id } }, row.id),
              el("div", null,
                el("h3", { class: "s-q", id: `sh-${key}` }, row.question),
                row.state === "overruled" ? null : el("p", { class: "s-a" }, el("span", { class: "vh" }, "Planner answered: "), row.answer),
              ),
              el("span", { class: "s-meta" }, `${asker} asked · `, el("time", null, clock(row.at)), row.model ? ` · planner · ${row.model}` : ""),
              el("div", { class: "s-acts" },
                btn("btn btn-ghost", `Details: ${row.id}`, { "aria-expanded": on(shown), "aria-controls": `sd-${key}`, onClick: () => setOpen(shown ? null : key) }, "Details"),
                writable && row.state === "open" ? btn("btn btn-ghost", `Fine: ${row.id}`, { disabled: action.busy, onClick: () => ack(row) }, action.busy ? "Queued…" : "Fine") : null,
                writable && row.state !== "overruled" ? btn("btn btn-secondary", `Overrule: ${row.id}`, { ref: editing ? overruleButton : undefined, "aria-expanded": on(editing), onClick: () => { setLocalError(""); overruleAction.setError(""); setForm(editing ? null : key) } }, overruleAction.busy && editing ? "Queued…" : "Overrule") : null,
                row.state === "fine" ? el("span", { class: "pill pill-ok" }, "Fine") : null,
                row.state === "overruled" ? el("span", { class: "pill pill-info" }, "Overruled") : null,
              ),
            ),
            shown ? el("dl", { class: "s-dl", id: `sd-${key}` },
              pair("Question", row.question),
              pair("Planner answered", row.answer),
              row.model ? pair("Session", row.model) : null,
            ) : null,
            editing && writable ? el("div", { class: "s-form" },
              el("p", { class: "callout callout-warn", role: "note" }, overruleImpact(row)),
              el("label", { class: "qf" },
                el("span", null, "Your answer"),
                el("textarea", { rows: 2, placeholder: `What should ${asker} do instead?`, disabled: overruleAction.busy, value: drafts[key] ?? "", onInput: (event: Event) => setDrafts({ ...drafts, [key]: (event.currentTarget as HTMLTextAreaElement).value }) }),
              ),
              row.canSendBack ? el("label", null, el("input", { type: "checkbox", checked: sendBack[key] === true, onChange: (event: Event) => setSendBack({ ...sendBack, [key]: (event.currentTarget as HTMLInputElement).checked }) }), " Send card back to Ready") : null,
              error ? el("p", { class: "q-err", role: "alert" }, error) : null,
              el("div", { class: "actions" },
                btn("btn btn-accent", "Overrule", { disabled: overruleAction.busy, onClick: () => overrule(row, key) }, overruleAction.phase === "queued" ? "Queued…" : "Overrule"),
                btn("btn btn-ghost", "Cancel", { onClick: () => { setForm(null); setLocalError(""); overruleAction.setError(""); overruleButton.current?.focus() } }, "Cancel"),
              ),
            ) : null,
            row.state === "overruled" ? el("div", { class: "s-over" },
              el("p", null, el("del", null, el("span", { class: "vh" }, "Planner's answer, replaced: "), row.answer), el("span", { class: "s-who" }, "Planner · ", clock(row.at))),
              el("p", null, el("ins", null, el("span", { class: "vh" }, "Your answer: "), row.overruledText), el("span", { class: "s-who" }, "You")),
            ) : null,
          ),
        )
      }),
    ),
    writable ? null : el("p", { class: "meta" }, "Read-only board"),
  )
}
