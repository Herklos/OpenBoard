import { panel } from "./data.ts"
import { noteDrawerOpener } from "./ui/drawer.tsx"

export function AskBar() {
  return (
    <button type="button" class="ask-bar" onClick={(event) => { noteDrawerOpener(event.currentTarget); panel.value = "orchestrator" }}>
      <span>Ask the orchestrator…</span>
      <kbd>⌘J</kbd>
    </button>
  )
}
