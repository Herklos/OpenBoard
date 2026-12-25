export function webAttrs(attrs: object): object {
  return attrs
}

type DomNode = {
  classList?: DOMTokenList
  getAttribute?: (name: string) => string | null
  setAttribute?: (name: string, value: string) => void
  removeAttribute?: (name: string) => void
}

export function domClass(name: string) {
  let attached: DomNode | null = null
  const clear = (el: DomNode | null) => {
    if (!el?.classList) return
    const prev = el.getAttribute?.("data-obc") || ""
    if (prev) for (const part of prev.split(" ")) if (part) el.classList.remove(part)
    el.removeAttribute?.("data-obc")
  }
  return (node: unknown) => {
    if (attached && attached !== node) {
      clear(attached)
      attached = null
    }
    const el = node as DomNode | null
    if (!el?.classList) return
    clear(el)
    for (const part of name.split(" ")) if (part) el.classList.add(part)
    el.setAttribute?.("data-obc", name)
    attached = el
  }
}
