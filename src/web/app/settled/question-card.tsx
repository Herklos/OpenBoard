import { h } from "preact"
import { useState } from "preact/hooks"
import { needs, openId, writeMode } from "../data.ts"
import { focusAfterLeave } from "../ui/action.ts"
import { ageLabel, cardTitle, type NeedRow } from "../model.ts"
import { IdChip } from "../ui/id-chip.tsx"
import { Pill } from "../ui/pill.tsx"
import { say } from "../ui/use-action.tsx"
import { toast } from "../ui/toast.tsx"
import { el, questionFormKey } from "./copy.ts"
import { useBoardAction } from "./follow.tsx"

type Question = { ref?: number; text?: string; askedBy?: string; route?: string; why?: string }

const EMPTY = "Write an answer."
const tell = (message: string) => say(message, "polite")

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
      const node = document.querySelector<HTMLElement>(`article.need.q[data-id="${id}"]`)
      if (node) focusAfterLeave(node)
      toast("Answer sent.")
      tell(`Answer sent to ${asker}.`)
      setDraft("")
    })
  }
  const refAttr = typeof ref === "number" ? String(ref) : ""
  return el("div", { class: "q-form", "data-qref": refAttr },
    writeMode.value
      ? el("label", { class: "qf" },
        el("span", null, "Your answer"),
        el("textarea", { rows: 2, placeholder: "Write your answer", value: draft, disabled: action.busy, onInput: (event: Event) => setDraft((event.currentTarget as HTMLTextAreaElement).value) }),
      )
      : el("p", { class: "meta" }, "Read-only board"),
    el("div", { class: "actions q-acts" },
      writeMode.value ? el("button", { type: "button", class: "btn btn-accent", disabled: action.busy, "aria-describedby": shown ? errId : undefined, onClick: send }, action.phase === "sending" ? "Sending…" : action.phase === "queued" ? "Queued…" : "Answer") : null,
      el("button", { type: "button", class: "btn btn-ghost", onClick: () => { openId.value = id } }, "Open ", id),
    ),
    shown ? el("p", { class: "q-err", id: errId, role: "alert" }, shown) : null,
  )
}

export function QuestionCard({ item }: { item: NeedRow }) {
  const question = item.question as Question
  const id = String(item.id ?? "")
  const asker = question.askedBy || "agent"
  const text = question.text || ""
  const title = (typeof item.summary === "string" && item.summary.trim()) || text.split(/(?<=[.!?])\s/)[0] || cardTitle(item)
  const passed = Boolean(question.why || (typeof question.route === "string" && question.route.includes("passed")))
  const mode = needs.value.settled?.mode
  const refAttr = typeof question.ref === "number" ? String(question.ref) : ""
  return el("article", { class: "need q", "data-row": true, "data-id": id, "data-qref": refAttr, tabIndex: -1, "aria-labelledby": `qh-${id}` },
    el("header", { class: "need-head" },
      h(IdChip, { id }),
      el("h3", { id: `qh-${id}`, tabIndex: -1 }, title),
      el("span", { class: "age" }, ageLabel(item.ageSeconds)),
    ),
    el("ol", { class: "route", "aria-label": "How this reached you" },
      el("li", null, el("b", null, asker), " asked"),
      passed ? el("li", null, el("b", null, "planner"), " passed it on") : null,
      el("li", { class: "you" }, "you"),
    ),
    question.why
      ? el("p", { class: "q-why" }, el("b", null, "Planner:"), " “", question.why, "”")
      : mode === "owner" ? el("p", { class: "q-why" }, "Sent to you · ", el("a", { href: "#/settings" }, "Always ask me")) : null,
    el("div", { class: "status-line" }, h(Pill, { kind: "question" }), el("span", null, asker, " is waiting on this")),
    el("div", { class: "q-ask" },
      el("p", { class: "q-label" }, asker, " asks · written by the agent"),
      el("p", { class: "q-text" }, text),
    ),
    h(QuestionForm, { key: questionFormKey(id, question.ref), item }),
  )
}
