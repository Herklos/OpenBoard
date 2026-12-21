import { useEffect, useRef, useState } from "react"
import { Platform } from "react-native"
import { useInstances } from "../instances/context"
import { MAX_FILE_BYTES, MAX_FILES, attachmentBytesOk, attachmentCountOk, attachmentHint, finishPendingUpload, nextPendingId, type PendingFile } from "./attach-limits"
import { putFile } from "./attach/upload"
import { bindSurfaceFiles } from "./attach/surface"

const WEB = Platform.OS === "web"
const xBtn = (name: string, onClick: () => void) => (
  <button type="button" className="att-x" aria-label={`Remove ${name}`} onClick={onClick}>×</button>
)

export function ComposerFiles({ onChange, onBusy }: { onChange: (files: PendingFile[]) => void; onBusy?: (up: boolean) => void }) {
  const { token } = useInstances()
  const [rows, setRows] = useState<PendingFile[]>([])
  const hostRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => { onChange(rows); onBusy?.(rows.some((row) => row.state === "up")) }, [rows])
  const take = (list: FileList | File[] | null) => {
    const files = list instanceof FileList ? [...list] : [...(list ?? [])]
    if (!files.length) return
    let working = rows.slice()
    const uploads: { file: File; id: string }[] = []
    for (const file of files) {
      if (working.some((row) => row.name === file.name && row.state === "up")) continue
      const mark = (note: string) => { working = working.filter((row) => row.name !== file.name).concat([{ id: nextPendingId(), name: file.name, state: "bad", note, bytes: file.size }]) }
      if (file.size > MAX_FILE_BYTES) { mark("Over 10 MB"); continue }
      if (!attachmentCountOk(working)) { mark("Too many files"); continue }
      if (!attachmentBytesOk(working, file.size)) { mark("Over 25 MB total"); continue }
      const id = nextPendingId()
      working = working.filter((row) => !(row.name === file.name && row.state !== "done")).concat([{ id, name: file.name, state: "up", bytes: file.size }])
      uploads.push({ file, id })
    }
    if (uploads.length) onBusy?.(true)
    setRows(working)
    for (const { file, id } of uploads) {
      putFile(file, token).then((body) => {
        setRows((prev) => finishPendingUpload(prev, id, { state: "done", sha256: body.sha256, bytes: file.size }))
      }).catch(() => {
        setRows((prev) => finishPendingUpload(prev, id, { state: "bad", note: "Upload failed" }))
      })
    }
  }
  useEffect(() => {
    if (!WEB || !hostRef.current) return
    return bindSurfaceFiles(hostRef.current, { readOnly: () => false, onFiles: (files) => take(files) })
  }, [rows, token])
  if (!WEB) return null
  const hint = attachmentHint(rows)
  return (
    <div ref={hostRef} data-drop="Drop to attach">
      <input data-attach type="file" multiple aria-label="Attach a file" disabled={rows.filter((row) => row.state !== "bad").length >= MAX_FILES} ref={(node) => {
        if (!node) return
        const pull = () => { if (!node.files?.length) return; take(node.files); node.value = "" }
        node.addEventListener("change", pull)
        const timer = window.setInterval(pull, 40)
        return () => { node.removeEventListener("change", pull); window.clearInterval(timer) }
      }} />
      {rows.map((row) => (
        <div key={row.id} className="att-i" data-s={row.state === "bad" ? undefined : row.state}>
          <span>{row.note ?? row.name}</span>
          {xBtn(row.name, () => setRows((prev) => prev.filter((item) => item.id !== row.id)))}
        </div>
      ))}
      {hint ? <p id="composer-hint">{hint}</p> : null}
    </div>
  )
}
