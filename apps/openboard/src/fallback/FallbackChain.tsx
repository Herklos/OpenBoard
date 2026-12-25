import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react"
import { familyPill, isModelId, otherFamilySuggestions, providerOf, shortModel, unknownModelNote } from "./model"

type Props = {
  label: string; models: string[]; catalog: string[] | null; lead: string
  warnOf?: (model: string) => string; families?: { contains: string; family: string }[]
  fieldId?: string; bind?: (el: HTMLElement | null) => void
  onChange: (next: string[], announce: string, focus: string) => void
}

export function FallbackChain({ label, models, catalog, lead, warnOf, families, fieldId, bind, onChange }: Props) {
  const autoId = useId()
  const inputId = fieldId || autoId
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState("")
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [hint, setHint] = useState<{ err: boolean; text: string } | null>(null)
  const typed = query.trim()
  const pool = catalog ?? []
  const suggestions = pool.filter((m) => !models.includes(m) && m.toLowerCase().includes(typed.toLowerCase()))
  const custom = isModelId(typed) && !pool.includes(typed) && !models.includes(typed) ? typed : null
  const options = [...(custom ? [custom] : []), ...suggestions].slice(0, 8)
  useEffect(() => {
    if (!options.length) { if (active !== -1) setActive(-1); return }
    if (active >= options.length) setActive(options.length - 1)
  }, [active, options.length])
  const add = (raw: string) => {
    const model = raw.trim()
    if (!isModelId(model)) { setHint({ err: true, text: "Use provider/model, e.g. openai/gpt-5." }); return }
    if (models.includes(model)) { setHint({ err: true, text: "Already in this chain." }); return }
    setQuery(""); setOpen(false); setHint(null)
    onChange([...models, model], `Added ${model} at position ${models.length + 1}.`, inputId)
  }
  const move = (index: number, delta: number) => {
    const next = models.slice(), target = index + delta, model = next[index], swap = next[target]
    if (!model || !swap) return
    next[index] = swap; next[target] = model
    const direction = delta < 0 ? "up" : "down", other = delta < 0 ? "down" : "up"
    const ended = target === 0 || target === next.length - 1
    onChange(next, `${model} moved to position ${target + 1} of ${next.length}.`, `Move ${model} ${ended ? other : direction}`)
  }
  const remove = (index: number) => {
    const model = models[index]
    if (!model) return
    const next = models.filter((_, at) => at !== index)
    onChange(next, `Removed ${model}.`, next[index] ? `Remove ${next[index]}` : inputId)
  }
  const chips = otherFamilySuggestions(pool, models, families)
  const onKey = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault(); setOpen(true)
      setActive((value) => {
        if (!options.length) return -1
        if (value < 0) return event.key === "ArrowDown" ? 0 : options.length - 1
        return Math.max(0, Math.min(options.length - 1, value + (event.key === "ArrowDown" ? 1 : -1)))
      })
    }
    if (event.key === "Enter") { event.preventDefault(); add((active >= 0 ? options[active] : undefined) || typed) }
    if (event.key === "Escape") setOpen(false)
  }
  const tool = (aria: string, disabled: boolean, glyph: string, onClick: () => void) => (
    <button type="button" className="btn btn-ghost" aria-label={aria} disabled={disabled} onClick={onClick}><span aria-hidden="true">{glyph}</span></button>
  )
  return (
    <div ref={bind}>
      {models.length ? (
        <ol className="fb-chain" aria-label={label}>
          <li className="fb-row fb-own"><span className="fb-n" aria-hidden="true">0</span><span><b>{lead}</b></span></li>
          {models.map((model, index) => {
            const warn = warnOf?.(model)
            const unknown = catalog && !catalog.includes(model)
            const role = index === 0 ? "Primary" : `Fallback ${index + 1}`
            const menuOpen = menuFor === model
            return (
              <li className="fb-row" key={model} data-model={model}>
                <span className="fb-n" aria-hidden="true">{index + 1}</span>
                <div className="fb-model">
                  <code className="fb-id">{shortModel(model)}</code>
                  <span className="fb-meta">{providerOf(model)} · {role}</span>
                </div>
                <span className="pill pill-neutral fb-family">{familyPill(model, families, "?")}</span>
                <span className="fb-tools fb-tools-inline">
                  {tool(`Move ${model} up`, index === 0, "↑", () => move(index, -1))}
                  {tool(`Move ${model} down`, index === models.length - 1, "↓", () => move(index, 1))}
                  {tool(`Remove ${model}`, false, "×", () => remove(index))}
                </span>
                <span className="fb-tools fb-tools-menu">
                  <button type="button" className="btn btn-ghost fb-more" aria-label={`More actions for ${model}`} aria-expanded={menuOpen ? "true" : "false"} onClick={() => setMenuFor(menuOpen ? null : model)}>⋯</button>
                  {menuOpen ? (
                    <div className="fb-more-pop" role="menu">
                      <button type="button" role="menuitem" className="btn btn-ghost" disabled={index === 0} onClick={() => { move(index, -1); setMenuFor(null) }}>Move up</button>
                      <button type="button" role="menuitem" className="btn btn-ghost" disabled={index === models.length - 1} onClick={() => { move(index, 1); setMenuFor(null) }}>Move down</button>
                      <button type="button" role="menuitem" className="btn btn-ghost" onClick={() => { remove(index); setMenuFor(null) }}>Remove</button>
                    </div>
                  ) : null}
                </span>
                {warn ? <span className="fb-flag">{warn}</span> : unknown ? <span className="fb-flag">{unknownModelNote}</span> : null}
              </li>
            )
          })}
        </ol>
      ) : (
        <div className="fb-empty">
          <p>No fallback models.</p>
          {chips.length ? <div className="fb-sugg"><span className="meta">Other families:</span>{chips.map((m) => <button key={m} type="button" className="fb-chip" aria-label={`Add ${m}`} onClick={() => add(m)}>{m}</button>)}</div> : null}
        </div>
      )}
      <div className="fb-add">
        <label className="vh" htmlFor={inputId}>Add model</label>
        <input
          ref={inputRef} className="sw-input" id={inputId} name="add-model"
          {...(label === "Default fallback chain" ? { "data-fallback-add": true } : {})}
          role="combobox" aria-expanded={open && options.length > 0 ? "true" : "false"} aria-controls={listId}
          aria-autocomplete="list" aria-activedescendant={open && active >= 0 && options[active] ? `${listId}-${active}` : undefined}
          autoComplete="off" spellCheck={false} placeholder="provider/model"
          value={query} aria-invalid={hint?.err ? "true" : undefined}
          onChange={(e) => { setQuery(e.currentTarget.value); setOpen(true); setHint(null); setActive(-1) }}
          onFocus={() => setOpen(true)} onKeyDown={onKey}
        />
        <button type="button" className="btn btn-secondary" data-fallback-add-btn="" onClick={() => { const cur = (inputRef.current?.value ?? query).trim(); add((active >= 0 ? options[active] : undefined) || cur) }}>Add</button>
        {open && options.length ? (
          <div className="fb-pop" role="listbox" id={listId} aria-label="Models">
            {options.map((model, index) => (
              <div key={model} role="option" id={`${listId}-${index}`} className="sw-opt" aria-selected={index === active ? "true" : "false"} onMouseDown={(e) => { e.preventDefault(); add(model) }}>
                <span className="sw-id"><span className="p">{providerOf(model)}/</span>{shortModel(model)}</span>
                <span className="pill pill-neutral">{familyPill(model, families, "?")}</span>
                {model === custom ? <span className="sw-why warn">{unknownModelNote}</span> : null}
              </div>
            ))}
          </div>
        ) : null}
      </div>
      {hint ? <p className={hint.err ? "fb-hint err" : "fb-hint"}>{hint.text}</p> : null}
    </div>
  )
}
