import { signal } from "@preact/signals"
import { BT, Btn, Div } from "../log/dom.tsx"

const message = signal<{ text: string; undo?: () => void } | null>(null)

export function toast(text: string, undo?: () => void): void {
  const current = { text, undo }
  message.value = current
  setTimeout(() => { if (message.value === current) message.value = null }, undo ? 8000 : 2800)
}

export function ToastHost() {
  const row = message.value
  if (!row) return null
  return <Div class="toast" role="status">{row.text}{row.undo ? <Btn {...BT} data-toast-undo onClick={() => { row.undo?.(); message.value = null }}>Undo</Btn> : null}</Div>
}
