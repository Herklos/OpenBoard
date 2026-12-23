import { useEffect, useRef, useState } from "react"
import { Platform } from "react-native"
import { useInstances } from "../instances/context"
import { Button } from "../components/ui"
import { useShellMeta } from "../components/shell/shell-meta"
import { useTheme } from "../theme"
import { ATT_ERR_OVER_RECORD, ATT_ERR_TOO_MANY, MAX_FILE_BYTES, MAX_FILES, MAX_RECORD_BYTES } from "./attach-limits"
import { cancelDetach, clearPendingDetaches, flushPendingDetaches, scheduleDetach, type PendingDetach } from "./attach-pending"
import { formatBytes, heicCached, isHeicName, lightboxCaption, loadHeicView, tileLabel, type HeicView } from "./attach/heic"
import { bindLightboxFocus } from "./attach/lightbox-focus"
import { setAttachmentLightboxOpen } from "./attach/lightbox-state"
import { attGet, attUrl, errMsg, postDetach, putFile } from "./attach/upload"
import { bindSurfaceFiles } from "./attach/surface"
import { actionErrorMessage, waitForAction } from "./card-model"

const WEB = Platform.OS === "web"
const IMAGE = /^image\/(png|jpeg|gif|webp)$/
const ATT = "Attachments"
type FileRow = { sha256: string; name: string; type?: string; bytes?: number }
const fg = { color: "#fff" }
const lbShell = { position: "fixed" as const, inset: 0, zIndex: 50, background: "#000", display: "flex", flexDirection: "column" as const, alignItems: "center", justifyContent: "center", gap: 12, ...fg }
const lbBtnStyle = { ...fg, background: "transparent", border: "1px solid #fff", padding: "6px 12px" }
const lbBtn = (label: string, onClick: () => void, extra?: Record<string, string>) => (
  <button type="button" style={lbBtnStyle} onClick={onClick} {...extra}>{label}</button>
)

async function saveAttachment(sha: string, name: string, token: string, base: string): Promise<void> {
  const res = await attGet(sha, token, base)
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

const isShot = (file: { type?: string; name: string }) => IMAGE.test(file.type || "") || /\.(png|jpe?g|gif|webp|heic|heif)$/i.test(file.name)

const missIcon = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M3 3h18v18H3zM3 21l18-18M3 3l18 18" /></svg>

const xBtn = (name: string, onClick: () => void) => (
  <button type="button" className="att-x" aria-label={`Remove ${name}`} onClick={onClick}>×</button>
)

export function AttachmentList({ id, files }: { id: string; files: FileRow[] }) {
  const { theme } = useTheme()
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const { client, token, active } = useInstances()
  const { write } = useShellMeta()
  const [gone, setGone] = useState<Set<string>>(() => new Set())
  const [pendingTick, setPendingTick] = useState(0)
  const [light, setLightState] = useState<number | null>(null)
  const setLight = (value: number | null) => { setAttachmentLightboxOpen(value !== null); setLightState(value) }
  const [added, setAdded] = useState<FileRow[]>([])
  const [previews, setPreviews] = useState<Record<string, string>>({})
  const [heic, setHeic] = useState<Record<string, HeicView>>({})
  const [error, setError] = useState<string | null>(null)
  const pendingRef = useRef<Map<string, PendingDetach>>(new Map())
  const pendingMetaRef = useRef<Map<string, { id: string; token: string; baseUrl: string }>>(new Map())
  const liveRef = useRef(true)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const idRef = useRef(id); idRef.current = id
  const tokenRef = useRef(token); tokenRef.current = token
  const baseRef = useRef(active.baseUrl); baseRef.current = active.baseUrl
  const goneRef = useRef(gone); goneRef.current = gone
  const undoRef = useRef<(sha?: string) => void>(() => {})
  const rows = mergeFiles(files, added, gone)
  const shots = rows.filter(isShot), others = rows.filter((file) => !isShot(file))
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
      flushPendingDetaches(pendingRef.current, (sha) => { const m = pendingMetaRef.current.get(sha); pendingMetaRef.current.delete(sha); return postDetach(m?.id ?? idRef.current, sha, m?.token ?? tokenRef.current, m?.baseUrl ?? baseRef.current) })
    }
  }, [])
  useEffect(() => {
    if (!WEB || !shotKey) return
    let stop = false
    for (const sha of shotKey.split("|").filter(Boolean)) {
      const file = shots.find((row) => row.sha256 === sha)
      if (!file) continue
      if (isHeicName(file.name)) {
        if (heicCached(sha, active.baseUrl)?.state === "loading") continue
        void loadHeicView(sha, token, active.baseUrl).then((view) => {
          if (stop) return
          setHeic((prev) => prev[sha]?.state === view.state && prev[sha]?.url === view.url ? prev : { ...prev, [sha]: view })
          if (view.url) setPreviews((prev) => prev[sha] ? prev : { ...prev, [sha]: view.url! })
        })
        continue
      }
      if (previewRef.current[sha]) continue
      void attGet(sha, token, active.baseUrl)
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
  }, [shotKey, token, active.baseUrl])
  useEffect(() => () => { for (const url of localUrlsRef.current) URL.revokeObjectURL(url) }, [])
  useEffect(() => {
    setAttachmentLightboxOpen(light !== null)
    if (!WEB || light === null) return
    const release = bindLightboxFocus(() => setLight(null))
    return () => { release(); setAttachmentLightboxOpen(false) }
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
  const upRef = useRef({ n: 0, bytes: 0 })
  const attachFiles = (list: File[]) => {
    if (!write || !list.length) return
    let n = rows.length + upRef.current.n
    let bytes = rows.reduce((sum, row) => sum + (row.bytes ?? 0), 0) + upRef.current.bytes
    for (const file of list) {
      if (file.size > MAX_FILE_BYTES) continue
      if (n >= MAX_FILES) { setError(ATT_ERR_TOO_MANY); break }
      if (bytes + file.size > MAX_RECORD_BYTES) { setError(ATT_ERR_OVER_RECORD); break }
      n += 1; bytes += file.size; upRef.current.n += 1; upRef.current.bytes += file.size
      setError(null)
      putFile(file, token, active.baseUrl).then((body) => {
        upRef.current.n -= 1; upRef.current.bytes -= file.size
        cancelDetach(pendingRef.current, body.sha256); pendingMetaRef.current.delete(body.sha256)
        dropGone(body.sha256)
        setAdded((prev) => prev.some((row) => row.sha256 === body.sha256) ? prev : prev.concat([{ sha256: body.sha256, name: file.name, type: file.type, bytes: file.size }]))
        const drop = () => setAdded((prev) => prev.filter((row) => row.sha256 !== body.sha256))
        void client.postAction({ action: "attach", id, files: [{ sha256: body.sha256, name: file.name }] }).then(async (result) => {
          const failed = actionErrorMessage(result)
          if (failed) { drop(); could("attach", failed); return }
          if (result.status !== 202 || !result.requestId) return
          const o = await waitForAction(() => client.getInbox(), result.requestId)
          if (!o.ok && o.code !== "pending" && o.code !== "timeout") { drop(); could("attach", o.reason) }
        }).catch((reason: unknown) => { drop(); could("attach", errMsg(reason)) })
      }).catch(() => { upRef.current.n -= 1; upRef.current.bytes -= file.size; setError("Could not upload file") })
    }
  }
  useEffect(() => {
    const present = new Set(files.map((file) => file.sha256))
    setAdded((prev) => {
      const next = prev.filter((file) => !present.has(file.sha256))
      return next.length === prev.length ? prev : next
    })
    setGone((prev) => {
      let trim = false
      const next = new Set<string>()
      for (const sha of prev) { if (present.has(sha)) next.add(sha); else trim = true }
      return trim ? next : prev
    })
  }, [files])
  useEffect(() => {
    if (!WEB || !hostRef.current || !write) return
    return bindSurfaceFiles(hostRef.current, { readOnly: () => !write, onFiles: (list) => attachFiles(list) })
  }, [write, id, rows, token, client])
  if (!WEB) return null
  const undo = (sha?: string) => {
    if (sha) { cancelDetach(pendingRef.current, sha); pendingMetaRef.current.delete(sha); dropGone(sha) }
    else { clearPendingDetaches(pendingRef.current); pendingMetaRef.current.clear(); setGone(new Set()) }
    tick(); setError(null)
  }
  undoRef.current = undo
  const fireDetach = (target: string) => {
    if (!liveRef.current) { postDetach(id, target, token, active.baseUrl); return }
    tick()
    const fail = (msg: string) => { dropGone(target); could("remove", msg); tick() }
    void client.postAction({ action: "detach", id, sha256: target }).then((result) => {
      const failed = actionErrorMessage(result)
      if (failed) fail(failed)
      else if (goneRef.current.has(target)) setAdded((prev) => prev.filter((file) => file.sha256 !== target))
    }).catch((reason: unknown) => fail(errMsg(reason)))
  }
  const remove = (sha: string) => {
    if (!write) return
    setError(null)
    setGone((prev) => new Set(prev).add(sha))
    pendingMetaRef.current.set(sha, { id, token, baseUrl: active.baseUrl })
    scheduleDetach(pendingRef.current, sha, 8000, (s) => { pendingMetaRef.current.delete(s); return fireDetach(s) })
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
  const download = () => { if (current) void saveAttachment(current.sha256, current.name, token, active.baseUrl) }
  const rm = (file: FileRow) => write ? xBtn(file.name, () => remove(file.sha256)) : null
  void pendingTick
  const c = theme.colors
  return (
    <div ref={hostRef} aria-label={ATT} tabIndex={0} onKeyDown={undoKey} data-drop={write ? `Drop to attach to ${id}` : undefined} style={{ borderTop: `1px solid ${c.border}`, paddingTop: theme.space[3], display: "grid", gap: theme.space[2] }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: theme.space[2] }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: c.ink }}>{ATT}</span>
        {write ? <Button variant="secondary" size="sm" onPress={() => fileInputRef.current?.click()}>Add attachment</Button> : null}
      </div>
      {shots.map((file, index) => {
        const heicFile = isHeicName(file.name), view = heicFile ? heic[file.sha256] : undefined
        const nopv = view?.state === "none", size = formatBytes(file.bytes ?? 0)
        const src = nopv ? "" : previews[file.sha256]
        const label = nopv ? `HEIC photo ${size}` : view ? tileLabel(file.name, file.bytes ?? 0, view.state) : file.name
        return (
          <div key={file.sha256} className="att-c">
            <button type="button" className={nopv ? "att-th att-nopv" : "att-th"} onClick={() => {
              if (heicFile && !heicCached(file.sha256, active.baseUrl)) {
                void loadHeicView(file.sha256, token, active.baseUrl).then((view) => {
                  if (!liveRef.current) return
                  setHeic((prev) => ({ ...prev, [file.sha256]: view }))
                  if (view.url) setPreviews((prev) => prev[file.sha256] ? prev : { ...prev, [file.sha256]: view.url! })
                })
              }
              setLight(index)
            }} aria-label={label}>
              {src ? <img src={src} alt="" /> : null}
              {view && (view.state === "preview" || view.state === "original") ? <span className="att-badge" aria-hidden="true">HEIC</span> : null}
              {nopv ? <span className="att-miss" aria-hidden="true">{missIcon}<b>HEIC photo</b>{" "}<span className="meta">{size}</span></span> : null}
              {heicFile ? null : <span>{file.name}</span>}
            </button>
            {rm(file)}
          </div>
        )
      })}
      {others.map((file) => (
        <div key={file.sha256} className="att-i">
          <a href={attUrl(file.sha256, active.baseUrl)} download={file.name} onClick={(event) => { event.preventDefault(); void saveAttachment(file.sha256, file.name, token, active.baseUrl) }}>{file.name}</a>
          {rm(file)}
        </div>
      ))}
      {write ? <input ref={fileInputRef} data-attach type="file" multiple aria-label="Add attachment" style={{ display: "none" }} onChange={(event) => { const list = event.target.files ? [...event.target.files] : []; event.target.value = ""; attachFiles(list) }} /> : null}
      {[...pendingRef.current.keys()].map((sha) => <button key={sha} type="button" data-toast-undo={sha} onClick={() => undo(sha)}>Undo</button>)}
      {error ? <p role="alert" className="fb-hint err">{error}</p> : null}
      {current ? (
        <div role="dialog" aria-label="Attachment preview" data-lightbox="1" tabIndex={-1} style={lbShell}>
          <div style={fg}>{`${(light ?? 0) + 1} of ${shots.length}`}</div>
          {currentHeic?.state === "none" ? (
            <div className="att-fallback" style={fg}>
              <h3 style={fg}>{currentCopy?.heading}</h3>
              <p style={fg}>{currentCopy?.body}</p>
              {lbBtn(currentCopy?.download || "Download", download)}
            </div>
          ) : previews[current.sha256] ? <img className="lb" src={previews[current.sha256]} alt={currentCopy?.alt ?? current.name} /> : <span style={fg}>{current.name}</span>}
          {currentCopy?.line ? (
            <p className="meta" style={fg}>
              {currentCopy.line}
              {currentCopy.download && currentHeic?.state === "preview" ? <>{" · "}<button type="button" className="lb-link" style={fg} onClick={download}>{currentCopy.download}</button></> : null}
            </p>
          ) : null}
          <div style={{ display: "flex", gap: 8 }}>
            {lbBtn("Next", () => setLight(((light ?? 0) + 1) % shots.length), { "data-lb-next": "" })}
            {lbBtn("Download", download)}
            {lbBtn("Close", () => setLight(null), { "data-lb-close": "" })}
          </div>
        </div>
      ) : null}
    </div>
  )
}
