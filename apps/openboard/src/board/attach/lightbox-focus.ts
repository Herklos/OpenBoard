const FOCUSABLE = "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])"

/** Focus the attachment lightbox, trap Tab, restore opener on cleanup. */
export function bindLightboxFocus(onClose: () => void): () => void {
  const root = () => {
    const node = document.querySelector("[aria-label='Attachment preview'][data-lightbox]")
    return node instanceof HTMLElement ? node : null
  }
  const nodes = () => [...(root()?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])]
    .filter((el) => !el.hasAttribute("disabled") && el.getAttribute("aria-hidden") !== "true")
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const focusIn = () => {
    const closeBtn = root()?.querySelector<HTMLElement>("[data-lb-close]")
    ;(closeBtn ?? nodes()[0] ?? root())?.focus()
  }
  const timer = window.setInterval(() => { if (nodes().length || root()) { focusIn(); window.clearInterval(timer) } }, 20)
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" || event.code === "Escape" || event.key === "Esc") {
      event.stopPropagation(); event.preventDefault(); onClose(); return
    }
    if (event.key !== "Tab") return
    const list = nodes()
    if (!list.length) { event.preventDefault(); return }
    const active = document.activeElement
    const index = active instanceof HTMLElement ? list.indexOf(active) : -1
    event.preventDefault()
    event.stopPropagation()
    if (event.shiftKey) (index <= 0 ? list[list.length - 1] : list[index - 1])!.focus()
    else (index < 0 || index >= list.length - 1 ? list[0] : list[index + 1])!.focus()
  }
  const close = () => onClose()
  window.addEventListener("keydown", onKey, true)
  window.addEventListener("ob-close-light", close)
  return () => {
    window.clearInterval(timer)
    window.removeEventListener("keydown", onKey, true)
    window.removeEventListener("ob-close-light", close)
    if (opener?.isConnected) opener.focus()
  }
}
