import { useEffect, useRef, useState } from "preact/hooks"
import { IdChip } from "../ui/id-chip.tsx"
import { Div, Spn } from "../log/dom.tsx"

export function ParentPicker(props: { word: string; prefix: string; cards: { id: string; title: string; state?: string }[]; onPick: (id: string) => void; onClose: () => void }) {
  const cards = props.cards.filter((card) => card.id.startsWith(props.prefix))
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const q = query.trim().toLowerCase()
  const items = cards.filter((card) => !q || `${card.id} ${card.title}`.toLowerCase().includes(q))
  const index = Math.min(active, Math.max(items.length - 1, 0))
  useEffect(() => { input.current?.focus() }, [])
  const pick = (id: string) => { props.onPick(id); props.onClose() }
  return (
    <Div class="composer-picker" id="composer-pick">
      <Div class="composer-pick-q">
        <label class="clip" for="composer-pq">Find {/^[aeiou]/i.test(props.word) ? "an" : "a"} {props.word}</label>
        <input
          id="composer-pq"
          ref={input}
          role="combobox"
          aria-expanded="true"
          aria-controls="composer-pl"
          aria-autocomplete="list"
          aria-activedescendant={items.length ? `composer-po-${index}` : undefined}
          placeholder={`Search ${props.word}s by id or title`}
          value={query}
          autocomplete="off"
          onInput={(event) => { setQuery(event.currentTarget.value); setActive(0) }}
          onKeyDown={(event) => {
            if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); props.onClose(); return }
            if (event.key === "ArrowDown") { event.preventDefault(); setActive(Math.min(index + 1, items.length - 1)); return }
            if (event.key === "ArrowUp") { event.preventDefault(); setActive(Math.max(index - 1, 0)); return }
            if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); const row = items[index]; if (row) pick(row.id) }
          }}
        />
      </Div>
      <ul class="composer-pick-list" id="composer-pl" role="listbox" aria-label={`${props.word[0]!.toUpperCase()}${props.word.slice(1)}s`}>
        {items.length ? items.map((card, i) => (
          <li role="option" id={`composer-po-${i}`} aria-selected={i === index ? "true" : "false"} key={card.id} onMouseDown={(event) => { event.preventDefault(); pick(card.id) }}>
            <IdChip id={card.id} />
            <Spn>{card.title}</Spn>
            {card.state ? <Spn class="pill">{card.state}</Spn> : null}
          </li>
        )) : <li role="option" aria-selected="false" aria-disabled="true">No {props.word}s match</li>}
      </ul>
      <p class="composer-pick-foot">↑↓ to move · ↵ to pick · Esc to close</p>
    </Div>
  )
}
