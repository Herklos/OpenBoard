import { useEffect, useRef, useState, type CSSProperties } from "react"
import { Platform } from "react-native"
import { useInstances } from "../instances/context"
import { useShellMeta } from "../components/shell/shell-meta"
import { useTheme } from "../theme"
import { ATT_ERR_OVER_RECORD, ATT_ERR_TOO_MANY, MAX_FILE_BYTES, MAX_FILES, MAX_RECORD_BYTES, attachmentBytesOk, attachmentCountOk, attachmentHint, type PendingFile } from "./attach-limits"
import { cancelDetach, clearPendingDetaches, flushPendingDetaches, scheduleDetach, type PendingDetach } from "./attach-pending"
import { formatBytes, heicCached, isHeicName, lightboxCaption, loadHeicView, tileLabel, type HeicView } from "./attach/heic"
import { bindSurfaceFiles } from "./attach/surface"
import { actionErrorMessage } from "./card-model"

const WEB = Platform.OS === "web"
const IMAGE = /^image\/(png|jpeg|gif|webp)$/
const ATT = "Attachments"
type FileRow = { sha256: string; name: string; type?: string; bytes?: number }
let lightboxOpen = false
export const attachmentLightboxOpen = () => lightboxOpen

const auth = (token: string): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {})
const errMsg = (reason: unknown) => reason instanceof Error ? reason.message : "request failed"
const white: CSSProperties = { color: "#fff" }
const lbBtn: CSSProperties = { ...white, background: "transparent", border: "1px solid #fff", padding: "6px 12px" }
const lbLink: CSSProperties = { ...white, background: "transparent", border: "none", textDecoration: "underline" }
const thumb: CSSProperties = { maxWidth: 72, maxHeight: 72, display: "block" }
const lbImg: CSSProperties = { maxWidth: "90vw", maxHeight: "70vh", objectFit: "contain" }
const lbShell: CSSProperties = { position: "fixed", inset: 0, zIndex: 50, background: "rgba(0,0,0,0.72)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12 }
const attUrl = (sha: string) => `/api/attachment/${encodeURIComponent(sha)}`
const attGet = (sha: string, token: string) => fetch(attUrl(sha), { headers: auth(token) })

function putFile(file: File, token: string): Promise<{ sha256: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest(), fail = () => reject(new Error("upload"))
    xhr.open("PUT", "/api/attachment")
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`)
    xhr.setRequestHeader("X-Filename", encodeURIComponent(file.name))
    xhr.onload = () => {
      try {
        const body = JSON.parse(xhr.responseText) as { sha256?: string }
        if (xhr.status >= 200 && xhr.status < 300 && typeof body.sha256 === "string" && body.sha256) resolve({ sha256: body.sha256 })
        else fail()
      } catch { fail() }
    }
    xhr.onerror = fail
    xhr.send(file)
  })
}

const isShot = (file: { type?: string; name: string }) => IMAGE.test(file.type || "") || /\.(png|jpe?g|gif|webp|heic|heif)$/i.test(file.name)

async function saveAttachment(sha: string, name: string, token: string): Promise<void> {
  const res = await attGet(sha, token)
  if (!res.ok) return
  const link = document.createElement("a")
  link.href = URL.createObjectURL(await res.blob())
  link.download = name
  link.click()
  URL.revokeObjectURL(link.href)
}

function mergeFiles(files: FileRow[], added: FileRow[], gone: Set<string>): FileRow[] {
  const seen = new Set<string>(), rows: FileRow[] = []
  for (const file of [...files, ...added]) {
    if (gone.has(file.sha256) || seen.has(file.sha256)) continue
    seen.add(file.sha256)
    rows.push(file)
  }
  return rows
}

function postDetach(id: string, sha: string, token: string): void {
  void fetch("/api/action", {
    method: "POST", keepalive: true,
    headers: { "Content-Type": "application/json", ...auth(token) },
    body: JSON.stringify({ action: "detach", id, sha256: sha }),
  }).catch(() => {})
}

const missIcon = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" />
    <path d="m21 15-3.5-3.5L12 17l-2.5-2.5L3 21" /><path d="M3 3l18 18" />
  </svg>
)

const xBtn = (name: string, onClick: () => void, style?: CSSProperties) => (
  <button type="button" className="att-x" aria-label={`Remove ${name}`} style={style} onClick={onClick}>×</button>
)

export function ComposerFiles({ onChange, onBusy }: { onChange: (files: PendingFile[]) => void; onBusy?: (up: boolean) => void }) {
  const { token } = useInstances()
  const [rows, setRows] = useState<PendingFile[]>([])
  const hostRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => { onChange(rows); onBusy?.(rows.some((row) => row.state === "up")) }, [rows])
  const take = (list: FileList | File[] | null) => {
    const file = list instanceof FileList ? list[0] : list?.[0]
    if (!file || rows.some((row) => row.name === file.name && row.state === "up")) return
    const bad = (note: string) => setRows((prev) => prev.filter((row) => row.name !== file.name).concat([{ name: file.name, state: "bad", note, bytes: file.size }]))
    if (file.size > MAX_FILE_BYTES) return bad("Over 10 MB")
    if (!attachmentCountOk(rows)) return bad("Too many files")
    if (!attachmentBytesOk(rows, file.size)) return bad("Over 25 MB total")
    onBusy?.(true)
    setRows((prev) => prev.filter((row) => !(row.name === file.name && row.state !== "done")).concat([{ name: file.name, state: "up", bytes: file.size }]))
    putFile(file, token).then((body) => {
      setRows((prev) => prev.map((row) => row.name === file.name && row.state === "up" ? { ...row, state: "done", sha256: body.sha256, bytes: file.size } : row))
    }).catch(() => {
      setRows((prev) => prev.map((row) => row.name === file.name && row.state === "up" ? { ...row, state: "bad", note: "Upload failed" } : row))
    })
  }
  useEffect(() => {
    if (!WEB || !hostRef.current) return
    return bindSurfaceFiles(hostRef.current, { readOnly: () => false, onFiles: (files) => take(files) })
  }, [rows, token])
  if (!WEB) return null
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
          {xBtn(row.name, () => setRows((prev) => prev.filter((item) => item !== row)))}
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
  const idRef = useRef(id); idRef.current = id
  const tokenRef = useRef(token); tokenRef.current = token
  const goneRef = useRef(gone); goneRef.current = gone
  const undoRef = useRef<(sha?: string) => void>(() => {})
  const rows = mergeFiles(files, added, gone)
  const shots = rows.filter(isShot), others = rows.filter((file) => !isShot(file))
  const ink: CSSProperties = { color: theme.colors.ink, background: "transparent", border: "none", font: "inherit" }
  const shotKey = shots.map((file) => file.sha256).join("|")
  const previewRef = useRef(previews); previewRef.current = previews
  const localUrlsRef = useRef<string[]>([])
  const tick = () => setPendingTick((n) => n + 1)
  const dropGone = (sha: string) => setGone((prev) => { const next = new Set(prev); next.delete(sha); return next })
  const attSel = `[aria-label='${ATT}']`
  useEffect(() => {
    liveRef.current = true
    return () => {
      liveRef.current = false
      flushPendingDetaches(pendingRef.current, (sha) => postDetach(idRef.current, sha, tokenRef.current))
    }
  }, [])
  useEffect(() => {
    if (!WEB || !shotKey) return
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
      void attGet(sha, token)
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
  useEffect(() => () => { for (const url of localUrlsRef.current) URL.revokeObjectURL(url) }, [])
  useEffect(() => {
    lightboxOpen = light !== null
    if (!WEB || light === null) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" && event.code !== "Escape" && event.key !== "Esc") return
      event.stopPropagation(); event.preventDefault(); setLight(null)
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
    if (!WEB) return
    const onClick = (event: MouseEvent) => {
      const el = event.target instanceof Element ? event.target : null
      const button = el?.closest("[data-toast-undo]")
      if (!button || !button.closest(attSel)) return
      undoRef.current(button.getAttribute("data-toast-undo") || undefined)
    }
    const onKeyNative = (event: KeyboardEvent) => {
      if (!(event.target instanceof Element ? event.target : null)?.closest(attSel)) return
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
  const could = (verb: string, msg: string) => setError(`Could not ${verb}: ${msg}`)
  const attachFile = (file: File) => {
    if (!write || file.size > MAX_FILE_BYTES) return
    if (rows.length >= MAX_FILES) { setError(ATT_ERR_TOO_MANY); return }
    if (rows.reduce((sum, row) => sum + (row.bytes ?? 0), 0) + file.size > MAX_RECORD_BYTES) { setError(ATT_ERR_OVER_RECORD); return }
    setError(null)
    putFile(file, token).then((body) => {
      setAdded((prev) => prev.some((row) => row.sha256 === body.sha256) ? prev : prev.concat([{ sha256: body.sha256, name: file.name, type: file.type, bytes: file.size }]))
      const drop = () => setAdded((prev) => prev.filter((row) => row.sha256 !== body.sha256))
      void client.postAction({ action: "attach", id, files: [{ sha256: body.sha256, name: file.name }] }).then((result) => {
        const failed = actionErrorMessage(result)
        if (failed) { drop(); could("attach", failed) }
      }).catch((reason: unknown) => { drop(); could("attach", errMsg(reason)) })
    }).catch(() => setError("Could not upload file"))
  }
  useEffect(() => {
    if (!WEB || !hostRef.current || !write) return
    return bindSurfaceFiles(hostRef.current, { readOnly: () => !write, onFiles: (list) => { const file = list[0]; if (file) attachFile(file) } })
  }, [write, id, rows, token, client])
  if (!WEB) return null
  const undo = (sha?: string) => {
    if (sha) { cancelDetach(pendingRef.current, sha); dropGone(sha) }
    else { clearPendingDetaches(pendingRef.current); setGone(new Set()) }
    tick(); setError(null)
  }
  undoRef.current = undo
  const fireDetach = (target: string) => {
    if (!liveRef.current) { postDetach(id, target, token); return }
    // Keep the SHA in `gone` until props.files drops it (legacy `hidden`).
    tick()
    const fail = (msg: string) => { dropGone(target); could("remove", msg); tick() }
    void client.postAction({ action: "detach", id, sha256: target }).then((result) => {
      const failed = actionErrorMessage(result)
      if (failed) fail(failed)
      else setAdded((prev) => prev.filter((file) => file.sha256 !== target))
    }).catch((reason: unknown) => fail(errMsg(reason)))
  }
  const remove = (sha: string) => {
    if (!write) return
    setError(null)
    setGone((prev) => new Set(prev).add(sha))
    scheduleDetach(pendingRef.current, sha, 8000, fireDetach)
    tick()
  }
  const undoKey = (event: { key: string; ctrlKey?: boolean; metaKey?: boolean; preventDefault: () => void }) => {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z" || !goneRef.current.size) return
    event.preventDefault()
    const last = [...goneRef.current].at(-1)
    if (last) undo(last)
  }
  const current = light !== null ? shots[light] : null
  const currentHeic = current && isHeicName(current.name) ? heic[current.sha256] : undefined
  const currentCopy = current && currentHeic ? lightboxCaption(current.name, current.bytes ?? 0, currentHeic.state) : undefined
  const download = () => { if (current) void saveAttachment(current.sha256, current.name, token) }
  const rm = (file: FileRow) => write ? xBtn(file.name, () => remove(file.sha256), ink) : null
  void pendingTick
  return (
    <div ref={hostRef} aria-label={ATT} tabIndex={0} onKeyDown={undoKey} data-drop={write ? `Drop to attach to ${id}` : undefined} style={ink}>
      <div style={ink}>{ATT}</div>
      {shots.map((file, index) => {
        const heicFile = isHeicName(file.name), view = heicFile ? heic[file.sha256] : undefined
        const nopv = view?.state === "none", size = formatBytes(file.bytes ?? 0)
        const src = nopv ? "" : previews[file.sha256]
        const label = nopv ? `HEIC photo ${size}` : view ? tileLabel(file.name, file.bytes ?? 0, view.state) : file.name
        return (
          <div key={file.sha256} className="att-c" style={ink}>
            <button type="button" className={nopv ? "att-th att-nopv" : "att-th"} style={ink} onClick={() => setLight(index)} aria-label={label}>
              {src ? <img src={src} alt="" style={thumb} /> : null}
              {view && (view.state === "preview" || view.state === "original") ? <span className="att-badge" aria-hidden="true">HEIC</span> : null}
              {nopv ? <span className="att-miss" aria-hidden="true">{missIcon}<b>HEIC photo</b>{" "}<span className="meta">{size}</span></span> : null}
              {heicFile ? null : <span style={ink}>{file.name}</span>}
            </button>
            {rm(file)}
          </div>
        )
      })}
      {others.map((file) => (
        <div key={file.sha256} className="att-i" style={ink}>
          <a href={attUrl(file.sha256)} download={file.name} style={ink} onClick={(event) => { event.preventDefault(); void saveAttachment(file.sha256, file.name, token) }}>{file.name}</a>
          {rm(file)}
        </div>
      ))}
      {write ? <input data-attach type="file" aria-label="Add attachment" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) attachFile(file) }} /> : null}
      {[...pendingRef.current.keys()].map((sha) => <button key={sha} type="button" data-toast-undo={sha} onClick={() => undo(sha)}>Undo</button>)}
      {error ? <p role="alert" style={{ color: theme.colors.danger }}>{error}</p> : null}
      {current ? (
        <div role="dialog" aria-label="Attachment preview" data-lightbox="1" style={{ ...lbShell, color: theme.colors.ink }}>
          <div style={white}>{`${(light ?? 0) + 1} of ${shots.length}`}</div>
          {currentHeic?.state === "none" ? (
            <div className="att-fallback" style={{ ...white, textAlign: "center" }}>
              <h3 style={white}>{currentCopy?.heading}</h3>
              <p>{currentCopy?.body}</p>
              <button type="button" onClick={download} style={lbBtn}>{currentCopy?.download}</button>
            </div>
          ) : previews[current.sha256] ? <img src={previews[current.sha256]} alt={currentCopy?.alt ?? current.name} style={lbImg} /> : <span style={white}>{current.name}</span>}
          {currentCopy?.line ? (
            <p className="meta" style={white}>
              {currentCopy.line}
              {currentCopy.download && currentHeic?.state === "preview" ? <>{" · "}<button type="button" className="lb-link" onClick={download} style={lbLink}>{currentCopy.download}</button></> : null}
            </p>
          ) : null}
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" data-lb-next onClick={() => setLight(((light ?? 0) + 1) % shots.length)} style={lbBtn}>Next</button>
            <button type="button" onClick={download} style={lbBtn}>Download</button>
            <button type="button" data-lb-close onClick={() => setLight(null)} style={lbBtn}>Close</button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
