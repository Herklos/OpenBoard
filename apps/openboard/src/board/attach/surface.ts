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

export function bindSurfaceFiles(
  host: HTMLElement,
  opts: {
    readOnly: () => boolean
    onFiles: (files: File[]) => void
    onReadOnly?: () => void
  },
): () => void {
  const node = host.closest(".dialog, .drawer")
  if (!(node instanceof HTMLElement)) return () => {}
  let depth = 0
  const on = (event: Event) => {
    if (event.type === "paste") {
      const clip = event as ClipboardEvent
      const el = document.activeElement
      const list = [...(clip.clipboardData?.files ?? [])]
      const textField = el instanceof HTMLElement && /^(INPUT|TEXTAREA)$/.test(el.tagName)
      const hasPlainText = Boolean(clip.clipboardData?.types.includes("text/plain"))
      if ((!node.contains(el) && el !== document.body) || !pasteShouldAttach({ fileCount: list.length, textField, hasPlainText })) return
      clip.preventDefault()
      if (opts.readOnly()) opts.onReadOnly?.()
      else opts.onFiles(list.map((file) => new File([file], displayName(file), { type: file.type })))
      return
    }
    const drag = event as DragEvent
    if (![...(drag.dataTransfer?.types ?? [])].includes("Files")) return
    if (event.type !== "dragleave") drag.preventDefault()
    if (event.currentTarget !== node) return
    if (event.type === "dragenter" && !opts.readOnly() && ++depth === 1) {
      node.classList.add("is-drop")
      node.dataset.drop = host.dataset.drop || ""
    } else if (event.type === "dragleave") {
      if (depth && --depth === 0) node.classList.remove("is-drop")
    } else if (event.type === "dragover" && drag.dataTransfer) {
      drag.dataTransfer.dropEffect = "copy"
    } else if (event.type === "drop") {
      depth = 0
      node.classList.remove("is-drop")
      const list = [...(drag.dataTransfer?.files ?? [])]
      if (opts.readOnly()) opts.onReadOnly?.()
      else opts.onFiles(list.map((file) => new File([file], displayName(file), { type: file.type })))
    }
  }
  const spec: [EventTarget, string][] = [
    [node, "dragenter"], [node, "dragover"], [node, "dragleave"], [node, "drop"],
    [document, "paste"], [document, "dragover"], [document, "drop"],
  ]
  for (const [target, type] of spec) target.addEventListener(type, on)
  return () => {
    node.classList.remove("is-drop")
    for (const [target, type] of spec) target.removeEventListener(type, on)
  }
}
