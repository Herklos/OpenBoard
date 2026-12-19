import { useRef, useState } from "preact/hooks"
import { needs, openId, writeMode } from "../data.ts"
import { focusAfterLeave } from "../ui/action.ts"
import { toast } from "../ui/toast.tsx"
import { clock, eb, ec, el, en, overruleImpact, overruleNotice, settledRowKey } from "./copy.ts"
import { tell, useActionWatch, useBoardAction } from "./follow.tsx"

type Row = NonNullable<NonNullable<typeof needs.value.settled>["rows"]>[number]

const NEED_TEXT = "Write an answer."

function btn(className: string, label: string, props: Record<string, unknown>, text: string) {
  return eb(className, { "aria-label": label, ...props }, text)
}

function pair(term: string, value: unknown) {
  return en("div", en("dt", term), en("dd", value as string))
}

export function SettledSection() {
  const view = needs.value.settled
  const rows = view?.rows ?? []
  useActionWatch()
  const [open, setOpen] = useState<string | null>(null)
  const [form, setForm] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [sendBack, setSendBack] = useState<Record<string, boolean>>({})
  const [localError, setLocalError] = useState("")
  const [fineKey, setFineKey] = useState<string | null>(null)
  const action = useBoardAction("Fine")
  const overruleAction = useBoardAction("Overruled")
  const overruleButton = useRef<HTMLButtonElement>(null)
  if (!rows.length) return null
  const pending = rows.filter((row) => row.state === "open").length
  const week = view?.week
  const settled = week?.settled ?? 0
  const overruled = week?.overruled ?? 0
  const rate = Math.round((week?.overruleRate ?? 0) * 100)
  const ack = (row: Row) => {
    const key = settledRowKey(row.seq, row.ref)
    setFineKey(key)
    const card = document.getElementById(`sr-${key}`)
    void action.send({ action: "settled_ack", seq: row.seq }, () => {
      setFineKey(null)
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
    const wantBack = sendBack[key] === true
    void overruleAction.send({ action: "overrule", seq: row.seq, id: row.id, ...(typeof row.ref === "number" ? { ref: row.ref } : {}), text, ...(wantBack ? { sendBack: true } : {}) }, (sentBack) => {
      setForm(null)
      setDrafts((prev) => ({ ...prev, [key]: "" }))
      if (card) focusAfterLeave(card)
      const line = overruleNotice(wantBack, sentBack, row.id, asker)
      toast(line)
      tell(line)
    })
  }
  const error = localError || overruleAction.error
  const writable = writeMode.value
  return ec("section", "settled",
    ec("div", "s-head",
      el("h2", { id: "settled-h" }, "Settled without you", pending ? ec("span", "count", pending) : null),
      settled >= 1 ? ec("p", "trust", `Last 7 days: ${settled} settled · ${overruled} overruled (${rate}%)`) : null,
    ),
    el("ul", { class: "card s-list", "aria-labelledby": "settled-h" },
      rows.map((row) => {
        const key = settledRowKey(row.seq, row.ref)
        const asker = row.askedBy || "agent"
        const shown = open === key
        const editing = form === key
        return el("li", { class: "srow", key, "data-st": row.state },
          el("article", { id: `sr-${key}`, "data-row": true, "data-id": row.id, tabIndex: -1, "aria-labelledby": `sh-${key}` },
            ec("div", "s-line",
              eb("idchip", { onClick: () => { openId.value = row.id } }, row.id),
              en("div",
                el("h3", { class: "s-q", id: `sh-${key}` }, row.question),
                row.state === "overruled" ? null : ec("p", "s-a", row.answer),
              ),
              ec("span", "s-meta", `${asker} asked · `, en("time", clock(row.at)), row.model ? ` · planner · ${row.model}` : ""),
              ec("div", "s-acts",
                btn("btn btn-ghost", `Details: ${row.id}`, { "aria-expanded": String(shown), "aria-controls": `sd-${key}`, onClick: () => setOpen(shown ? null : key) }, "Details"),
                writable && row.state === "open" ? btn("btn btn-ghost", `Fine: ${row.id}`, { disabled: action.busy, onClick: () => ack(row) }, action.busy && fineKey === key ? "Queued…" : "Fine") : null,
                fineKey === key && action.error ? el("span", { class: "q-err", role: "alert" }, action.error, " ", btn("btn btn-ghost", "Retry", { disabled: action.busy, onClick: () => ack(row) }, "Retry")) : null,
                writable && row.state !== "overruled" ? btn("btn btn-secondary", `Overrule: ${row.id}`, { ref: editing ? overruleButton : undefined, "aria-expanded": String(editing), onClick: () => { setLocalError(""); overruleAction.setError(""); setForm(editing ? null : key) } }, overruleAction.busy && editing ? "Queued…" : "Overrule") : null,
                row.state === "fine" ? ec("span", "pill pill-ok", "Fine") : null,
                row.state === "overruled" ? ec("span", "pill pill-info", "Overruled") : null,
              ),
            ),
            shown ? el("dl", { class: "s-dl", id: `sd-${key}` },
              pair("Question", row.question),
              pair("Answer", row.answer),
              row.model ? pair("Session", row.model) : null,
            ) : null,
            editing && writable ? ec("div", "s-form",
              el("p", { class: "callout callout-warn", role: "note" }, overruleImpact(row)),
              ec("label", "qf",
                en("span", "Your answer"),
                el("textarea", { rows: 2, disabled: overruleAction.busy, value: drafts[key] ?? "", onInput: (event: Event) => setDrafts({ ...drafts, [key]: (event.currentTarget as HTMLTextAreaElement).value }) }),
              ),
              row.canSendBack ? en("label", el("input", { type: "checkbox", checked: sendBack[key] === true, onChange: (event: Event) => setSendBack({ ...sendBack, [key]: (event.currentTarget as HTMLInputElement).checked }) }), " Send card back to Ready") : null,
              error ? el("p", { class: "q-err", role: "alert" }, error) : null,
              ec("div", "actions",
                btn("btn btn-accent", "Overrule", { disabled: overruleAction.busy, onClick: () => overrule(row, key) }, overruleAction.phase === "queued" ? "Queued…" : "Overrule"),
                btn("btn btn-ghost", "Cancel", { onClick: () => { setForm(null); setLocalError(""); overruleAction.setError(""); overruleButton.current?.focus() } }, "Cancel"),
              ),
            ) : null,
            row.state === "overruled" ? ec("div", "s-over",
              en("p", en("del", row.answer), ec("span", "s-who", "Planner · ", clock(row.at))),
              en("p", en("ins", row.overruledText), ec("span", "s-who", "You")),
            ) : null,
          ),
        )
      }),
    ),
    writable ? null : ec("p", "meta", "Read-only board"),
  )
}
