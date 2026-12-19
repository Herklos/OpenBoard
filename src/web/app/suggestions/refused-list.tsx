import { clock, type Sug } from "./model.ts"

export function RefusedList(props: { rows: Sug[]; write: boolean; onRestore: (id: string) => void }) {
  if (!props.rows.length) return null
  return (
    <details class="refused">
      <summary>{props.rows.length} refused</summary>
      <ul>
        {props.rows.map((row) => (
          <li key={row.id}>
            <span>“{row.to || row.from}” · {clock(row.decided?.at || row.at)}{row.decided?.note ? ` · ${row.decided.note}` : ""}</span>
            {props.write ? <button type="button" class="btn btn-ghost" onClick={() => props.onRestore(row.id)}>Restore</button> : null}
          </li>
        ))}
      </ul>
    </details>
  )
}
