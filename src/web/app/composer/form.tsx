import { ChevronRight } from "lucide-preact"
import type { FieldDef } from "./kinds.ts"
import { Segmented } from "../ui/segmented.tsx"

export function ComposerFields(props: {
  fields: FieldDef[]
  values: Record<string, string>
  lines: Record<string, string[]>
  open: Record<string, boolean>
  taskType: string
  titleError: boolean
  warn: boolean
  onValue: (id: string, value: string) => void
  onType: (value: string) => void
  onLines: (id: string, lines: string[]) => void
  onOpen: (id: string, open: boolean) => void
  onPick: () => void
  onSpec: () => void
}) {
  const nodes: unknown[] = []
  let pair: unknown[] = []
  const flush = () => { if (pair.length) { nodes.push(<div class="composer-pair">{pair}</div>); pair = [] } }
  for (const field of props.fields) {
    const node = fieldNode(field, props)
    if (field.pair) pair.push(node)
    else { flush(); nodes.push(node) }
  }
  flush()
  return <>{nodes}</>
}

function fieldNode(field: FieldDef, props: Parameters<typeof ComposerFields>[0]) {
  if (field.type === "segment") {
    return (
      <div key={field.id}>
        <Segmented label={field.label} value={props.taskType} options={(field.options ?? []).map((label) => ({ id: label, label }))} onChange={props.onType} />
        {props.warn ? (
          <div class="composer-bar warn" id="composer-warn" role="status">
            <p>Needs an approved spec to start</p>
            <span>
              <button type="button" class="btn btn-ghost" onClick={props.onPick}>Pick spec</button>
              <button type="button" class="btn btn-ghost" onClick={props.onSpec}>Switch to Spec</button>
            </span>
          </div>
        ) : null}
      </div>
    )
  }
  if (field.type === "lines") return <Lines key={field.id} field={field} props={props} />
  const id = field.id === "title" ? "composer-title" : `composer-${field.id}`
  const invalid = field.id === "title" && props.titleError
  return (
    <label class="field" key={field.id} for={id}>
      <span>{field.label}{field.optional ? <span class="composer-opt"> optional</span> : null}</span>
      {field.type === "text"
        ? <textarea id={id} rows={field.rows ?? 3} placeholder={field.placeholder} value={props.values[field.id] ?? ""} aria-invalid={invalid ? "true" : undefined} aria-describedby={invalid ? "composer-title-err" : undefined} onInput={(event) => props.onValue(field.id, event.currentTarget.value)} />
        : <input id={id} type="text" placeholder={field.placeholder} value={props.values[field.id] ?? ""} aria-required={field.id === "title" ? "true" : undefined} aria-invalid={invalid ? "true" : undefined} aria-describedby={invalid ? "composer-title-err" : undefined} autocomplete="off" onInput={(event) => props.onValue(field.id, event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) event.preventDefault() }} />}
      {invalid ? <p class="composer-err" id="composer-title-err" role="alert">Add a title</p> : null}
    </label>
  )
}

function Lines({ field, props }: { field: FieldDef; props: Parameters<typeof ComposerFields>[0] }) {
  const stored = props.lines[field.id] ?? []
  const open = props.open[field.id] === true
  const filled = stored.filter((line) => line.trim()).length
  const rows = stored.length ? stored : [""]
  const max = field.max ?? 12
  const len = field.len ?? 140
  const set = (next: string[]) => props.onLines(field.id, next)
  return (
    <div class="composer-lines" key={field.id}>
      <button type="button" class="composer-disc" aria-expanded={open ? "true" : "false"} onClick={() => props.onOpen(field.id, !open)}>
        <span class="chev"><ChevronRight size={16} aria-hidden="true" /></span>
        <span>{field.label}</span>
        {!open && filled ? <span class="composer-count">{filled}</span> : null}
      </button>
      {open ? (
        <div role="group" aria-label={field.label}>
          <ol>
            {rows.map((text, i) => {
              const count = text.length >= (field.countFrom ?? 121)
              return (
                <li class="field" key={i}>
                  <input
                    type="text"
                    maxlength={len}
                    value={text}
                    placeholder={i === 0 ? field.placeholder : ""}
                    aria-label={`${field.label}, line ${i + 1}`}
                    aria-describedby={`composer-${field.id}-help${count ? ` composer-${field.id}-${i}-c` : ""}`}
                    autocomplete="off"
                    onInput={(event) => { const next = [...rows]; next[i] = event.currentTarget.value; set(next) }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault()
                        if (rows.length >= max) return
                        const next = [...rows]
                        next.splice(i + 1, 0, "")
                        set(next)
                      } else if (event.key === "Backspace" && text === "" && rows.length > 1) {
                        event.preventDefault()
                        set(rows.filter((_, index) => index !== i))
                      }
                    }}
                  />
                  {count ? <span class={text.length >= len ? "composer-counter max" : "composer-counter"} id={`composer-${field.id}-${i}-c`}>{text.length}/{len}</span> : null}
                  <button type="button" class="btn btn-icon btn-ghost" aria-label={`Remove line ${i + 1}`} onClick={() => set(rows.length === 1 ? [""] : rows.filter((_, index) => index !== i))}>×</button>
                </li>
              )
            })}
          </ol>
          <div class="composer-line-foot">
            <button type="button" class="btn btn-ghost" disabled={rows.length >= max} onClick={() => { if (rows.length < max) set([...rows, ""]) }}>Add line</button>
            <span class="hint" id={`composer-${field.id}-help`}>Enter adds a line · {rows.length} of {max}</span>
          </div>
        </div>
      ) : null}
    </div>
  )
}
