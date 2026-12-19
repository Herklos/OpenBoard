import { h } from "preact"
import { useState } from "preact/hooks"
import { openId, writeMode } from "../data.ts"
import { focusAfterLeave } from "../ui/action.ts"
import { ageLabel, cardTitle, type NeedRow } from "../model.ts"
import { IdChip } from "../ui/id-chip.tsx"
import { Pill } from "../ui/pill.tsx"
import { toast } from "../ui/toast.tsx"
import { eb, ec, el, en, questionFormKey } from "./copy.ts"
import { tell, useBoardAction } from "./follow.tsx"

type Question = { ref?: number; text?: string; askedBy?: string; route?: string; why?: string }

const EMPTY = "Write an answer."

export function QuestionForm({ item }: { item: NeedRow }) {
  const question = item.question as Question
  const id = String(item.id ?? "")
  const ref = question.ref
  const asker = question.askedBy || "agent"
  const [draft, setDraft] = useState("")
  const [error, setError] = useState("")
  const action = useBoardAction("Answer")
  const errId = `q-err-${id}-${typeof ref === "number" ? ref : "x"}`
  const shown = action.error || error
  const send = () => {
    const answer = draft.trim()
    if (!answer) {
      setError(EMPTY)
      tell(EMPTY)
      return
    }
    setError("")
    void action.send({ action: "answer", id, ...(typeof ref === "number" ? { ref } : {}), text: answer }, () => {
      const page = document.querySelector("[data-needs-page]")
      const node = page?.querySelector<HTMLElement>(`[data-row][data-id="${id}"]`) ?? null
      const active = document.activeElement
      const restore = !active || active === document.body || Boolean(node && node.contains(active))
      if (restore) {
        const rest = () => [...(page?.querySelectorAll<HTMLElement>("[data-row][tabindex]") ?? [])].filter((row) => row.getAttribute("data-id") !== id)
        const title = document.querySelector<HTMLElement>("[data-needs-title]")
        if (node) focusAfterLeave(node)
        const next = document.activeElement
        if (!(next instanceof HTMLElement) || next === document.body || !next.hasAttribute("tabindex") || next.getAttribute("data-id") === id) (rest()[0] ?? title)?.focus()
      }
      toast("Answer sent.")
      tell(`Answer sent to ${asker}.`)
      setDraft("")
    })
  }
  const refAttr = typeof ref === "number" ? String(ref) : ""
  return el("div", { class: "q-form", "data-qref": refAttr },
    writeMode.value
      ? ec("label", "qf",
        en("span", "Your answer"),
        el("textarea", { rows: 2, value: draft, disabled: action.busy, onInput: (event: Event) => setDraft((event.currentTarget as HTMLTextAreaElement).value) }),
      )
      : ec("p", "meta", "Read-only board"),
    ec("div", "actions q-acts",
      writeMode.value ? eb("btn btn-accent", { disabled: action.busy, "aria-describedby": shown ? errId : undefined, onClick: send }, action.phase === "sending" ? "Sending…" : action.phase === "queued" ? "Queued…" : "Answer") : null,
      eb("btn btn-ghost", { onClick: () => { openId.value = id } }, "Open ", id),
    ),
    shown ? el("p", { class: "q-err", id: errId, role: "alert" }, shown) : null,
  )
}

export function QuestionCard({ item }: { item: NeedRow }) {
  const question = item.question as Question
  const id = String(item.id ?? "")
  const asker = question.askedBy || "agent"
  const text = question.text || ""
  const title = (typeof item.summary === "string" && item.summary.trim()) || text || cardTitle(item)
  const passed = Boolean(question.why || (typeof question.route === "string" && question.route.includes("passed")))
  const refAttr = typeof question.ref === "number" ? String(question.ref) : ""
  return el("article", { class: "need q", "data-row": true, "data-id": id, "data-qref": refAttr, tabIndex: -1, "aria-labelledby": `qh-${id}` },
    ec("header", "need-head",
      h(IdChip, { id }),
      el("h3", { class: "q-h", id: `qh-${id}`, tabIndex: -1 }, title),
      ec("span", "age", ageLabel(item.ageSeconds)),
    ),
    el("ol", { class: "route" },
      en("li", en("b", asker), " asked"),
      passed ? en("li", en("b", "planner"), " passed it on") : null,
      ec("li", "you", "you"),
    ),
    question.why ? ec("p", "q-why", en("b", "Planner:"), " “", question.why, "”") : null,
    ec("div", "status-line", h(Pill, { kind: "question" }), en("span", asker, " is waiting on this")),
    ec("div", "q-ask",
      ec("p", "q-label", asker, " asks · written by the agent"),
      ec("p", "q-text", text),
    ),
    h(QuestionForm, { key: questionFormKey(id, question.ref), item }),
  )
}
