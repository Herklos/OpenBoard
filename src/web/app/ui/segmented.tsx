import { BT, Btn, Div } from "../log/dom.tsx"
export function Segmented(props: { label: string; value: string; options: { id: string; label: string }[]; disabled?: boolean; onChange: (id: string) => void }) {
  return (
    <Div class="segmented" role="group" aria-label={props.label}>
      {props.options.map((option) => (
        <Btn {...BT} aria-pressed={option.id === props.value ? "true" : "false"} disabled={props.disabled} onClick={() => props.onChange(option.id)}>{option.label}</Btn>
      ))}
    </Div>
  )
}
