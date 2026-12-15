import type { ComponentChildren } from "preact"

export function Card({ children }: { children: ComponentChildren }) {
  return <section class="card">{children}</section>
}
