import { useEffect, useRef, useState } from "preact/hooks"
import type { ComponentChildren } from "preact"
import { clip, oneLine } from "../../../text.ts"
import { getJson } from "../data.ts"

const FOCUSABLE = "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])"

export function Drawer(props: { title: string; onClose: () => void; children: ComponentChildren }) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const root = ref.current
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const nodes = () => [...(root?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter((node) => !node.hasAttribute("disabled"))
    ;(nodes()[0] ?? root)?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); props.onClose(); return }
      if (event.key !== "Tab") return
      const list = nodes()
      if (!list.length) { event.preventDefault(); return }
      const first = list[0]!
      const last = list[list.length - 1]!
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("keydown", onKey)
      previous?.focus()
    }
  }, [props.title])
  return (
    <div class="drawer-back" onMouseDown={(event) => { if (event.target === event.currentTarget) props.onClose() }}>
      <aside class="drawer" role="dialog" aria-modal="true" aria-label={props.title} tabIndex={-1} ref={ref}>
        {props.children}
      </aside>
    </div>
  )
}

type OpenRecord = { title?: string; status?: string; step?: string; reason?: string | null; body?: string }

export function RecordDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const [record, setRecord] = useState<OpenRecord | null>(null)
  useEffect(() => {
    let stop = false
    void getJson(`/api/record/${encodeURIComponent(id)}`).then((body) => {
      if (!stop) setRecord(body as OpenRecord)
    }).catch(() => { if (!stop) setRecord(null) })
    return () => { stop = true }
  }, [id])
  const summary = record?.body ? clip(oneLine(record.body), 160) : ""
  return (
    <Drawer title={id} onClose={onClose}>
      <p>{record?.title ?? ""}</p>
      <p>State {record?.status ?? ""}</p>
      <p>Step {record?.step ?? ""}</p>
      <p>Reason {record?.reason ?? ""}</p>
      {summary ? <p>{summary}</p> : null}
    </Drawer>
  )
}
