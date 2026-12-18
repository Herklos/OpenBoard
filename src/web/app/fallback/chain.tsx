import { useEffect, useId, useRef, useState } from "preact/hooks"
import { familyPill, providerOf, shortModel } from "./model.ts"

const MODEL_ID = /^[^/\s]+\/\S+$/

type Props = {
  label: string
  models: string[]
  catalog: string[] | null
  lead: string
  warnOf?: (model: string) => string
  families?: { contains: string; family: string }[]
  onChange: (next: string[], announce: string, focus: string) => void
}

export function FallbackChain({ label, models, catalog, lead, warnOf, families, onChange }: Props) {
  const inputId = useId()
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
  const seen = new Set<string>()
  const chips: string[] = []
  for (const model of pool) {
    const family = providerOf(model)
    if (seen.has(family) || models.includes(model)) continue
    seen.add(family)
    chips.push(model)
    if (chips.length === 3) break
  }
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
    <div>
      {models.length ? (
        <ol class="fb-chain" aria-label={label}>
          <li class="fb-row fb-own"><span class="fb-n" aria-hidden="true">0</span><span><b>{lead}</b></span></li>
          {models.map((model, index) => {
            const warn = warnOf?.(model)
            const unknown = catalog && !catalog.includes(model)
            return (
              <li class="fb-row" key={model} data-model={model}>
                <span class="fb-n" aria-hidden="true">{index + 1}</span>
                <code class="fb-id"><span class="p">{providerOf(model)}/</span>{shortModel(model)}</code>
                <span class="pill pill-neutral">{familyPill(model, families, "?")}</span>
                <span class="fb-tools">
                  <button type="button" class="btn btn-ghost" aria-label={`Move ${model} up`} disabled={index === 0} onClick={() => move(index, -1)}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 10 8 6l4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg></button>
                  <button type="button" class="btn btn-ghost" aria-label={`Move ${model} down`} disabled={index === models.length - 1} onClick={() => move(index, 1)}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg></button>
                  <button type="button" class="btn btn-ghost" aria-label={`Remove ${model}`} onClick={() => remove(index)}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7m0-7-7 7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" /></svg></button>
                </span>
                {warn ? <span class="fb-flag">{warn}</span> : unknown ? <span class="fb-flag">Not in opencode models: it may fail with model_unavailable.</span> : null}
              </li>
            )
          })}
        </ol>
      ) : (
        <div class="fb-empty">
          <p>No fallback models. A role that hits quota or an outage stops until you resume it.</p>
          {chips.length ? <div class="fb-sugg"><span class="meta">From other families:</span>{chips.map((model) => <button type="button" class="fb-chip" aria-label={`Add ${model}`} onClick={() => add(model)}>{model}</button>)}</div> : null}
        </div>
      )}
      <div class="fb-add">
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
        <button type="button" class="btn btn-secondary" data-fallback-add-btn onClick={() => { const cur = (inputRef.current?.value ?? query).trim(); const picked = active >= 0 ? options[active] : undefined; add(picked || cur) }}>Add</button>
        {open && options.length ? (
          <div class="fb-pop" role="listbox" id={listId} aria-label="Models">
            {options.map((model, index) => (
              <div role="option" id={`${listId}-${index}`} class="sw-opt" aria-selected={index === active ? "true" : "false"} onMouseDown={(event) => { event.preventDefault(); add(model) }}>
                <span class="sw-id"><span class="p">{providerOf(model)}/</span>{shortModel(model)}</span>
                <span class="pill pill-neutral">{familyPill(model, families, "?")}</span>
                {model === custom ? <span class="sw-why warn">Not in opencode models: it may fail with model_unavailable.</span> : null}
              </div>
            ))}
          </div>
        ) : null}
      </div>
      {hint ? <p class={hint.err ? "fb-hint err" : "fb-hint"}>{hint.text}</p> : null}
    </div>
  )
}
