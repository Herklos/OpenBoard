import { h, type JSX } from "preact"

type Extra = { [key: `data-${string}`]: unknown }
export const Btn = (p: JSX.ButtonHTMLAttributes<HTMLButtonElement> & Extra) => h("button", p as never)
export const Spn = (p: JSX.HTMLAttributes<HTMLSpanElement> & Extra) => h("span", p as never)
export const Div = (p: JSX.HTMLAttributes<HTMLDivElement> & Extra) => h("div", p as never)
export const BT = { type: "button" as const }
export const AH = { "aria-hidden": "true" as const }
export const GHOST = "btn btn-ghost"
export const ACCENT = "btn btn-accent"
export const SEC = "btn btn-secondary"
