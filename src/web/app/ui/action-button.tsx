import { actionRev, runner, useAction } from "./use-action.tsx"

function reduced(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

export function ActionButton(props: {
  cardId: string
  action: string
  label: string
  variant?: "accent" | "ghost" | "danger" | "secondary"
  describedBy?: string
  baseVersion?: number
  payload?: Record<string, unknown>
  before?: () => Record<string, unknown> | null
  send?: (body: Record<string, unknown>) => Promise<{ status: number; outcome?: string; code?: string; sentence?: string }>
  optimistic?: "dismiss" | "snooze" | "tag"
  shortcut?: "approve" | "reject" | "save" | "answer"
  disabled?: boolean
  title?: string
  left?: number
  class?: string
  onDone?: () => void
  onExit?: () => void
  fresh?: boolean
}) {
  const act = useAction(props)
  const tone = props.variant === "danger" ? "btn-danger" : props.variant === "ghost" ? "btn-ghost" : props.variant === "secondary" ? "btn-secondary" : "btn-accent"
  const state = act.phase === "pressed" ? "is-pressed" : act.phase === "done" || act.phase === "exit" ? "is-done" : ""
  return (
    <>
      <button
        ref={act.button}
        type="button"
        class={`btn ${tone} ${state} ${props.class ?? ""}`}
        data-action={props.action}
        aria-label={props.label}
        aria-describedby={props.describedBy}
        data-act
        data-phase={act.phase}
        style={{ minWidth: act.view?.slot ?? `${act.labels.pending.length}ch`, ...(act.phase === "pressed" || act.phase === "pending" ? { filter: "brightness(0.92)" } : act.phase === "done" || act.phase === "exit" ? { background: "var(--ok-soft)", color: "var(--ok)" } : {}) }}
        data-state={act.phase === "pressed" || act.phase === "pending" ? "pending" : undefined}
        aria-busy={act.phase === "pressed" || act.phase === "pending" ? "true" : undefined}
        aria-pressed={act.phase === "pressed" || act.phase === "pending" ? "true" : undefined}
        aria-disabled={act.locked ? "true" : undefined}
        disabled={act.locked}
        title={props.title ?? props.label}
        onClick={(event) => { event.preventDefault(); event.stopPropagation(); act.go(false) }}
      >
        {act.phase === "pending" ? <i class={reduced() || act.view?.spinner === "static" ? "act-spin is-static" : "act-spin"} aria-hidden="true">◌</i> : null}
        {act.phase === "done" || act.phase === "exit" ? <span aria-hidden="true">✓</span> : null}
        <span class="act-label">{act.shown}</span>
      </button>
      {act.showUndo ? <button type="button" class="btn btn-ghost" data-undo onClick={(event) => { event.preventDefault(); event.stopPropagation(); act.undo() }}>Undo</button> : null}
    </>
  )
}

export function ActionError(props: { cardId: string; onReload?: () => void }) {
  actionRev.value
  const hit = runner.issues(props.cardId)[0]
  if (!hit?.error) return null
  const conflict = hit.phase === "conflict"
  return (
    <div class="banner banner-danger" role="alert" data-action-error>
      <p>{hit.error}</p>
      {conflict ? <button type="button" data-reload onClick={() => { runner.release(props.cardId); props.onReload?.() }}>Reload card</button> : <button type="button" data-retry onClick={() => { runner.retry(hit) }}>Try again</button>}
    </div>
  )
}
