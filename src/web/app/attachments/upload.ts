import { useEffect, useRef, useState } from "preact/hooks"
import { addIncoming, IMAGE, type AttachItem, type IncomingFile } from "./state.ts"
import { displayName, pasteShouldAttach } from "./paste.ts"

const bearer = () => { try { return sessionStorage.getItem("openboard-token") || "" } catch { return "" } }

export const authed = (path: string, init?: RequestInit) => {
  const t = bearer()
  const headers = new Headers(init?.headers)
  if (t) headers.set("Authorization", `Bearer ${t}`)
  return fetch(path, { ...init, headers })
}

export function uploadFile(file: File, name: string, onProgress: (p: number) => void): Promise<{ sha256: string; type: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("PUT", "/api/attachment")
    const t = bearer()
    if (t) xhr.setRequestHeader("Authorization", `Bearer ${t}`)
    xhr.setRequestHeader("X-Filename", encodeURIComponent(name))
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(Math.round(event.loaded / event.total * 100)) }
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) reject(new Error(String(xhr.status)))
      else try { resolve(JSON.parse(xhr.responseText) as { sha256: string; type: string }) } catch { reject(new Error("bad")) }
    }
    xhr.onerror = () => reject(new Error("network"))
    xhr.send(file)
  })
}

export function useBlob(sha: string): string {
  const [url, setUrl] = useState("")
  useEffect(() => {
    if (!sha) return
    let dead = false
    let current = ""
    void authed(`/api/attachment/${sha}`).then(async (res) => {
      if (!res.ok) return
      const next = URL.createObjectURL(await res.blob())
      if (dead) URL.revokeObjectURL(next)
      else { current = next; setUrl(next) }
    }).catch(() => {})
    return () => { dead = true; if (current) URL.revokeObjectURL(current) }
  }, [sha])
  return url
}

let keySeq = 0
const patch = (items: AttachItem[], key: string, next: Partial<AttachItem>, when?: AttachItem["s"]) =>
  items.map((item) => item.key === key && (!when || item.s === when) ? { ...item, ...next } : item)

export function useUploads() {
  const [items, setItems] = useState<AttachItem[]>([])
  const [note, setNote] = useState("")
  const itemsRef = useRef(items)
  const files = useRef(new Map<string, File>())
  itemsRef.current = items
  const say = (text: string) => { setNote(""); queueMicrotask(() => setNote(text)) }
  const start = (key: string, name: string) => {
    const file = files.current.get(key)
    if (!file) return
    void uploadFile(file, name, (p) => setItems((curr) => patch(curr, key, { p }, "up"))).then((body) => {
      setItems((curr) => curr.map((item) => item.key === key ? { ...item, s: "done", p: 100, sha256: body.sha256, type: body.type || item.type, err: undefined, retry: undefined } : item))
      say(`${name} attached`)
    }).catch(() => setItems((curr) => patch(curr, key, { s: "err", err: "Upload failed", retry: true })))
  }
  const addFiles = (list: File[]) => {
    const incoming: IncomingFile[] = list.map((file) => {
      const key = `f${++keySeq}`
      files.current.set(key, file)
      const type = file.type || "application/octet-stream"
      return { key, name: displayName(file), size: file.size, type, preview: IMAGE.test(type) ? URL.createObjectURL(file) : undefined }
    })
    const result = addIncoming(itemsRef.current, incoming)
    for (const item of incoming) if (item.preview && !result.items.some((row) => row.key === item.key && row.s === "up")) URL.revokeObjectURL(item.preview)
    setItems(result.items)
    for (const text of result.notes) say(text)
    for (const item of incoming) if (result.items.some((row) => row.key === item.key && row.s === "up")) start(item.key, item.name)
  }
  const remove = (key: string) => {
    const item = itemsRef.current.find((row) => row.key === key)
    if (item?.preview) URL.revokeObjectURL(item.preview)
    files.current.delete(key)
    setItems(itemsRef.current.filter((row) => row.key !== key))
    if (item) say(`${item.name} removed`)
  }
  const retry = (key: string) => {
    const item = itemsRef.current.find((row) => row.key === key)
    if (!item) return
    setItems(patch(itemsRef.current, key, { s: "up", p: 0, err: undefined, retry: undefined }))
    start(key, item.name)
  }
  return { items, note, addFiles, remove, retry }
}

export function useSurfaceFiles(host: { current: HTMLElement | null }, readOnly: boolean, label: string, addFiles: (files: File[]) => void, onReadOnly: () => void, watch: unknown = 0) {
  const addRef = useRef(addFiles)
  const readRef = useRef(onReadOnly)
  addRef.current = addFiles
  readRef.current = onReadOnly
  useEffect(() => {
    const node = host.current?.closest(".dialog, .drawer")
    if (!(node instanceof HTMLElement)) return
    let depth = 0
    const has = (event: DragEvent) => !!event.dataTransfer && [...event.dataTransfer.types].includes("Files")
    const on = (event: Event) => {
      if (event.type === "paste") {
        const clip = event as ClipboardEvent
        if (!node.contains(document.activeElement) && document.activeElement !== document.body) return
        const list = [...(clip.clipboardData?.files ?? [])]
        const el = document.activeElement
        if (!pasteShouldAttach({ fileCount: list.length, textField: el instanceof HTMLElement && /^(INPUT|TEXTAREA)$/.test(el.tagName), hasPlainText: !!clip.clipboardData?.types.includes("text/plain") })) return
        clip.preventDefault()
        if (readOnly) readRef.current()
        else addRef.current(list)
        return
      }
      const drag = event as DragEvent
      if (!has(drag)) return
      if (event.type !== "dragleave") drag.preventDefault()
      if (event.currentTarget !== node) return
      if (event.type === "dragenter" && !readOnly && ++depth === 1) { node.classList.add("is-drop"); node.dataset.drop = label }
      else if (event.type === "dragleave") { if (depth && --depth === 0) node.classList.remove("is-drop") }
      else if (event.type === "dragover" && drag.dataTransfer) drag.dataTransfer.dropEffect = "copy"
      else if (event.type === "drop") {
        depth = 0
        node.classList.remove("is-drop")
        if (readOnly) readRef.current()
        else addRef.current([...(drag.dataTransfer?.files ?? [])])
      }
    }
    const spec: [EventTarget, string][] = [[node, "dragenter"], [node, "dragover"], [node, "dragleave"], [node, "drop"], [document, "paste"], [window, "dragover"], [window, "drop"]]
    for (const [target, type] of spec) target.addEventListener(type, on)
    return () => { node.classList.remove("is-drop"); for (const [target, type] of spec) target.removeEventListener(type, on) }
  }, [readOnly, label, watch])
}
