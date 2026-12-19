import { panel } from "./data.ts"
import { noteDrawerOpener } from "./ui/drawer.tsx"
import { BT, Btn, Spn } from "./log/dom.tsx"

export function AskBar() {
  return (
    <Btn {...BT} class="ask-bar" onClick={(event) => { noteDrawerOpener(event.currentTarget); panel.value = "orchestrator" }}>
      <Spn>Ask the orchestrator…</Spn>
      <kbd>⌘J</kbd>
    </Btn>
  )
}
