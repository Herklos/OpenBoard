import { clock, type Sug } from "./model.ts"
import { BT, Btn, GHOST, Spn } from "../log/dom.tsx"

export function RefusedList(props: { rows: Sug[]; write: boolean; onRestore: (id: string) => void }) {
  if (!props.rows.length) return null
  return (
    <details class="refused">
      <summary>{props.rows.length} refused</summary>
      <ul>
        {props.rows.map((row) => (
          <li key={row.id}>
            <Spn>“{row.to || row.from}” · {clock(row.decided?.at || row.at)}{row.decided?.note ? ` · ${row.decided.note}` : ""}</Spn>
            {props.write ? <Btn {...BT} class={GHOST} onClick={() => props.onRestore(row.id)}>Restore</Btn> : null}
          </li>
        ))}
      </ul>
    </details>
  )
}
