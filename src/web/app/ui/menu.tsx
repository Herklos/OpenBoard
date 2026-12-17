export function MenuItem(props: { label: string; checked?: boolean; detail?: string; onSelect: () => void }) {
  return (
    <li role="none">
      <button type="button" role="menuitemradio" aria-checked={props.checked ? "true" : "false"} onClick={props.onSelect}>
        <span>{props.label}</span>
        {props.detail ? <span>{props.detail}</span> : null}
      </button>
    </li>
  )
}
