import { signal } from "@preact/signals"

const message = signal<{ text: string; undo?: () => void } | null>(null)

export function toast(text: string, undo?: () => void): void {
  const current = { text, undo }
  message.value = current
  setTimeout(() => { if (message.value === current) message.value = null }, undo ? 8000 : 2800)
}

export function ToastHost() {
  const row = message.value
  if (!row) return null
  return <div class="toast" role="status">{row.text}{row.undo ? <button type="button" data-toast-undo onClick={() => { row.undo?.(); message.value = null }}>Undo</button> : null}</div>
}
