import { useEffect, useRef, useState } from "react"
import { Platform } from "react-native"
import { useInstances } from "../instances/context"
import { useTheme } from "../theme"

const MAX = 10 * 1024 * 1024
const IMAGE = /^image\/(png|jpeg|gif|webp)$/
type FileRow = { sha256: string; name: string; type?: string; bytes?: number }
type Pending = { name: string; state: "up" | "done" | "bad"; sha256?: string; note?: string }

function putFile(file: File, token: string): Promise<{ sha256?: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("PUT", "/api/attachment")
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`)
    xhr.setRequestHeader("X-Filename", file.name)
    xhr.onload = () => {
      try { resolve(JSON.parse(xhr.responseText) as { sha256?: string }) } catch { reject(new Error("upload")) }
    }
    xhr.onerror = () => reject(new Error("upload"))
    xhr.send(file)
  })
}

function isShot(file: { type?: string; name: string }): boolean {
  return IMAGE.test(file.type || "") || /\.(png|jpe?g|gif|webp|heic|heif)$/i.test(file.name)
}

export function ComposerFiles({ onChange, onBusy }: { onChange: (files: { sha256: string; name: string }[]) => void; onBusy?: (up: boolean) => void }) {
  const { token } = useInstances()
  const [rows, setRows] = useState<Pending[]>([])
  const taken = useRef("")
  useEffect(() => {
    onChange(rows.filter((row) => row.state === "done" && row.sha256).map((row) => ({ sha256: row.sha256!, name: row.name })))
    onBusy?.(rows.some((row) => row.state === "up"))
  }, [rows])
  if (Platform.OS !== "web") return null
  const take = (list: FileList | null) => {
    const file = list?.[0]
    if (!file || taken.current === file.name) return
    taken.current = file.name
    if (file.size > MAX) {
      setRows((prev) => prev.concat([{ name: file.name, state: "bad", note: "Over 10 MB" }]))
      return
    }
    onBusy?.(true)
    setRows((prev) => prev.concat([{ name: file.name, state: "up" }]))
    putFile(file, token).then((body) => {
      setRows((prev) => prev.map((row) => row.name === file.name && row.state === "up" ? { ...row, state: "done", sha256: body.sha256 } : row))
    }).catch(() => setRows((prev) => prev.filter((row) => !(row.name === file.name && row.state === "up"))))
  }
  const bad = rows.some((row) => row.state === "bad")
  return (
    <div>
      <input data-attach type="file" aria-label="Attach a file" ref={(node) => {
        if (!node) return
        const pull = () => { if (!node.files?.length) return; take(node.files); node.value = "" }
        node.addEventListener("change", pull)
        const timer = window.setInterval(pull, 40)
        return () => { node.removeEventListener("change", pull); window.clearInterval(timer) }
      }} />
      {rows.map((row) => (
        <div key={`${row.state}:${row.name}`} className="att-i" data-s={row.state === "bad" ? undefined : row.state}>
          <span>{row.note ?? row.name}</span>
          <button type="button" className="att-x" aria-label={`Remove ${row.name}`} onClick={() => setRows((prev) => prev.filter((item) => item !== row))}>×</button>
        </div>
      ))}
      {bad ? <p id="composer-hint">That file is over 10 MB and won't be attached.</p> : null}
    </div>
  )
}

export function AttachmentList({ id, files }: { id: string; files: FileRow[] }) {
  const { client, token } = useInstances()
  const { theme } = useTheme()
  const [gone, setGone] = useState<string | null>(null)
  const [timer, setTimer] = useState<ReturnType<typeof setTimeout> | null>(null)
  const [light, setLight] = useState<number | null>(null)
  const [added, setAdded] = useState<FileRow[]>([])
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const undoRef = useRef<() => void>(() => {})
  const rows = [...files, ...added].filter((file) => file.sha256 !== gone)
  const shots = rows.filter((file) => isShot(file))
  const others = rows.filter((file) => !isShot(file))
  const ink = { color: theme.colors.ink, background: "transparent", border: "none", font: "inherit" }
  useEffect(() => {
    if (Platform.OS !== "web" || light === null) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" && event.code !== "Escape" && event.key !== "Esc") return
      event.stopPropagation()
      event.preventDefault()
      setLight(null)
    }
    const close = () => setLight(null)
    window.addEventListener("keydown", onKey, true)
    window.addEventListener("ob-close-light", close)
    return () => { window.removeEventListener("keydown", onKey, true); window.removeEventListener("ob-close-light", close) }
  }, [light])
  useEffect(() => {
    if (Platform.OS !== "web") return
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null
      const button = target?.closest("[data-toast-undo]")
      if (!button || !button.closest("[aria-label='Attachments']")) return
      undoRef.current()
    }
    document.addEventListener("click", onClick, true)
    return () => document.removeEventListener("click", onClick, true)
  }, [])
  if (Platform.OS !== "web") return null
  const undo = () => {
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = null
    setTimer(null)
    setGone(null)
  }
  undoRef.current = undo
  const remove = (sha: string) => {
    setGone(sha)
    if (timerRef.current) clearTimeout(timerRef.current)
    const handle = setTimeout(() => {
      timerRef.current = null
      void client.postAction({ action: "detach", id, sha256: sha })
      setTimer(null)
    }, 8000)
    timerRef.current = handle
    setTimer(handle)
  }
  const onKey = (event: { key: string; ctrlKey?: boolean; metaKey?: boolean; preventDefault: () => void }) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && gone) { event.preventDefault(); undo() }
  }
  return (
    <div aria-label="Attachments" tabIndex={0} onKeyDown={onKey} style={ink}>
      <div style={ink}>Attachments</div>
      {shots.map((file) => {
        const index = shots.indexOf(file)
        return (
          <div key={file.sha256} className="att-c" style={ink}>
            <button type="button" className="att-th" style={ink} onClick={() => setLight(index)}>{file.name}</button>
            <button type="button" className="att-x" aria-label={`Remove ${file.name}`} style={ink} onClick={() => remove(file.sha256)}>×</button>
          </div>
        )
      })}
      {others.map((file) => (
        <div key={file.sha256} className="att-i" style={ink}>
          <span style={ink}>{file.name}</span>
          <button type="button" className="att-x" aria-label={`Remove ${file.name}`} style={ink} onClick={() => remove(file.sha256)}>×</button>
        </div>
      ))}
      <input data-attach type="file" aria-label="Add attachment" onChange={(event) => {
        const file = event.target.files?.[0]
        event.target.value = ""
        if (!file || file.size > MAX) return
        putFile(file, token).then((body) => {
          if (!body.sha256) return
          setAdded((prev) => prev.concat([{ sha256: body.sha256!, name: file.name, type: file.type, bytes: file.size }]))
          void client.postAction({ action: "attach", id, files: [{ sha256: body.sha256, name: file.name }] })
        }).catch(() => {})
      }} />
      {timer && gone ? <button type="button" data-toast-undo onClick={undo} ref={(node) => { if (node) node.onclick = () => undo() }}>Undo</button> : null}
      {light !== null && shots[light] ? (
        <div>
          <span>{`${light + 1} of ${shots.length}`}</span>
          <button type="button" data-lb-next onClick={() => setLight((light + 1) % shots.length)}>Next</button>
        </div>
      ) : null}
    </div>
  )
}
