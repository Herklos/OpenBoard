import { useEffect, useRef, useState } from "preact/hooks"
import { token } from "../data.ts"
import { addIncoming, IMAGE, type AttachItem, type IncomingFile } from "./state.ts"

export const authed = (path: string, init?: RequestInit) => {
  const headers = new Headers(init?.headers)
  if (token) headers.set("Authorization", `Bearer ${token}`)
  return fetch(path, { ...init, headers })
}

export function pasteShouldAttach(input: { fileCount: number; textField: boolean; hasPlainText: boolean }): boolean {
  return input.fileCount > 0 && !(input.textField && input.hasPlainText)
}

export function pastedName(type: string, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  const ext = type === "image/jpeg" ? "jpg" : (type.split("/")[1] || "png")
  return `Pasted image ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}.${pad(now.getMinutes())}.${ext}`
}

export function displayName(file: File): string {
  return !file.name || /^image\.\w+$/.test(file.name) ? pastedName(file.type || "image/png") : file.name
}

export function uploadFile(file: File, name: string, onProgress: (p: number) => void): Promise<{ sha256: string; type: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("PUT", "/api/attachment")
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`)
    xhr.setRequestHeader("X-Filename", encodeURIComponent(name))
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(Math.round(event.loaded / event.total * 100)) }
    xhr.onload = () => { if (xhr.status >= 200 && xhr.status < 300) resolve(JSON.parse(xhr.responseText) as { sha256: string; type: string }); else reject(xhr.status) }
    xhr.onerror = () => reject(0)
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
const touch = (items: AttachItem[], key: string, next: Partial<AttachItem>, when?: AttachItem["s"]) =>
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
    void uploadFile(file, name, (p) => setItems((curr) => touch(curr, key, { p }, "up"))).then((body) => {
      setItems((curr) => curr.map((item) => item.key === key ? { ...item, s: "done", p: 100, sha256: body.sha256, type: body.type || item.type, err: undefined, retry: undefined } : item))
      say(`${name} attached`)
    }).catch(() => setItems((curr) => touch(curr, key, { s: "err", err: "Upload failed", retry: true })))
  }
  const addFiles = (list: File[]) => {
    const incoming: IncomingFile[] = []
    for (const file of list) {
      const key = `f${++keySeq}`
      files.current.set(key, file)
      const type = file.type || "application/octet-stream"
      incoming.push({ key, name: displayName(file), size: file.size, type, preview: IMAGE.test(type) ? URL.createObjectURL(file) : undefined })
    }
    const result = addIncoming(itemsRef.current, incoming)
    const uploading = new Set(result.items.filter((row) => row.s === "up").map((row) => row.key))
    for (const item of incoming) {
      if (item.preview && !uploading.has(item.key)) URL.revokeObjectURL(item.preview)
      if (uploading.has(item.key)) start(item.key, item.name)
    }
    setItems(result.items)
    for (const text of result.notes) say(text)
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
    setItems(touch(itemsRef.current, key, { s: "up", p: 0, err: undefined, retry: undefined }))
    start(key, item.name)
  }
  return { items, note, addFiles, remove, retry }
}

export type Uploads = ReturnType<typeof useUploads>

export function useSurfaceFiles(host: { current: HTMLElement | null }, readOnly: boolean, addFiles: (files: File[]) => void, onReadOnly: () => void) {
  const bag = useRef({ readOnly, addFiles, onReadOnly })
  bag.current = { readOnly, addFiles, onReadOnly }
  useEffect(() => {
    const node = host.current?.closest(".dialog, .drawer")
    if (!(node instanceof HTMLElement)) return
    let depth = 0
    const on = (event: Event) => {
      const now = bag.current
      if (event.type === "paste") {
        const clip = event as ClipboardEvent
        const el = document.activeElement
        const list = [...(clip.clipboardData?.files ?? [])]
        if ((!node.contains(el) && el !== document.body) || !list.length || (el instanceof HTMLElement && /^(INPUT|TEXTAREA)$/.test(el.tagName) && clip.clipboardData?.types.includes("text/plain"))) return
        clip.preventDefault()
        if (now.readOnly) now.onReadOnly(); else now.addFiles(list)
        return
      }
      const drag = event as DragEvent
      if (![...(drag.dataTransfer?.types ?? [])].includes("Files")) return
      if (event.type !== "dragleave") drag.preventDefault()
      if (event.currentTarget !== node) return
      if (event.type === "dragenter" && !now.readOnly && ++depth === 1) { node.classList.add("is-drop"); node.dataset.drop = host.current?.dataset.drop || "" }
      else if (event.type === "dragleave") { if (depth && --depth === 0) node.classList.remove("is-drop") }
      else if (event.type === "dragover" && drag.dataTransfer) drag.dataTransfer.dropEffect = "copy"
      else if (event.type === "drop") {
        depth = 0
        node.classList.remove("is-drop")
        if (now.readOnly) now.onReadOnly(); else now.addFiles([...(drag.dataTransfer?.files ?? [])])
      }
    }
    const spec: [EventTarget, string][] = [[node, "dragenter"], [node, "dragover"], [node, "dragleave"], [node, "drop"], [document, "paste"], [document, "dragover"], [document, "drop"]]
    for (const [target, type] of spec) target.addEventListener(type, on)
    return () => { node.classList.remove("is-drop"); for (const [target, type] of spec) target.removeEventListener(type, on) }
  }, [])
}
