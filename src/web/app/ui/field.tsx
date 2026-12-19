import { Spn } from "../log/dom.tsx"
export function Field(props: { label: string; value: string; onChange: (value: string) => void; multiline?: boolean; hint?: string }) {
  const id = `field-${props.label.replace(/\s+/g, "-").toLowerCase()}`
  return (
    <label class="field" for={id}>
      {props.label}
      {props.multiline
        ? <textarea id={id} value={props.value} aria-describedby={props.hint ? `${id}-hint` : undefined} onInput={(event) => props.onChange(event.currentTarget.value)} />
        : <input id={id} value={props.value} onInput={(event) => props.onChange(event.currentTarget.value)} />}
      {props.hint ? <Spn class="hint" id={`${id}-hint`}>{props.hint}</Spn> : null}
    </label>
  )
}
