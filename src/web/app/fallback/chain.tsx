import { useEffect, useId, useRef, useState } from "preact/hooks"
import { familyPill, otherFamilySuggestions, providerOf, shortModel, unknownModelNote } from "./model.ts"
import { AH, BT, Btn, Div, GHOST, SEC, Spn } from "../log/dom.tsx"

const MODEL_ID = /^[^/\s]+\/\S+$/

type Props = {
  label: string
  models: string[]
  catalog: string[] | null
  lead: string
  warnOf?: (model: string) => string
  families?: { contains: string; family: string }[]
  fieldId?: string
  bind?: (el: HTMLElement | null) => void
  onChange: (next: string[], announce: string, focus: string) => void
}

function chainTool(label: string, disabled: boolean, path: string, onClick: () => void) {
  return <Btn {...BT} class={GHOST} aria-label={label} disabled={disabled} onClick={onClick}><svg viewBox="0 0 16 16" {...AH}><path d={path} fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" /></svg></Btn>
}

export function FallbackChain({ label, models, catalog, lead, warnOf, families, fieldId, bind, onChange }: Props) {
  const autoId = useId()
  const inputId = fieldId || autoId
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState("")
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [hint, setHint] = useState<{ err: boolean; text: string } | null>(null)
  const typed = query.trim()
  const pool = catalog ?? []
  const suggestions = pool.filter((model) => !models.includes(model) && model.toLowerCase().includes(typed.toLowerCase()))
  const custom = MODEL_ID.test(typed) && !pool.includes(typed) && !models.includes(typed) ? typed : null
  const options = [...(custom ? [custom] : []), ...suggestions].slice(0, 8)
  useEffect(() => {
    if (!options.length) { if (active !== -1) setActive(-1); return }
    if (active >= options.length) setActive(options.length - 1)
  }, [active, options.length])
  const add = (raw: string) => {
    const model = raw.trim()
    if (!MODEL_ID.test(model)) { setHint({ err: true, text: "Use provider/model, e.g. openai/gpt-5." }); return }
    if (models.includes(model)) { setHint({ err: true, text: "Already in this chain." }); return }
    setQuery("")
    setOpen(false)
    setHint(null)
    onChange([...models, model], `Added ${model} at position ${models.length + 1}.`, inputId)
  }
  const move = (index: number, delta: number) => {
    const next = models.slice()
    const target = index + delta
    const model = next[index]
    const swap = next[target]
    if (!model || !swap) return
    next[index] = swap
    next[target] = model
    const direction = delta < 0 ? "up" : "down"
    const other = delta < 0 ? "down" : "up"
    const ended = target === 0 || target === next.length - 1
    onChange(next, `${model} moved to position ${target + 1} of ${next.length}.`, `Move ${model} ${ended ? other : direction}`)
  }
  const remove = (index: number) => {
    const model = models[index]
    if (!model) return
    const next = models.filter((_, at) => at !== index)
    const focus = next[index] ? `Remove ${next[index]}` : inputId
    onChange(next, `Removed ${model}.`, focus)
  }
  const chips = otherFamilySuggestions(pool, models, families)
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      setOpen(true)
      setActive((value) => {
        if (!options.length) return -1
        if (value < 0) return event.key === "ArrowDown" ? 0 : options.length - 1
        const step = event.key === "ArrowDown" ? 1 : -1
        return Math.max(0, Math.min(options.length - 1, value + step))
      })
    }
    if (event.key === "Enter") {
      event.preventDefault()
      const picked = active >= 0 ? options[active] : undefined
      add(picked || typed)
    }
    if (event.key === "Escape") setOpen(false)
  }
  return (
    <div ref={bind}>
      {models.length ? (
        <ol class="fb-chain" aria-label={label}>
          <li class="fb-row fb-own"><Spn class="fb-n" {...AH}>0</Spn><Spn><b>{lead}</b></Spn></li>
          {models.map((model, index) => {
            const warn = warnOf?.(model)
            const unknown = catalog && !catalog.includes(model)
            return (
              <li class="fb-row" key={model} data-model={model}>
                <Spn class="fb-n" {...AH}>{index + 1}</Spn>
                <code class="fb-id"><Spn class="p">{providerOf(model)}/</Spn>{shortModel(model)}</code>
                <Spn class="pill pill-neutral">{familyPill(model, families, "?")}</Spn>
                <Spn class="fb-tools">
                  {chainTool(`Move ${model} up`, index === 0, "M4 10 8 6l4 4", () => move(index, -1))}
                  {chainTool(`Move ${model} down`, index === models.length - 1, "M4 6l4 4 4-4", () => move(index, 1))}
                  {chainTool(`Remove ${model}`, false, "M4.5 4.5l7 7m0-7-7 7", () => remove(index))}
                </Spn>
                {warn ? <Spn class="fb-flag">{warn}</Spn> : unknown ? <Spn class="fb-flag">{unknownModelNote}</Spn> : null}
              </li>
            )
          })}
        </ol>
      ) : (
        <Div class="fb-empty">
          <p>No fallback models. A role that hits quota or an outage stops until you resume it.</p>
          {chips.length ? <Div class="fb-sugg"><Spn class="meta">From other families:</Spn>{chips.map((model) => <Btn {...BT} class="fb-chip" aria-label={`Add ${model}`} onClick={() => add(model)}>{model}</Btn>)}</Div> : null}
        </Div>
      )}
      <Div class="fb-add">
        <label class="vh" for={inputId}>Add model</label>
        <input
          ref={inputRef}
          class="sw-input"
          id={inputId}
          name="add-model"
          data-fallback-add={label === "Default fallback chain" ? true : undefined}
          role="combobox"
          aria-expanded={open && options.length > 0 ? "true" : "false"}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && active >= 0 && options[active] ? `${listId}-${active}` : undefined}
          autocomplete="off"
          spellcheck={false}
          placeholder="Add model: filter, or type provider/model"
          value={query}
          aria-invalid={hint?.err ? "true" : undefined}
          onInput={(event) => { setQuery((event.currentTarget as HTMLInputElement).value); setOpen(true); setHint(null); setActive(-1) }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKey}
        />
        <Btn {...BT} class={SEC} data-fallback-add-btn onClick={() => { const cur = (inputRef.current?.value ?? query).trim(); const picked = active >= 0 ? options[active] : undefined; add(picked || cur) }}>Add</Btn>
        {open && options.length ? (
          <Div class="fb-pop" role="listbox" id={listId} aria-label="Models">
            {options.map((model, index) => (
              <Div role="option" id={`${listId}-${index}`} class="sw-opt" aria-selected={index === active ? "true" : "false"} onMouseDown={(event) => { event.preventDefault(); add(model) }}>
                <Spn class="sw-id"><Spn class="p">{providerOf(model)}/</Spn>{shortModel(model)}</Spn>
                <Spn class="pill pill-neutral">{familyPill(model, families, "?")}</Spn>
                {model === custom ? <Spn class="sw-why warn">{unknownModelNote}</Spn> : null}
              </Div>
            ))}
          </Div>
        ) : null}
      </Div>
      {hint ? <p class={hint.err ? "fb-hint err" : "fb-hint"}>{hint.text}</p> : null}
    </div>
  )
}
