import type { NeedRow } from "../model.ts"
import { IdChip } from "../ui/id-chip.tsx"
import { runStallAction } from "./act.ts"
import { stuckPill, type StuckFace } from "./face.ts"
import { ParkActs } from "./parked.tsx"
import type { StallBlocker } from "./types.ts"
import { BT, Btn, Div, GHOST, Spn } from "../log/dom.tsx"

export { stuckFace, stuckPill } from "./face.ts"
export type { StuckFace }

export function StuckNeed({ item, face, causedBy, blocker, onOpen }: { item: NeedRow; face: StuckFace; causedBy?: string; blocker?: StallBlocker; onOpen?: () => void }) {
  const id = String(item.id ?? "")
  const go = (action: string) => {
    const card = blocker?.triggerCard?.id ?? ""
    void runStallAction(action, blocker, card)
  }
  return (
    <article class="need" data-row data-id={id} data-stall={face.loop ? "loop" : "runner"} data-caused-by={causedBy} tabIndex={-1} onClick={onOpen}>
      <header class="need-head">
        <IdChip id={face.chip} />
        <h3>{face.title}</h3>
      </header>
      <Div class="status-line">
        <Spn class={stuckPill(face)}>{face.pill}</Spn>
        <Spn>{face.line}</Spn>
      </Div>
      {face.meta ? <p class="meta">{face.meta}</p> : null}
      {face.error ? <pre class="need-err">{face.error}</pre> : null}
      {face.hint ? <p class="need-hint">{face.hint}</p> : null}
      {face.loop ? <ParkActs id={id} record={item} /> : (
        <Div class="action-row"><Div class="actions">
          {face.actions.map((act) => <Btn {...BT} class={GHOST} key={act.id} aria-label={act.aria} onClick={() => go(act.id)}>{act.label}</Btn>)}
        </Div></Div>
      )}
    </article>
  )
}


