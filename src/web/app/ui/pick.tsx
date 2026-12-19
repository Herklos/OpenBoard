import { useEffect, useRef, useState } from "preact/hooks"

export type PickOption = { id: string; label: string; meta?: string; draft?: boolean; progress?: number }

export function PickList(props: {
  name: string
  search?: string
  options: PickOption[]
  draft: string[]
  toggle?: { label: string; on: boolean }
  onToggle?: (on: boolean) => void
  onDraft: (ids: string[]) => void
  onApply: (ids: string[], toggle: boolean) => void
  onClear: () => void
}) {
  const [q, setQ] = useState("")
  const root = useRef<HTMLDivElement>(null)
  const needle = q.trim().toLowerCase()
  const shown = props.options.filter((option) => !needle || option.label.toLowerCase().includes(needle) || option.id.toLowerCase().includes(needle))
  const flip = (id: string) => props.onDraft(props.draft.includes(id) ? props.draft.filter((item) => item !== id) : [...props.draft, id])
  const apply = () => {
    const ids = [...(root.current?.querySelectorAll<HTMLInputElement>("[data-option] input") ?? [])].filter((input) => input.checked).map((input) => input.closest("[data-option]")?.getAttribute("data-option") ?? "").filter(Boolean)
    props.onApply(ids, root.current?.querySelector<HTMLInputElement>("[data-toggle]")?.checked ?? false)
  }
  return (
    <div class="pick-list" data-menu={props.name} ref={root}>
      {props.search ? <input class="search" placeholder={props.search} value={q} onInput={(event) => setQ((event.currentTarget as HTMLInputElement).value)} /> : null}
      {props.toggle ? <label class="pick-row"><input type="checkbox" data-toggle checked={props.toggle.on} onChange={(event) => props.onToggle?.((event.currentTarget as HTMLInputElement).checked)} /><span>{props.toggle.label}</span></label> : null}
      <div class="pick-options">
        {shown.map((option) => (
          <label class="pick-row" key={option.id} data-option={option.id}>
            <input type="checkbox" checked={props.draft.includes(option.id)} onChange={() => flip(option.id)} />
            <span class="pick-label">{option.label}</span>
            {option.draft ? <span class="pill pill-neutral">Draft</span> : option.meta ? <span class="pick-meta">{option.meta}{typeof option.progress === "number" ? <span class="progress" aria-hidden="true"><span style={{ width: `${Math.round(option.progress * 100)}%` }} /></span> : null}</span> : null}
          </label>
        ))}
      </div>
      <div class="pick-actions">
        <button type="button" class="btn btn-ghost" onClick={props.onClear}>Clear</button>
        <button type="button" class="btn btn-accent" data-apply onClick={apply}>Apply</button>
      </div>
    </div>
  )
}

export function PickMenu(props: {
  name: string
  label: string
  search?: string
  options: PickOption[]
  value: string[]
  toggle?: { label: string; on: boolean }
  open: boolean
  onOpen: () => void
  onClose: () => void
  onApply: (value: string[], toggleOn: boolean) => void
}) {
  const [draft, setDraft] = useState(props.value)
  const [toggleOn, setToggleOn] = useState(props.toggle?.on ?? false)
  useEffect(() => {
    if (!props.open) return
    setDraft(props.value)
    setToggleOn(props.toggle?.on ?? false)
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      props.onClose()
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [props.open])
  return (
    <div class="pick">
      <button type="button" class="board-filter" data-filter={props.name} aria-expanded={props.open ? "true" : "false"} aria-haspopup="dialog" onClick={() => props.open ? props.onClose() : props.onOpen()}>{props.label}</button>
      {props.open ? (
        <div class="pick-menu" role="dialog" aria-label={props.label}>
          <PickList name={props.name} search={props.search} options={props.options} draft={draft} toggle={props.toggle ? { label: props.toggle.label, on: toggleOn } : undefined} onToggle={setToggleOn} onDraft={setDraft} onClear={() => { setDraft([]); setToggleOn(false) }} onApply={props.onApply} />
        </div>
      ) : null}
    </div>
  )
}
