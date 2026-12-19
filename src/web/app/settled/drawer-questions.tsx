function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((row) => row && typeof row === "object") as Record<string, unknown>[] : []
}

function clock(value: unknown): string {
  if (typeof value !== "string" || !value) return ""
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ""
  return date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false })
}

export function DrawerQuestions({ questions }: { questions: unknown }) {
  const rows = list(questions)
  if (!rows.length) return null
  const answered = rows.filter((item) => item.state === "answered").length
  return (
    <section class="drawer-section">
      <div class="section-head"><h3>Questions</h3>{answered ? <span class="meta">{answered} answered</span> : null}</div>
      <ul class="threads">
        {rows.map((item) => {
          const planner = item.answeredBy === "planner" || item.routed === "planner" || typeof item.plannerAnswer === "string"
          const struck = typeof item.plannerAnswer === "string" ? item.plannerAnswer : ""
          const current = typeof item.answer === "string" ? item.answer : ""
          const when = clock(item.answeredAt ?? item.at)
          const model = typeof item.model === "string" ? item.model : ""
          return (
            <li key={String(item.ref ?? item.question)}>
              <p><b>{String(item.askedBy ?? "")}</b> · {item.state === "answered" ? "answered" : "open"}</p>
              <p>{String(item.question ?? "")}</p>
              {struck ? (
                <>
                  <p><del><span class="vh">Planner's answer, replaced: </span>{struck}</del> <span class="mark">answered without you{model ? ` · ${model}` : ""}{when ? ` · ${when}` : ""}</span></p>
                  {current ? <p><b>You</b> {current}</p> : null}
                </>
              ) : current ? (
                <p><b>{String(item.answeredBy ?? "")}</b> {current}{planner ? <span class="mark"> · answered without you{model ? ` · ${model}` : ""}{when ? ` · ${when}` : ""}</span> : null}</p>
              ) : null}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
