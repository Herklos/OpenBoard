import { Div, Spn } from "../log/dom.tsx"
function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((row) => row && typeof row === "object") as Record<string, unknown>[] : []
}

function clock(value: unknown): string {
  if (typeof value !== "string" || !value) return ""
  const date = new Date(value)
  const pad = (n: number) => String(n).padStart(2, "0")
  return Number.isNaN(date.getTime()) ? "" : `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function DrawerQuestions({ questions }: { questions: unknown }) {
  const rows = list(questions)
  if (!rows.length) return null
  const answered = rows.filter((item) => item.state === "answered").length
  return (
    <section class="drawer-section">
      <Div class="section-head"><h3>Questions</h3>{answered ? <Spn class="meta">{answered} answered</Spn> : null}</Div>
      <ul class="threads">
        {rows.map((item) => {
          const planner = item.answeredBy === "planner" || item.routed === "planner" || typeof item.plannerAnswer === "string"
          const struck = typeof item.plannerAnswer === "string" ? item.plannerAnswer : ""
          const current = typeof item.answer === "string" ? item.answer : ""
          const when = clock(item.answeredAt ?? item.at)
          const model = typeof item.model === "string" ? item.model : ""
          const note = `answered without you${model ? ` · ${model}` : ""}${when ? ` · ${when}` : ""}`
          return (
            <li key={String(item.ref ?? item.question)}>
              <p><b>{String(item.askedBy ?? "")}</b> · {item.state === "answered" ? "answered" : "open"}</p>
              <p>{String(item.question ?? "")}</p>
              {struck ? (
                <>
                  <p><del><Spn class="vh">Planner's answer, replaced: </Spn>{struck}</del> <span class="mark">{note}</span></p>
                  {current ? <p><b>You</b> {current}</p> : null}
                </>
              ) : current ? (
                <p><b>{String(item.answeredBy ?? "")}</b> {current}{planner ? <span class="mark"> · {note}</span> : null}</p>
              ) : null}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
