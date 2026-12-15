import { signal } from "@preact/signals"

const message = signal("")

export function toast(text: string): void {
  message.value = text
  const current = text
  setTimeout(() => { if (message.value === current) message.value = "" }, 2800)
}

export function ToastHost() {
  if (!message.value) return null
  return <div class="toast" role="status">{message.value}</div>
}
