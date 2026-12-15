export function Segmented(props: { label: string; value: string; options: { id: string; label: string }[]; disabled?: boolean; onChange: (id: string) => void }) {
  return (
    <div class="segmented" role="group" aria-label={props.label}>
      {props.options.map((option) => (
        <button type="button" aria-pressed={option.id === props.value ? "true" : "false"} disabled={props.disabled} onClick={() => props.onChange(option.id)}>{option.label}</button>
      ))}
    </div>
  )
}
