import { CircleAlert, File, FileText, Image as ImageIcon, X } from "lucide-preact"
import type { AttachItem } from "./state.ts"
import { formatBytes } from "./state.ts"
import { retainBlob } from "./upload.ts"

export const IMAGE = /^image\/(png|jpeg|gif|webp)$/

function iconFor(item: AttachItem) {
  if (item.s === "err") return CircleAlert
  if (IMAGE.test(item.type)) return ImageIcon
  if (/pdf|text|json|markdown|csv/.test(item.type) || /\.(md|txt|log|csv|json|pdf)$/i.test(item.name)) return FileText
  return File
}

export async function saveAttachment(sha: string, name: string): Promise<void> {
  const url = await retainBlob(sha)
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
}

export function AttachChip(props: { item: AttachItem; readOnly?: boolean; list?: boolean; href?: string; onRemove: (key: string) => void; onRetry?: (key: string) => void; onOpen?: (key: string) => void }) {
  const item = props.item
  const Icon = iconFor(item)
  const lead = item.preview && item.s !== "err"
    ? <img src={item.preview} alt="" />
    : <Icon size={14} aria-hidden="true" />
  const size = item.s === "err"
    ? item.err
    : item.s === "up"
      ? <span role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={item.p} aria-label={`Uploading ${item.name}`}>{item.p}%</span>
      : formatBytes(item.size)
  const body = (download: boolean) => <>{lead}{download ? <span class="clip">Download </span> : null}<span class="att-n">{item.name}</span><span class="att-z">{download ? `, ${formatBytes(item.size)}` : size}</span></>
  const open = props.onOpen && item.s === "done"
    ? <a class="att-l" href={props.href || "#"} download={item.name} aria-label={`Download ${item.name}, ${formatBytes(item.size)}`} onClick={(event) => { event.preventDefault(); props.onOpen?.(item.key) }}>{body(true)}</a>
    : <span class="att-l">{body(false)}</span>
  return (
    <span class="chip att-i" data-s={item.s} style={`--p:${item.p}%`} role={props.list ? "listitem" : undefined}>
      {open}
      {item.s === "err" && item.retry && !props.readOnly ? <button type="button" class="link" aria-label={`Retry ${item.name}`} onClick={() => props.onRetry?.(item.key)}>Retry</button> : null}
      {props.readOnly ? null : <button type="button" class="att-x" aria-label={`Remove ${item.name}`} onClick={() => props.onRemove(item.key)}><X size={14} aria-hidden="true" /></button>}
    </span>
  )
}
