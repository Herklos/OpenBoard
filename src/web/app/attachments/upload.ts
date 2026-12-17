import { useEffect, useRef, useState } from "preact/hooks"
import { addIncoming, markDone, markError, markProgress, markRetry, removeItem, type AttachItem, type IncomingFile } from "./state.ts"
import { displayName, pasteShouldAttach } from "./paste.ts"

export type SavedFile = { sha256: string; name: string; type: string; bytes: number }

function bearer(): string {
  try { return sessionStorage.getItem("openboard-token") ?? "" } catch { return "" }
}

export function uploadFile(file: File, name: string, onProgress: (p: number) => void): Promise<{ sha256: string; name: string; type: string; bytes: number }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("PUT", "/api/attachment")
    const token = bearer()
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`)
    xhr.setRequestHeader("X-Filename", encodeURIComponent(name))
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(Math.round(event.loaded / event.total * 100)) }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try { resolve(JSON.parse(xhr.responseText) as { sha256: string; name: string; type: string; bytes: number }) } catch { reject(new Error("bad")) }
      } else reject(new Error(String(xhr.status)))
    }
    xhr.onerror = () => reject(new Error("network"))
    xhr.send(file)
  })
}

const blobs = new Map<string, { url: string; n: number; pending?: Promise<string> }>()

export function retainBlob(sha: string): Promise<string> {
  let row = blobs.get(sha)
  if (!row) { row = { url: "", n: 0 }; blobs.set(sha, row) }
  row.n += 1
  if (row.url) return Promise.resolve(row.url)
  const current = row
  current.pending ??= fetch(`/api/attachment/${sha}`, { headers: bearer() ? { Authorization: `Bearer ${bearer()}` } : {} }).then(async (res) => {
    if (!res.ok) throw new Error(String(res.status))
    current.url = URL.createObjectURL(await res.blob())
    return current.url
  })
  return current.pending
}

export function releaseBlob(sha: string): void {
  const row = blobs.get(sha)
  if (!row) return
  row.n -= 1
  if (row.n > 0) return
  if (row.url) URL.revokeObjectURL(row.url)
  blobs.delete(sha)
}

export function useBlob(sha: string, enabled: boolean): string {
  const [url, setUrl] = useState("")
  useEffect(() => {
    if (!enabled || !sha) return
    let live = true
    void retainBlob(sha).then((next) => { if (live) setUrl(next); else releaseBlob(sha) }).catch(() => { if (live) releaseBlob(sha) })
    return () => { live = false; releaseBlob(sha) }
  }, [sha, enabled])
  return url
}

let keySeq = 0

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
    void uploadFile(file, name, (p) => setItems((curr) => markProgress(curr, key, p))).then((body) => {
      setItems((curr) => markDone(curr, key, body.sha256, body.type))
      say(`${name} attached`)
    }).catch(() => setItems((curr) => markError(curr, key)))
  }
  const addFiles = (list: File[]) => {
    const incoming: IncomingFile[] = []
    for (const file of list) {
      const key = `f${++keySeq}`
      const name = displayName(file)
      files.current.set(key, file)
      const preview = /^image\/(png|jpeg|gif|webp)$/.test(file.type) ? URL.createObjectURL(file) : undefined
      incoming.push({ key, name, size: file.size, type: file.type || "application/octet-stream", preview })
    }
    const result = addIncoming(itemsRef.current, incoming)
    for (const item of incoming) {
      if (!result.items.some((row) => row.key === item.key && row.s === "up") && item.preview) URL.revokeObjectURL(item.preview)
    }
    setItems(result.items)
    for (const text of result.notes) say(text)
    for (const item of result.items) if (item.s === "up" && incoming.some((row) => row.key === item.key)) setTimeout(() => start(item.key, item.name), 0)
  }
  const remove = (key: string) => {
    const item = itemsRef.current.find((row) => row.key === key)
    if (item?.preview) URL.revokeObjectURL(item.preview)
    files.current.delete(key)
    setItems(removeItem(itemsRef.current, key))
    if (item) say(`${item.name} removed`)
  }
  const retry = (key: string) => {
    const item = itemsRef.current.find((row) => row.key === key)
    if (!item) return
    setItems(markRetry(itemsRef.current, key))
    start(key, item.name)
  }
  return { items, setItems, note, say, addFiles, remove, retry }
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
    const has = (event: DragEvent) => [...(event.dataTransfer?.types ?? [])].includes("Files")
    const enter = (event: DragEvent) => {
      if (!has(event)) return
      event.preventDefault()
      if (readOnly) return
      if (++depth === 1) { node.classList.add("is-drop"); node.dataset.drop = label }
    }
    const over = (event: DragEvent) => { if (has(event)) { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = "copy" } }
    const leave = () => { if (depth && --depth === 0) node.classList.remove("is-drop") }
    const drop = (event: DragEvent) => {
      if (!has(event)) return
      event.preventDefault()
      depth = 0
      node.classList.remove("is-drop")
      if (readOnly) { readRef.current(); return }
      addRef.current([...(event.dataTransfer?.files ?? [])])
    }
    const paste = (event: ClipboardEvent) => {
      if (!node.contains(document.activeElement) && document.activeElement !== document.body) return
      const files = [...(event.clipboardData?.files ?? [])]
      const textField = document.activeElement instanceof HTMLElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)
      if (!pasteShouldAttach({ fileCount: files.length, textField, hasPlainText: event.clipboardData?.types.includes("text/plain") ?? false })) return
      event.preventDefault()
      if (readOnly) { readRef.current(); return }
      addRef.current(files)
    }
    const block = (event: DragEvent) => { if (has(event)) event.preventDefault() }
    node.addEventListener("dragenter", enter)
    node.addEventListener("dragover", over)
    node.addEventListener("dragleave", leave)
    node.addEventListener("drop", drop)
    document.addEventListener("paste", paste)
    window.addEventListener("dragover", block)
    window.addEventListener("drop", block)
    return () => {
      node.classList.remove("is-drop")
      node.removeEventListener("dragenter", enter)
      node.removeEventListener("dragover", over)
      node.removeEventListener("dragleave", leave)
      node.removeEventListener("drop", drop)
      document.removeEventListener("paste", paste)
      window.removeEventListener("dragover", block)
      window.removeEventListener("drop", block)
    }
  }, [readOnly, label, watch])
}
