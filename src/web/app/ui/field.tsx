export function Field(props: { label: string; value: string; onChange: (value: string) => void }) {
  const id = `field-${props.label.replace(/\s+/g, "-").toLowerCase()}`
  return (
    <label class="field" for={id}>
      {props.label}
      <input id={id} value={props.value} onInput={(event) => props.onChange(event.currentTarget.value)} />
    </label>
  )
}
