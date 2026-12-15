import { useEffect, useRef, useState } from "preact/hooks"
import type { ComponentChildren } from "preact"
import { clip, oneLine } from "../../../text.ts"
import { getJson } from "../data.ts"

export function Drawer(props: { title: string; onClose: () => void; children: ComponentChildren }) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") props.onClose() }
    document.addEventListener("keydown", onKey)
    ref.current?.focus()
    return () => document.removeEventListener("keydown", onKey)
  }, [])
  return (
    <div class="drawer-back" onMouseDown={(event) => { if (event.target === event.currentTarget) props.onClose() }}>
      <aside class="drawer" role="dialog" aria-modal="true" aria-label={props.title} tabIndex={-1} ref={ref}>
        <h2>{props.title}</h2>
        {props.children}
        <button type="button" class="btn btn-ghost" onClick={props.onClose}>Close</button>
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
