import { useEffect, useRef, useState } from "react"
import { Platform } from "react-native"
import { useInstances } from "../instances/context"
import { useShellMeta } from "../components/shell/shell-meta"
import { useTheme } from "../theme"
import { MAX_FILE_BYTES, MAX_FILES, MAX_RECORD_BYTES, attachmentBytesOk, attachmentCountOk, attachmentHint, type PendingFile } from "./attach-limits"
import { cancelDetach, clearPendingDetaches, flushPendingDetaches, scheduleDetach, type PendingDetach } from "./attach-pending"
import { formatBytes, heicCached, isHeicName, lightboxCaption, loadHeicView, tileLabel, type HeicView } from "./attach/heic"
import { bindSurfaceFiles } from "./attach/surface"
import { actionErrorMessage } from "./card-model"

const IMAGE = /^image\/(png|jpeg|gif|webp)$/
type FileRow = { sha256: string; name: string; type?: string; bytes?: number }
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

function mergeFiles(files: FileRow[], added: FileRow[], gone: Set<string>): FileRow[] {
  const seen = new Set<string>()
  const rows: FileRow[] = []
  for (const file of [...files, ...added]) {
    if (gone.has(file.sha256) || seen.has(file.sha256)) continue
    seen.add(file.sha256)
    rows.push(file)
  }
  return rows
}

function postDetach(id: string, sha: string, token: string): void {
  void fetch("/api/action", {
    method: "POST",
    keepalive: true,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ action: "detach", id, sha256: sha }),
  }).catch(() => {})
}

const missIcon = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <circle cx="9" cy="9" r="2" />
    <path d="m21 15-3.5-3.5L12 17l-2.5-2.5L3 21" />
    <path d="M3 3l18 18" />
  </svg>
)

export function ComposerFiles({ onChange, onBusy }: { onChange: (files: PendingFile[]) => void; onBusy?: (up: boolean) => void }) {
  const { token } = useInstances()
  const [rows, setRows] = useState<PendingFile[]>([])
  const hostRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    onChange(rows)
    onBusy?.(rows.some((row) => row.state === "up"))
  }, [rows])
  const take = (list: FileList | File[] | null) => {
    const file = list instanceof FileList ? list[0] : list?.[0]
    if (!file) return
    if (rows.some((row) => row.name === file.name && row.state === "up")) return
    if (file.size > MAX_FILE_BYTES) {
      setRows((prev) => prev.filter((row) => row.name !== file.name).concat([{ name: file.name, state: "bad", note: "Over 10 MB", bytes: file.size }]))
      return
    }
    if (!attachmentCountOk(rows)) {
      setRows((prev) => prev.filter((row) => row.name !== file.name).concat([{ name: file.name, state: "bad", note: "Too many files", bytes: file.size }]))
      return
    }
    if (!attachmentBytesOk(rows, file.size)) {
      setRows((prev) => prev.filter((row) => row.name !== file.name).concat([{ name: file.name, state: "bad", note: "Over 25 MB total", bytes: file.size }]))
      return
    }
    onBusy?.(true)
    setRows((prev) => prev.filter((row) => !(row.name === file.name && row.state !== "done")).concat([{ name: file.name, state: "up", bytes: file.size }]))
    putFile(file, token).then((body) => {
      setRows((prev) => prev.map((row) => row.name === file.name && row.state === "up" ? { ...row, state: "done", sha256: body.sha256, bytes: file.size } : row))
    }).catch(() => {
      setRows((prev) => prev.map((row) => row.name === file.name && row.state === "up" ? { ...row, state: "bad", note: "Upload failed" } : row))
    })
  }
  useEffect(() => {
    if (Platform.OS !== "web" || !hostRef.current) return
    return bindSurfaceFiles(hostRef.current, { readOnly: () => false, onFiles: (files) => take(files) })
  }, [rows, token])
  if (Platform.OS !== "web") return null
  const hint = attachmentHint(rows)
  return (
    <div ref={hostRef} data-drop="Drop to attach">
      <input data-attach type="file" aria-label="Attach a file" disabled={rows.filter((row) => row.state !== "bad").length >= MAX_FILES} ref={(node) => {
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
      {hint ? <p id="composer-hint">{hint}</p> : null}
    </div>
  )
}

export function AttachmentList({ id, files }: { id: string; files: FileRow[] }) {
  const { client, token } = useInstances()
  const { write } = useShellMeta()
  const { theme } = useTheme()
  const [gone, setGone] = useState<Set<string>>(() => new Set())
  const [pendingTick, setPendingTick] = useState(0)
  const [light, setLightState] = useState<number | null>(null)
  const setLight = (value: number | null) => { lightboxOpen = value !== null; setLightState(value) }
  const [added, setAdded] = useState<FileRow[]>([])
  const [previews, setPreviews] = useState<Record<string, string>>({})
  const [heic, setHeic] = useState<Record<string, HeicView>>({})
  const [error, setError] = useState<string | null>(null)
  const pendingRef = useRef<Map<string, PendingDetach>>(new Map())
  const liveRef = useRef(true)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const idRef = useRef(id)
  const tokenRef = useRef(token)
  idRef.current = id
  tokenRef.current = token
  const goneRef = useRef(gone)
  goneRef.current = gone
  const undoRef = useRef<(sha?: string) => void>(() => {})
  const rows = mergeFiles(files, added, gone)
  const shots = rows.filter((file) => isShot(file))
  const others = rows.filter((file) => !isShot(file))
  const ink = { color: theme.colors.ink, background: "transparent", border: "none", font: "inherit" }
  const shotKey = shots.map((file) => file.sha256).join("|")
  const previewRef = useRef(previews)
  previewRef.current = previews
  const localUrlsRef = useRef<string[]>([])
  useEffect(() => {
    liveRef.current = true
    return () => {
      liveRef.current = false
      flushPendingDetaches(pendingRef.current, (sha) => postDetach(idRef.current, sha, tokenRef.current))
    }
  }, [])
  useEffect(() => {
    if (Platform.OS !== "web" || !shotKey) return
    let stop = false
    for (const sha of shotKey.split("|").filter(Boolean)) {
      const file = shots.find((row) => row.sha256 === sha)
      if (!file) continue
      if (isHeicName(file.name)) {
        if (heicCached(sha)?.state === "loading") continue
        void loadHeicView(sha, token).then((view) => {
          if (stop) return
          setHeic((prev) => prev[sha]?.state === view.state && prev[sha]?.url === view.url ? prev : { ...prev, [sha]: view })
          if (view.url) setPreviews((prev) => prev[sha] ? prev : { ...prev, [sha]: view.url! })
        })
        continue
      }
      if (previewRef.current[sha]) continue
      void fetch(`/api/attachment/${encodeURIComponent(sha)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
        .then((res) => res.ok ? res.blob() : null)
        .then((blob) => {
          if (!blob || stop) return
          const url = URL.createObjectURL(blob)
          localUrlsRef.current.push(url)
          setPreviews((prev) => prev[sha] ? prev : { ...prev, [sha]: url })
        })
        .catch(() => {})
    }
    return () => { stop = true }
  }, [shotKey, token])
  useEffect(() => () => {
    for (const url of localUrlsRef.current) URL.revokeObjectURL(url)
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
      const sha = button.getAttribute("data-toast-undo") || undefined
      undoRef.current(sha || undefined)
    }
    const onKeyNative = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (!target?.closest("[aria-label='Attachments']")) return
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z" || !goneRef.current.size) return
      event.preventDefault()
      const last = [...goneRef.current].at(-1)
      if (last) undoRef.current(last)
    }
    document.addEventListener("click", onClick, true)
    document.addEventListener("keydown", onKeyNative, true)
    return () => {
      document.removeEventListener("click", onClick, true)
      document.removeEventListener("keydown", onKeyNative, true)
    }
  }, [])
  const attachFile = (file: File) => {
    if (!write) return
    if (file.size > MAX_FILE_BYTES) return
    if (rows.length >= MAX_FILES) { setError("That record would hold too many attachments."); return }
    const knownBytes = rows.reduce((sum, row) => sum + (row.bytes ?? 0), 0)
    if (knownBytes + file.size > MAX_RECORD_BYTES) { setError("Those attachments are over the 25 MB record limit."); return }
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
  }
  useEffect(() => {
    if (Platform.OS !== "web" || !hostRef.current || !write) return
    return bindSurfaceFiles(hostRef.current, { readOnly: () => !write, onFiles: (list) => { const file = list[0]; if (file) attachFile(file) } })
  }, [write, id, rows, token, client])
  if (Platform.OS !== "web") return null
  const undo = (sha?: string) => {
    if (sha) {
      cancelDetach(pendingRef.current, sha)
      setGone((prev) => { const next = new Set(prev); next.delete(sha); return next })
    } else {
      clearPendingDetaches(pendingRef.current)
      setGone(new Set())
    }
    setPendingTick((value) => value + 1)
    setError(null)
  }
  undoRef.current = undo
  const fireDetach = (target: string) => {
    if (!liveRef.current) {
      postDetach(id, target, token)
      return
    }
    // Keep the SHA in `gone` until props.files drops it (legacy `hidden`), so the
    // thumb stays removed while the detach request is in flight.
    setPendingTick((value) => value + 1)
    void client.postAction({ action: "detach", id, sha256: target }).then((result) => {
      const failed = actionErrorMessage(result)
      if (failed) {
        setGone((prev) => { const next = new Set(prev); next.delete(target); return next })
        setError(`Could not remove: ${failed}`)
        setPendingTick((value) => value + 1)
        return
      }
      setAdded((prev) => prev.filter((file) => file.sha256 !== target))
    }).catch((reason: unknown) => {
      setGone((prev) => { const next = new Set(prev); next.delete(target); return next })
      setError(`Could not remove: ${reason instanceof Error ? reason.message : "request failed"}`)
      setPendingTick((value) => value + 1)
    })
  }
  const remove = (sha: string) => {
    if (!write) return
    setError(null)
    setGone((prev) => new Set(prev).add(sha))
    scheduleDetach(pendingRef.current, sha, 8000, fireDetach)
    setPendingTick((value) => value + 1)
  }
  const onKey = (event: { key: string; ctrlKey?: boolean; metaKey?: boolean; preventDefault: () => void }) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && goneRef.current.size) {
      event.preventDefault()
      const last = [...goneRef.current].at(-1)
      if (last) undo(last)
    }
  }
  const current = light !== null ? shots[light] : null
  const pendingShas = [...pendingRef.current.keys()]
  const currentHeic = current && isHeicName(current.name) ? heic[current.sha256] : undefined
  const currentCopy = current && currentHeic ? lightboxCaption(current.name, current.bytes ?? 0, currentHeic.state) : undefined
  void pendingTick
  return (
    <div ref={hostRef} aria-label="Attachments" tabIndex={0} onKeyDown={onKey} data-drop={write ? `Drop to attach to ${id}` : undefined} style={ink}>
      <div style={ink}>Attachments</div>
      {shots.map((file) => {
        const index = shots.indexOf(file)
        const view = isHeicName(file.name) ? heic[file.sha256] : undefined
        const src = view?.state === "none" ? "" : previews[file.sha256]
        const nopv = Boolean(view && view.state === "none")
        const size = formatBytes(file.bytes ?? 0)
        const label = nopv ? `HEIC photo ${size}` : view ? tileLabel(file.name, file.bytes ?? 0, view.state) : file.name
        return (
          <div key={file.sha256} className="att-c" style={ink}>
            <button type="button" className={nopv ? "att-th att-nopv" : "att-th"} style={ink} onClick={() => setLight(index)} aria-label={label}>
              {src ? <img src={src} alt="" style={{ maxWidth: 72, maxHeight: 72, display: "block" }} /> : null}
              {view && (view.state === "preview" || view.state === "original") ? <span className="att-badge" aria-hidden="true">HEIC</span> : null}
              {nopv ? <span className="att-miss" aria-hidden="true">{missIcon}<b>HEIC photo</b>{" "}<span className="meta">{size}</span></span> : null}
              {isHeicName(file.name) ? null : <span style={ink}>{file.name}</span>}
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
          if (file) attachFile(file)
        }} />
      ) : null}
      {pendingShas.map((sha) => <button key={sha} type="button" data-toast-undo={sha} onClick={() => undo(sha)}>Undo</button>)}
      {error ? <p role="alert" style={{ color: theme.colors.danger }}>{error}</p> : null}
      {current ? (
        <div role="dialog" aria-label="Attachment preview" data-lightbox="1" style={{ position: "fixed", inset: 0, zIndex: 50, background: "rgba(0,0,0,0.72)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, color: theme.colors.ink }}>
          <div style={{ color: "#fff" }}>{`${(light ?? 0) + 1} of ${shots.length}`}</div>
          {currentHeic?.state === "none" ? (
            <div className="att-fallback" style={{ color: "#fff", textAlign: "center" }}>
              <h3 style={{ color: "#fff" }}>{currentCopy?.heading}</h3>
              <p>{currentCopy?.body}</p>
              <button type="button" onClick={() => { void saveAttachment(current.sha256, current.name, token) }} style={{ color: "#fff", background: "transparent", border: "1px solid #fff", padding: "6px 12px" }}>{currentCopy?.download}</button>
            </div>
          ) : previews[current.sha256] ? <img src={previews[current.sha256]} alt={currentCopy?.alt ?? current.name} style={{ maxWidth: "90vw", maxHeight: "70vh", objectFit: "contain" }} /> : <span style={{ color: "#fff" }}>{current.name}</span>}
          {currentCopy?.line ? (
            <p className="meta" style={{ color: "#fff" }}>
              {currentCopy.line}
              {currentCopy.download && currentHeic?.state === "preview" ? <>{" · "}<button type="button" className="lb-link" onClick={() => { void saveAttachment(current.sha256, current.name, token) }} style={{ color: "#fff", background: "transparent", border: "none", textDecoration: "underline" }}>{currentCopy.download}</button></> : null}
            </p>
          ) : null}
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" data-lb-next onClick={() => setLight(((light ?? 0) + 1) % shots.length)} style={{ color: "#fff", background: "transparent", border: "1px solid #fff", padding: "6px 12px" }}>Next</button>
            <button type="button" onClick={() => { void saveAttachment(current.sha256, current.name, token) }} style={{ color: "#fff", background: "transparent", border: "1px solid #fff", padding: "6px 12px" }}>Download</button>
            <button type="button" data-lb-close onClick={() => setLight(null)} style={{ color: "#fff", background: "transparent", border: "1px solid #fff", padding: "6px 12px" }}>Close</button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
