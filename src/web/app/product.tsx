import { useEffect, useRef, useState } from "preact/hooks"
import { domains, getJson, openId, panel, postAction, revision, routeKey, writeMode } from "./data.ts"
import { domainForKind, filePayload } from "./model.ts"
import { toast } from "./ui/toast.tsx"

type Box = HTMLDivElement & { st: string; sel: string; mode: string; kind: string; note: string }

function query(box: Box, narrow: boolean): string {
  const q = new URLSearchParams({ status: box.st, selected: box.sel, mode: box.mode, kind: box.kind })
  if (narrow) q.set("narrow", "1")
  return q.toString()
}

function narrowNow(): boolean {
  return matchMedia("(max-width: 819px)").matches
}

export function SignalsScreen() {
  const ref = useRef<Box>(null)
  const [html, setHtml] = useState("")
  const [n, setN] = useState(0)
  const live = `${revision.value}:${routeKey.value}:${writeMode.value}:${n}`
  useEffect(() => {
    const box = ref.current
    if (!box) return
    let stop = false
    void getJson(`/api/signals/page?${query(box, narrowNow())}`).then((payload) => {
      if (stop || !ref.current) return
      const page = payload as { html?: string; selected?: string }
      if (typeof page.selected === "string") ref.current.sel = page.selected
      const active = document.activeElement
      if (active instanceof HTMLElement && ref.current.contains(active) && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) return
      setHtml(String(page.html ?? ""))
    }).catch(() => { if (!stop) setHtml("") })
    return () => { stop = true }
  }, [live])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const box = ref.current
      const target = event.target instanceof HTMLElement ? event.target : null
      if (!box || (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable))) return
      if (event.metaKey || event.ctrlKey || event.altKey || panel.value || openId.value || box.mode) return
      const key = event.key.toLowerCase()
      const button = box.querySelector<HTMLButtonElement>("[data-create-task]")
      if ((key !== "c" && key !== "d") || !button || button.disabled) return
      event.preventDefault()
      box.kind = "task"
      box.mode = key === "c" ? "create" : "decline"
      setN((value) => value + 1)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
  const act = (event: Event) => {
    const box = ref.current
    const node = (event.target as HTMLElement | null)?.closest("button, [data-id]") as HTMLElement | null
    if (!box || !node || node.hasAttribute("disabled")) return
    const statusId = node.getAttribute("data-status")
    if (statusId) { box.st = statusId; if (narrowNow()) box.sel = ""; setN((value) => value + 1); return }
    if (node.hasAttribute("data-new-signal")) { panel.value = "new"; return }
    if (node.hasAttribute("data-back")) { box.sel = ""; setN((value) => value + 1); return }
    const open = node.getAttribute("data-open")
    if (open) { openId.value = open; return }
    if (node.hasAttribute("data-create-task")) { box.kind = "task"; box.mode = "create"; setN((value) => value + 1); return }
    if (node.hasAttribute("data-decline")) { box.mode = box.mode === "decline" ? "" : "decline"; setN((value) => value + 1); return }
    if (node.hasAttribute("data-close")) { box.mode = ""; setN((value) => value + 1); return }
    const nextKind = node.getAttribute("data-kind")
    if (nextKind) { box.kind = nextKind; setN((value) => value + 1); return }
    const id = node.getAttribute("data-id")
    if (!id) return
    box.sel = id
    if (event instanceof MouseEvent && event.detail === 0) openId.value = id
    setN((value) => value + 1)
  }
  const submit = (event: Event) => {
    const box = ref.current
    const form = event.target instanceof HTMLFormElement ? event.target : null
    if (!box || !form || !box.sel) return
    event.preventDefault()
    const id = box.sel
    if (form.hasAttribute("data-create-form")) {
      const title = String(new FormData(form).get("title") ?? "").trim()
      if (!title) return
      const filed = box.kind === "epic" ? "epic" : "task"
      void postAction(filePayload({ kind: filed, title, body: "", domain: domainForKind(domains.value, filed), refs: [id] })).then((res) => toast(res.status === 202 ? (filed === "epic" ? "Epic filed" : "Task filed") : "Could not file"))
      box.mode = ""
      setN((value) => value + 1)
      return
    }
    const data = new FormData(form)
    const reason = String(data.get("reason") ?? "Not planned")
    const live = (form.querySelector("[data-decline-text]") as HTMLInputElement | null)?.value ?? ""
    const text = (live || box.note || "").trim()
    void postAction({ action: "cancel", id, note: text ? `${reason}: ${text}` : reason }).then((res) => toast(res.status === 202 ? "Declined" : "Could not decline"))
    box.mode = ""
    setN((value) => value + 1)
  }
  const typed = (event: Event) => {
    const box = ref.current
    const target = event.target
    if (box && target instanceof HTMLInputElement && target.hasAttribute("data-decline-text")) box.note = target.value
  }
  return <div class="signal-screen" ref={(node) => { ref.current = node as Box | null; if (ref.current && !ref.current.st) { ref.current.st = "new"; ref.current.sel = ""; ref.current.mode = ""; ref.current.kind = "task"; ref.current.note = "" } }} onClick={act} onInput={typed} onSubmit={submit} dangerouslySetInnerHTML={{ __html: html }} />
}

export function DecisionsScreen() {
  const [html, setHtml] = useState("")
  const [status, setStatus] = useState("")
  const live = `${revision.value}:${routeKey.value}:${status}`
  useEffect(() => {
    let stop = false
    void getJson(`/api/product/decisions/page${status ? `?status=${status}` : ""}`).then((payload) => {
      if (!stop) setHtml(String((payload as { html?: string }).html ?? ""))
    }).catch(() => { if (!stop) setHtml("") })
    return () => { stop = true }
  }, [live])
  const act = (event: Event) => {
    const node = (event.target as HTMLElement | null)?.closest("[data-filter], [data-id]") as HTMLElement | null
    if (!node) return
    if (node.hasAttribute("data-filter")) { setStatus(node.getAttribute("data-filter") ?? ""); return }
    const id = node.getAttribute("data-id")
    if (id && (event.type === "click" || (event instanceof KeyboardEvent && event.key === "Enter"))) openId.value = id
  }
  return <div data-decisions onClick={act} onKeyDown={act} dangerouslySetInnerHTML={{ __html: html }} />
}
