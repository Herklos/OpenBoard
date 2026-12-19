import { BT, Btn, Spn } from "../log/dom.tsx"
export function MenuItem(props: { label: string; checked?: boolean; detail?: string; onSelect: () => void }) {
  return (
    <li role="none">
      <Btn {...BT} role="menuitemradio" aria-checked={props.checked ? "true" : "false"} onClick={props.onSelect}>
        <Spn>{props.label}</Spn>
        {props.detail ? <Spn>{props.detail}</Spn> : null}
      </Btn>
    </li>
  )
}
