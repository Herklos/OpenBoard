import type { NeedRow } from "../model.ts"
import { IdChip } from "../ui/id-chip.tsx"
import { runStallAction } from "./act.ts"
import { stuckPill, type StuckFace } from "./face.ts"
import { ParkActs } from "./parked.tsx"
import type { StallBlocker } from "./types.ts"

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
      <div class="status-line">
        <span class={stuckPill(face)}>{face.pill}</span>
        <span>{face.line}</span>
      </div>
      {face.meta ? <p class="meta">{face.meta}</p> : null}
      {face.error ? <pre class="need-err">{face.error}</pre> : null}
      {face.hint ? <p class="need-hint">{face.hint}</p> : null}
      {face.loop ? <ParkActs id={id} record={item} /> : (
        <div class="action-row"><div class="actions">
          {face.actions.map((act) => <button type="button" class="btn btn-ghost" key={act.id} aria-label={act.aria} onClick={() => go(act.id)}>{act.label}</button>)}
        </div></div>
      )}
    </article>
  )
}


