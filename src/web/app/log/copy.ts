import { h, type ComponentChildren } from "preact"
import { toast } from "../ui/toast.tsx"
import { BTN, DIV } from "./tools.ts"

export const el = (tag: string, cls: string, ...kids: ComponentChildren[]) => h(tag, { class: cls }, ...kids)

export function block(label: string, text: string, body?: ComponentChildren, key?: number) {
  const ok = /^(Command|Output|Diff|Input)$/.test(label) ? label + " copied." : "Code copied."
  return h(DIV, { class: "blk", key }, el(DIV, "bh", label, h(BTN, { type: BTN, class: "copy", onClick: () => { void copyText(text, ok) } }, "Copy")), h("pre", { tabIndex: 0 }, body ?? text))
}

export async function copyText(text: string, ok: string): Promise<void> {
  try {
    if (!navigator.clipboard?.writeText) throw 0
    await navigator.clipboard.writeText(text)
    toast(ok)
  } catch {
    toast("Couldn't copy.")
  }
}
