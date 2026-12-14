type Attribute = string | number | boolean | null | undefined
type Child = Node | string | number | null | undefined
type Tag = keyof HTMLElementTagNameMap

const tags = new Set("a article button code details dialog div form h1 h2 h3 h4 header li ol p section span strong summary textarea time ul".split(" "))
const attributes = /^(?:id|class|type|role|title|href|rows|maxlength|disabled|hidden|autofocus|tabindex|datetime|aria-(?:label|labelledby|live|busy|haspopup|controls)|data-[a-z][a-z0-9-]*)$/

export function h<K extends Tag>(tag: K, attrs: Record<string, Attribute> | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  if (!tags.has(tag)) throw new TypeError("Unsupported element")
  const element = document.createElement(tag)
  for (const [name, value] of Object.entries(attrs ?? {})) {
    if (!attributes.test(name) || (name === "href" && !String(value).startsWith("#"))) {
      throw new TypeError("Unsupported attribute")
    }
    if (value != null && value !== false) element.setAttribute(name, value === true ? "" : String(value))
  }
  for (const child of children) {
    if (child != null) element.append(typeof child === "object" ? child : document.createTextNode(String(child)))
  }
  return element
}

export function button(label: string, attrs: Record<string, Attribute>, click?: (event: MouseEvent) => void): HTMLButtonElement {
  const element = h("button", { type: "button", ...attrs }, label)
  if (click) element.addEventListener("click", click)
  return element
}
