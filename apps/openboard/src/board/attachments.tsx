import { useEffect, useRef, useState } from "react"
import { Platform } from "react-native"
import { useInstances } from "../instances/context"
import { useShellMeta } from "../components/shell/shell-meta"
import { useTheme } from "../theme"
import { actionErrorMessage } from "./card-model"

const MAX = 10 * 1024 * 1024
const IMAGE = /^image\/(png|jpeg|gif|webp)$/
type FileRow = { sha256: string; name: string; type?: string; bytes?: number }
type Pending = { name: string; state: "up" | "done" | "bad"; sha256?: string; note?: string }
let lightboxOpen = false
export function attachmentLightboxOpen(): boolean { return lightboxOpen }

function putFile(file: File, token: string): Promise<{ sha256: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("PUT", "/api/attachment")
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`)
    xhr.setRequestHeader("X-Filename", encodeURIComponent(file.name))
    xhr.onload = () => {
      try {
        const body = JSON.parse(xhr.responseText) as { sha256?: string }
        if (xhr.status >= 200 && xhr.status < 300 && typeof body.sha256 === "string" && body.sha256) resolve({ sha256: body.sha256 })
        else reject(new Error("upload"))
      } catch { reject(new Error("upload")) }
    }
    xhr.onerror = () => reject(new Error("upload"))
    xhr.send(file)
  })
}

function isShot(file: { type?: string; name: string }): boolean {
  return IMAGE.test(file.type || "") || /\.(png|jpe?g|gif|webp|heic|heif)$/i.test(file.name)
}

async function saveAttachment(sha: string, name: string, token: string): Promise<void> {
  const res = await fetch(`/api/attachment/${encodeURIComponent(sha)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  if (!res.ok) return
  const link = document.createElement("a")
  link.href = URL.createObjectURL(await res.blob())
  link.download = name
  link.click()
  URL.revokeObjectURL(link.href)
}

function mergeFiles(files: FileRow[], added: FileRow[], gone: string | null): FileRow[] {
  const seen = new Set<string>()
  const rows: FileRow[] = []
  for (const file of [...files, ...added]) {
    if (file.sha256 === gone || seen.has(file.sha256)) continue
    seen.add(file.sha256)
    rows.push(file)
  }
  return rows
}

export function ComposerFiles({ onChange, onBusy }: { onChange: (files: { sha256: string; name: string }[]) => void; onBusy?: (up: boolean) => void }) {
  const { token } = useInstances()
  const [rows, setRows] = useState<Pending[]>([])
  useEffect(() => {
    onChange(rows.filter((row) => row.state === "done" && row.sha256).map((row) => ({ sha256: row.sha256!, name: row.name })))
    onBusy?.(rows.some((row) => row.state === "up"))
  }, [rows])
  if (Platform.OS !== "web") return null
  const take = (list: FileList | null) => {
    const file = list?.[0]
    if (!file) return
    if (rows.some((row) => row.name === file.name && row.state === "up")) return
    if (file.size > MAX) {
      setRows((prev) => prev.filter((row) => row.name !== file.name).concat([{ name: file.name, state: "bad", note: "Over 10 MB" }]))
      return
    }
    onBusy?.(true)
    setRows((prev) => prev.filter((row) => !(row.name === file.name && row.state !== "done")).concat([{ name: file.name, state: "up" }]))
    putFile(file, token).then((body) => {
      setRows((prev) => prev.map((row) => row.name === file.name && row.state === "up" ? { ...row, state: "done", sha256: body.sha256 } : row))
    }).catch(() => {
      setRows((prev) => prev.map((row) => row.name === file.name && row.state === "up" ? { ...row, state: "bad", note: "Upload failed" } : row))
    })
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
      {bad ? <p id="composer-hint">{rows.some((row) => row.note === "Over 10 MB") ? "That file is over 10 MB and won't be attached." : "That file could not be attached."}</p> : null}
    </div>
  )
}

export function AttachmentList({ id, files }: { id: string; files: FileRow[] }) {
  const { client, token } = useInstances()
  const { write } = useShellMeta()
  const { theme } = useTheme()
  const [gone, setGone] = useState<string | null>(null)
  const [timer, setTimer] = useState<ReturnType<typeof setTimeout> | null>(null)
  const [light, setLightState] = useState<number | null>(null)
  const setLight = (value: number | null) => { lightboxOpen = value !== null; setLightState(value) }
  const [added, setAdded] = useState<FileRow[]>([])
  const [previews, setPreviews] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingRef = useRef<string | null>(null)
  const undoRef = useRef<() => void>(() => {})
  const rows = mergeFiles(files, added, gone)
  const shots = rows.filter((file) => isShot(file))
  const others = rows.filter((file) => !isShot(file))
  const ink = { color: theme.colors.ink, background: "transparent", border: "none", font: "inherit" }
  const shotKey = shots.map((file) => file.sha256).join("|")
  const previewRef = useRef(previews)
  previewRef.current = previews
  useEffect(() => {
    if (Platform.OS !== "web" || !shotKey) return
    let stop = false
    for (const sha of shotKey.split("|").filter(Boolean)) {
      if (previewRef.current[sha]) continue
      void fetch(`/api/attachment/${encodeURIComponent(sha)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
        .then((res) => res.ok ? res.blob() : null)
        .then((blob) => {
          if (!blob || stop) return
          const url = URL.createObjectURL(blob)
          setPreviews((prev) => prev[sha] ? prev : { ...prev, [sha]: url })
        })
        .catch(() => {})
    }
    return () => { stop = true }
  }, [shotKey, token])
  useEffect(() => () => {
    for (const url of Object.values(previewRef.current)) URL.revokeObjectURL(url)
  }, [])
  useEffect(() => {
    lightboxOpen = light !== null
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
    return () => {
      window.removeEventListener("keydown", onKey, true)
      window.removeEventListener("ob-close-light", close)
      lightboxOpen = false
    }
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
    pendingRef.current = null
    setTimer(null)
    setGone(null)
    setError(null)
  }
  undoRef.current = undo
  const remove = (sha: string) => {
    if (!write) return
    setError(null)
    setGone(sha)
    pendingRef.current = sha
    if (timerRef.current) clearTimeout(timerRef.current)
    const handle = setTimeout(() => {
      timerRef.current = null
      setTimer(null)
      const target = pendingRef.current
      pendingRef.current = null
      if (!target) return
      void client.postAction({ action: "detach", id, sha256: target }).then((result) => {
        const failed = actionErrorMessage(result)
        if (failed) {
          setGone(null)
          setError(`Could not remove: ${failed}`)
          return
        }
        setAdded((prev) => prev.filter((file) => file.sha256 !== target))
      }).catch((reason: unknown) => {
        setGone(null)
        setError(`Could not remove: ${reason instanceof Error ? reason.message : "request failed"}`)
      })
    }, 8000)
    timerRef.current = handle
    setTimer(handle)
  }
  const onKey = (event: { key: string; ctrlKey?: boolean; metaKey?: boolean; preventDefault: () => void }) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && gone) { event.preventDefault(); undo() }
  }
  const current = light !== null ? shots[light] : null
  return (
    <div aria-label="Attachments" tabIndex={0} onKeyDown={onKey} style={ink}>
      <div style={ink}>Attachments</div>
      {shots.map((file) => {
        const index = shots.indexOf(file)
        const src = previews[file.sha256]
        return (
          <div key={file.sha256} className="att-c" style={ink}>
            <button type="button" className="att-th" style={ink} onClick={() => setLight(index)} aria-label={file.name}>
              {src ? <img src={src} alt="" style={{ maxWidth: 72, maxHeight: 72, display: "block" }} /> : null}
              <span style={ink}>{file.name}</span>
            </button>
            {write ? <button type="button" className="att-x" aria-label={`Remove ${file.name}`} style={ink} onClick={() => remove(file.sha256)}>×</button> : null}
          </div>
        )
      })}
      {others.map((file) => (
        <div key={file.sha256} className="att-i" style={ink}>
          <a href={`/api/attachment/${encodeURIComponent(file.sha256)}`} download={file.name} style={ink} onClick={(event) => { event.preventDefault(); void saveAttachment(file.sha256, file.name, token) }}>{file.name}</a>
          {write ? <button type="button" className="att-x" aria-label={`Remove ${file.name}`} style={ink} onClick={() => remove(file.sha256)}>×</button> : null}
        </div>
      ))}
      {write ? (
        <input data-attach type="file" aria-label="Add attachment" onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ""
          if (!file || file.size > MAX) return
          setError(null)
          putFile(file, token).then((body) => {
            setAdded((prev) => prev.some((row) => row.sha256 === body.sha256) ? prev : prev.concat([{ sha256: body.sha256, name: file.name, type: file.type, bytes: file.size }]))
            void client.postAction({ action: "attach", id, files: [{ sha256: body.sha256, name: file.name }] }).then((result) => {
              const failed = actionErrorMessage(result)
              if (failed) {
                setAdded((prev) => prev.filter((row) => row.sha256 !== body.sha256))
                setError(`Could not attach: ${failed}`)
              }
            }).catch((reason: unknown) => {
              setAdded((prev) => prev.filter((row) => row.sha256 !== body.sha256))
              setError(`Could not attach: ${reason instanceof Error ? reason.message : "request failed"}`)
            })
          }).catch(() => setError("Could not upload file"))
        }} />
      ) : null}
      {timer && gone ? <button type="button" data-toast-undo onClick={undo}>Undo</button> : null}
      {error ? <p role="alert" style={{ color: theme.colors.danger }}>{error}</p> : null}
      {current ? (
        <div role="dialog" aria-label="Attachment preview" data-lightbox="1" style={{ position: "fixed", inset: 0, zIndex: 50, background: "rgba(0,0,0,0.72)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, color: theme.colors.ink }}>
          <div style={{ color: "#fff" }}>{`${(light ?? 0) + 1} of ${shots.length}`}</div>
          {previews[current.sha256] ? <img src={previews[current.sha256]} alt={current.name} style={{ maxWidth: "90vw", maxHeight: "70vh", objectFit: "contain" }} /> : <span style={{ color: "#fff" }}>{current.name}</span>}
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" data-lb-next onClick={() => setLight(((light ?? 0) + 1) % shots.length)} style={{ color: "#fff", background: "transparent", border: "1px solid #fff", padding: "6px 12px" }}>Next</button>
            <button type="button" onClick={() => { void saveAttachment(current.sha256, current.name, token) }} style={{ color: "#fff", background: "transparent", border: "1px solid #fff", padding: "6px 12px" }}>Download</button>
            <button type="button" onClick={() => setLight(null)} style={{ color: "#fff", background: "transparent", border: "1px solid #fff", padding: "6px 12px" }}>Close</button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
