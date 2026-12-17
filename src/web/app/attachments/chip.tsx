import { Fragment, h } from "preact"
import { useRef } from "preact/hooks"
import { Bot, CircleAlert, FileText, X } from "lucide-preact"
import type { LucideIcon } from "lucide-preact"
import { formatBytes, type AttachItem } from "./state.ts"
import { authed } from "./upload.ts"

const icon = (Icon: LucideIcon) => h(Icon, { size: 14, "aria-hidden": true })

export function RemoveButton(props: { name: string; onClick: () => void }) {
  return h("button", { type: "button", class: "att-x", "aria-label": `Remove ${props.name}`, onClick: props.onClick }, icon(X))
}

export function FileButton(props: { label: string; disabled: boolean; describedBy: string; icon: LucideIcon; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null)
  return h(Fragment, null,
    h("button", { type: "button", class: "chip", "data-attach-open": true, "aria-disabled": props.disabled ? "true" : undefined, "aria-describedby": props.describedBy, onClick: () => { if (!props.disabled) input.current?.click() } }, icon(props.icon), props.label),
    h("input", { ref: input, "data-attach": true, type: "file", multiple: true, hidden: true, tabIndex: -1, "aria-hidden": true, onChange: (event: Event) => {
      const target = event.currentTarget as HTMLInputElement
      const list = [...(target.files ?? [])]
      target.value = ""
      props.onFiles(list)
      ;(target.previousElementSibling as HTMLButtonElement | null)?.focus()
    } }))
}

export async function saveAttachment(sha: string, name: string): Promise<void> {
  const res = await authed(`/api/attachment/${sha}`)
  if (!res.ok) return
  const link = document.createElement("a")
  link.href = URL.createObjectURL(await res.blob())
  link.download = name
  link.click()
}

export function AttachChip(props: { item: AttachItem; readOnly?: boolean; noRemove?: boolean; list?: boolean; describedBy?: string; author?: string; sessionText?: string; onRemove: (key: string) => void; onRetry?: (key: string) => void; onOpen?: (key: string) => void }) {
  const item = props.item
  const open = !!(props.onOpen && item.s === "done")
  const lead = item.preview && item.s !== "err" ? h("img", { src: item.preview, alt: "" }) : icon(item.s === "err" ? CircleAlert : FileText)
  const size = item.s === "err" ? item.err : item.s === "up"
    ? h("span", { role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": item.p, "aria-label": `Uploading ${item.name}` }, `${item.p}%`)
    : formatBytes(item.size)
  const who = props.author ? h("span", { class: "att-who" }, props.author === "you" ? "you" : [h(Bot, { size: 12, "aria-hidden": true }), props.author]) : null
  const body = [lead, open ? h("span", { class: "clip" }, "Download ") : null, h("span", { class: "att-n", dir: "auto" }, item.name), open ? h("span", { class: "clip" }, ", ") : null, h("span", { class: "att-z" }, size, who ? [" · ", who] : null), props.sessionText ? h("span", { class: "clip" }, props.sessionText) : null]
  const link = { class: "att-l", href: "#", download: item.name, ...(props.describedBy ? { "aria-describedby": props.describedBy } : {}), onClick: (event: Event) => { event.preventDefault(); props.onOpen?.(item.key) } }
  return h("span", { class: "chip att-i", "data-s": item.s, style: `--p:${item.p}%`, role: props.list ? "listitem" : undefined },
    open ? h("a", link, body) : h("span", { class: "att-l" }, body),
    item.s === "err" && item.retry && !props.readOnly ? h("button", { type: "button", class: "linkish", "aria-label": `Retry ${item.name}`, onClick: () => props.onRetry?.(item.key) }, "Retry") : null,
    props.readOnly || props.noRemove ? null : h(RemoveButton, { name: item.name, onClick: () => props.onRemove(item.key) }))
}
