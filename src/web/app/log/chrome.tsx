import { h, type ComponentChildren } from "preact"

export const logChrome = (onClose: () => void, body: ComponentChildren) => [
  h("div", { class: "drawer-head" }, h("button", { type: "button", class: "btn btn-ghost btn-icon", "aria-label": "Close", onClick: onClose }, "×")),
  h("div", { class: "drawer-body" }, body),
]

export const logFail = (retry: () => void) => h("p", { class: "callout callout-danger" }, "Couldn't load this log. The board server didn't answer.", " ", h("button", { type: "button", class: "btn btn-secondary", onClick: retry }, "Retry"))
