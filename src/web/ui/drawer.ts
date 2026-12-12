import { closeLabel } from "../text.ts"
import { button, h } from "./dom.ts"

export function drawer(id: string, title: string, opener: HTMLElement, body: HTMLElement): HTMLDialogElement {
  const close = button(closeLabel, { autofocus: true, class: "ghost" }, () => dialog.close())
  const dialog = h("dialog", { id, class: "ui-drawer", "aria-labelledby": `${id}-title` },
    h("header", { class: "section-head" }, h("h2", { id: `${id}-title` }, title), close), body)
  dialog.addEventListener("close", () => {
    dialog.remove()
    opener.focus()
  })
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return
    const box = dialog.getBoundingClientRect()
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close()
  })
  dialog.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return
    const buttons = [...dialog.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")]
    const edge = event.shiftKey ? buttons.at(-1) : buttons[0]
    const from = event.shiftKey ? buttons[0] : buttons.at(-1)
    if (document.activeElement === from) {
      event.preventDefault()
      edge?.focus()
    }
  })
  document.body.append(dialog)
  dialog.showModal()
  return dialog
}
