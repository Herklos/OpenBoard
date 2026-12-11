import { ago, kindFromCode, mergeBoardColumns, renderApp, renderBanner, renderComposer, renderNewButton, renderRail, renderRecord, renderToast, SCREENS } from "./render.ts"
import { SCHEME_KEY, toastExpired, composerOpenId, composerQueuedLine, composerQueuing, composerSubmit, composerTitleError, missingTokenText, schemeDarkWord, schemeFromHash, schemeGlyph, schemeLightWord, schemeToDark, schemeToLight, showMore, unknownWhen } from "./text.ts"

const statusEl = document.querySelector("#status")
const appEl = document.querySelector("#app")
const railEl = document.querySelector("#rail")
const detailEl = document.querySelector("#detail")
const helpEl = document.querySelector("#help")
const probeEl = document.querySelector("#layout-probe")
const toastEl = document.querySelector("#toast")
const composeSlot = document.querySelector("#compose-slot")
const composerHost = document.querySelector("#composer-host")
let token = sessionStorage.getItem("openboard-token") ?? ""
let writeMode = false
let screen: (typeof SCREENS)[number] = "needs"
let kind = "task"
let seq = 0
let stopped = false
let bannerWhen = ""
let refreshedAt = 0
const seenEvents = new Set<string>()
let primed = false
let pendingOpen: { kind: string; title: string; before: Set<string> } | null = null

function hashParamsOf(hash: string): URLSearchParams {
  return new URLSearchParams(hash.replace(/^#/, ""))
}

function consumeHash(): void {
  const hashParams = hashParamsOf(location.hash)
  const scheme = schemeFromHash(location.hash)
  const compactMatch = /^#t=([^&]*)/.exec(location.hash)
  const legacyMatch = /^#token=([^&]*)/.exec(location.hash)
  const hashToken = (compactMatch?.[1] ? decodeURIComponent(compactMatch[1]) : "")
    || (legacyMatch?.[1] ? decodeURIComponent(legacyMatch[1]) : "")
    || hashParams.get("t")
    || hashParams.get("token")
  let dirty = false
  if (hashToken) {
    token = hashToken
    sessionStorage.setItem("openboard-token", token)
    hashParams.delete("t")
    hashParams.delete("token")
    dirty = true
  }
  if (hashParams.has("write")) {
    hashParams.delete("write")
    dirty = true
  }
  if (dirty) {
    const rest = hashParams.toString()
    history.replaceState(null, "", location.pathname + location.search + (rest ? `#${rest}` : ""))
  }
  const root = document.documentElement
  if (root && scheme) root.dataset.scheme = scheme
}

consumeHash()
const debugLayout = hashParamsOf(location.hash).get("debug") === "layout"
let started = false
let railOpen: boolean | null = null
let toastTimer = 0
const needOpen = new Map<string, boolean>()
const drafts = new Map<string, { value: string; start: number | null; end: number | null; focus: boolean }>()

function schemeLabel(): void {
  const button = document.querySelector("[data-scheme-toggle]")
  if (!button || button.tagName !== "BUTTON") return
  const light = document.documentElement.dataset.scheme === "light"
  button.setAttribute("aria-label", light ? schemeToDark : schemeToLight)
  button.textContent = `${schemeGlyph} ${light ? schemeDarkWord : schemeLightWord}`
}

function toggleScheme(): void {
  const next = document.documentElement.dataset.scheme === "light" ? "dark" : "light"
  document.documentElement.dataset.scheme = next
  try { localStorage.setItem(SCHEME_KEY, next) } catch { void 0 }
  schemeLabel()
}

schemeLabel()
document.querySelector("[data-scheme-toggle]")?.addEventListener("click", () => toggleScheme())

function fieldValue(node: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): { value: string; start: number | null; end: number | null } {
  if (node instanceof HTMLSelectElement) return { value: node.value, start: null, end: null }
  return { value: node.value, start: node.selectionStart, end: node.selectionEnd }
}

function captureDrafts(root: ParentNode | null): void {
  const active = document.activeElement
  root?.querySelectorAll("[data-draft]").forEach((node) => {
    if (!(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement)) return
    const key = node.dataset.draft ?? ""
    if (node instanceof HTMLInputElement && node.type === "radio") {
      if (node.checked) drafts.set(key, { value: node.value, start: null, end: null, focus: node === active })
      return
    }
    const field = fieldValue(node)
    drafts.set(key, { ...field, focus: node === active })
  })
}

function restoreDrafts(root: ParentNode | null): void {
  root?.querySelectorAll("[data-draft]").forEach((node) => {
    if (!(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement)) return
    const saved = drafts.get(node.dataset.draft ?? "")
    if (!saved) return
    if (node instanceof HTMLInputElement && node.type === "radio") {
      node.checked = node.value === saved.value
      if (saved.focus && node.checked) node.focus()
      return
    }
    node.value = saved.value
    if (!saved.focus) return
    node.focus()
    if (!(node instanceof HTMLSelectElement) && saved.start !== null && saved.end !== null) node.setSelectionRange(saved.start, saved.end)
  })
}

function captureNeeds(root: ParentNode | null): void {
  root?.querySelectorAll("details[data-need]").forEach((node) => {
    if (node instanceof HTMLDetailsElement) needOpen.set(node.dataset.need ?? "", node.open)
  })
}

function applyNeeds(root: ParentNode | null): void {
  root?.querySelectorAll("details[data-need]").forEach((node) => {
    if (!(node instanceof HTMLDetailsElement)) return
    const id = node.dataset.need ?? ""
    if (needOpen.has(id)) node.open = needOpen.get(id)!
    node.addEventListener("toggle", () => needOpen.set(id, node.open))
  })
}

function applyRail(): void {
  const node = railEl?.querySelector("details.rail")
  if (!(node instanceof HTMLDetailsElement)) return
  const wide = window.matchMedia("(min-width: 1100px)").matches
  node.open = wide ? true : railOpen === null ? false : railOpen
  node.addEventListener("toggle", () => { railOpen = node.open })
}

function showToast(action: string, id: string, outcome: string, role = ""): void {
  if (!toastEl) return
  toastEl.innerHTML = renderToast(action, id, outcome, role)
  window.clearTimeout(toastTimer)
  if (outcome === "queued") toastTimer = window.setTimeout(() => { if (toastEl) toastEl.innerHTML = "" }, 12_000)
}

function clearDraft(key: string): void {
  drafts.delete(key)
  document.querySelectorAll(`[data-draft="${key}"]`).forEach((node) => {
    if (node instanceof HTMLInputElement && node.type === "radio") {
      node.checked = node.value === "spec_row"
      return
    }
    if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) node.value = ""
    if (node instanceof HTMLSelectElement) node.selectedIndex = 0
  })
}

function setStatus(text: string) {
  if (text === "live" && refreshedAt) bannerWhen = ago((Date.now() - refreshedAt) / 1000)
  if (statusEl) statusEl.innerHTML = renderBanner(text, bannerWhen)
}

function show(html: string, target: Element | null = appEl) {
  if (target) target.innerHTML = html
}

function composerDialog(): HTMLDialogElement | null {
  const node = document.querySelector("#composer")
  if (!node || node.tagName !== "DIALOG") return null
  return node as HTMLDialogElement
}

function selectedKind(form: HTMLFormElement): string {
  const picked = form.querySelector('input[name="kind"]:checked')
  return picked instanceof HTMLInputElement ? picked.value : "spec_row"
}

function updateComposerHint(form: HTMLFormElement): void {
  const kind = selectedKind(form)
  form.querySelectorAll("[data-compose-hint]").forEach((node) => {
    if (!(node instanceof HTMLElement)) return
    node.hidden = node.dataset.composeHint !== kind
  })
}

function updateCounts(form: HTMLFormElement): void {
  const title = form.querySelector('input[name="title"]')
  const body = form.querySelector('textarea[name="body"]')
  const titleCount = form.querySelector('[data-count="title"]')
  const bodyCount = form.querySelector('[data-count="body"]')
  if (title instanceof HTMLInputElement && titleCount) titleCount.textContent = `${[...title.value].length}/240`
  if (body instanceof HTMLTextAreaElement && bodyCount) bodyCount.textContent = `${[...body.value].length}/4000`
}

function setComposerMode(form: HTMLFormElement, mode: "edit" | "success"): void {
  const body = form.querySelector(".composer-body")
  const success = form.querySelector("[data-compose-success]")
  const actions = form.querySelector("[data-compose-actions]")
  if (body instanceof HTMLElement) body.hidden = mode === "success"
  if (success instanceof HTMLElement) success.hidden = mode !== "success"
  if (actions instanceof HTMLElement) actions.hidden = mode === "success"
}

function resetComposer(form: HTMLFormElement): void {
  clearDraft("file:kind")
  clearDraft("file:title")
  clearDraft("file:body")
  const title = form.querySelector('input[name="title"]')
  const body = form.querySelector('textarea[name="body"]')
  const err = form.querySelector("[data-compose-error]")
  const titleErr = form.querySelector("[data-compose-title-error]")
  if (title instanceof HTMLInputElement) {
    title.value = ""
    title.removeAttribute("aria-invalid")
  }
  if (body instanceof HTMLTextAreaElement) body.value = ""
  form.querySelectorAll('input[name="kind"]').forEach((node) => {
    if (node instanceof HTMLInputElement) node.checked = node.value === "spec_row"
  })
  if (err instanceof HTMLElement) { err.hidden = true; err.textContent = "" }
  if (titleErr instanceof HTMLElement) titleErr.hidden = true
  const openBtn = form.querySelector("[data-compose-open-id]")
  if (openBtn instanceof HTMLButtonElement) { openBtn.hidden = true; openBtn.textContent = ""; delete openBtn.dataset.id }
  const queuedName = form.querySelector("[data-compose-queued-name]")
  if (queuedName) queuedName.textContent = ""
  const queuedLine = form.querySelector("[data-compose-queued-line]")
  if (queuedLine) queuedLine.textContent = ""
  const submit = form.querySelector("[data-compose-submit]")
  if (submit instanceof HTMLButtonElement) { submit.disabled = false; submit.textContent = composerSubmit }
  setComposerMode(form, "edit")
  updateComposerHint(form)
  updateCounts(form)
  pendingOpen = null
}

function openComposer(): void {
  if (!writeMode) return
  ensureComposer()
  const dialog = composerDialog()
  const form = dialog?.querySelector("form[data-file]")
  if (!(dialog && form instanceof HTMLFormElement) || dialog.open) return
  setComposerMode(form, "edit")
  if (typeof dialog.showModal === "function") dialog.showModal()
  else dialog.setAttribute("open", "")
  const title = form.querySelector('input[name="title"]')
  if (title instanceof HTMLInputElement) title.focus()
}

function closeComposer(): void {
  const dialog = composerDialog()
  if (!dialog) return
  if (typeof dialog.close === "function") dialog.close()
  else dialog.removeAttribute("open")
}

function ensureComposer(): void {
  if (!composerHost) return
  if (!composerHost.querySelector("#composer")) {
    composerHost.innerHTML = renderComposer()
    bindComposer(composerHost)
  }
}

function bindComposer(root: ParentNode): void {
  const form = root.querySelector("form[data-file]")
  if (!(form instanceof HTMLFormElement)) return
  updateComposerHint(form)
  updateCounts(form)
  form.querySelectorAll('input[name="kind"]').forEach((node) => {
    node.addEventListener("change", () => updateComposerHint(form))
  })
  form.querySelector('input[name="title"]')?.addEventListener("input", () => {
    updateCounts(form)
    const title = form.querySelector('input[name="title"]')
    const titleErr = form.querySelector("[data-compose-title-error]")
    if (title instanceof HTMLInputElement && title.value.trim()) {
      title.removeAttribute("aria-invalid")
      if (titleErr instanceof HTMLElement) titleErr.hidden = true
    }
  })
  form.querySelector('textarea[name="body"]')?.addEventListener("input", () => updateCounts(form))
  root.querySelectorAll("[data-compose-close]").forEach((node) => {
    node.addEventListener("click", () => closeComposer())
  })
  root.querySelector("[data-compose-another]")?.addEventListener("click", () => {
    resetComposer(form)
    const title = form.querySelector('input[name="title"]')
    if (title instanceof HTMLInputElement) title.focus()
  })
  root.querySelector("[data-compose-open-id]")?.addEventListener("click", () => {
    const btn = root.querySelector("[data-compose-open-id]")
    const id = btn instanceof HTMLElement ? btn.dataset.id : ""
    if (id) {
      closeComposer()
      void openRecord(id)
    }
  })
  form.addEventListener("submit", (event) => {
    event.preventDefault()
    void submitComposer(form)
  })
}

let filing = false

async function submitComposer(form: HTMLFormElement): Promise<void> {
  if (filing) return
  const title = form.querySelector('input[name="title"]')
  const body = form.querySelector('textarea[name="body"]')
  const titleErr = form.querySelector("[data-compose-title-error]")
  const err = form.querySelector("[data-compose-error]")
  const submit = form.querySelector("[data-compose-submit]")
  if (!(title instanceof HTMLInputElement) || !(body instanceof HTMLTextAreaElement)) return
  if (!title.value.trim()) {
    title.setAttribute("aria-invalid", "true")
    if (titleErr instanceof HTMLElement) {
      titleErr.hidden = false
      titleErr.textContent = composerTitleError
    }
    title.focus()
    return
  }
  if (err instanceof HTMLElement) { err.hidden = true; err.textContent = "" }
  if (submit instanceof HTMLButtonElement) { submit.disabled = true; submit.textContent = composerQueuing }
  const kindValue = selectedKind(form)
  const titleValue = title.value
  const before = collectRecordKeys()
  filing = true
  const res = await postAction({ action: "file", kind: kindValue, title: titleValue, body: body.value }, { toast: false })
    .catch(() => ({ status: 0, outcome: "network error", queued: "" }))
    .finally(() => { filing = false })
  if (res.status === 202) {
    const queued = res.queued ?? ""
    const cleanTitle = titleValue.replace(/\p{Cc}+/gu, " ").trim()
    const queuedName = form.querySelector("[data-compose-queued-name]")
    if (queuedName) queuedName.textContent = queued
    const queuedLine = form.querySelector("[data-compose-queued-line]")
    if (queuedLine) queuedLine.textContent = composerQueuedLine(kindValue, cleanTitle)
    pendingOpen = { kind: kindValue, title: cleanTitle, before }
    setComposerMode(form, "success")
    if (submit instanceof HTMLButtonElement) { submit.disabled = false; submit.textContent = composerSubmit }
    return
  }
  if (submit instanceof HTMLButtonElement) { submit.disabled = false; submit.textContent = composerSubmit }
  if (err instanceof HTMLElement) {
    err.hidden = false
    err.textContent = res.outcome === "session expired" ? toastExpired : res.outcome
  }
}

function collectRecordKeys(): Set<string> {
  const keys = new Set<string>()
  document.querySelectorAll("[data-id]").forEach((node) => {
    const id = (node as HTMLElement).dataset.id
    if (id) keys.add(id)
  })
  return keys
}

function findQueuedRecord(views: Record<string, unknown> | undefined): string {
  if (!pendingOpen || !views) return ""
  const board = views.board as { columns?: { cards?: { id?: string; title?: string; kind?: string }[] }[] } | undefined
  const cards = (board?.columns ?? []).flatMap((column) => column.cards ?? [])
  for (const card of cards) {
    if (!card.id || pendingOpen.before.has(card.id)) continue
    if (card.title === pendingOpen.title && (!card.kind || card.kind === pendingOpen.kind)) return card.id
  }
  const needs = views.needs as { items?: { id?: string; title?: string; kind?: string }[] } | undefined
  for (const item of needs?.items ?? []) {
    if (!item.id || pendingOpen.before.has(item.id)) continue
    if (item.title === pendingOpen.title && (!item.kind || item.kind === pendingOpen.kind)) return item.id
  }
  return ""
}

function paintCompose(write: boolean): void {
  writeMode = write
  if (composeSlot) composeSlot.innerHTML = renderNewButton(write)
  composeSlot?.querySelector("[data-compose-open]")?.addEventListener("click", () => openComposer())
  if (write) ensureComposer()
  else {
    closeComposer()
    if (composerHost) composerHost.innerHTML = ""
  }
}

function bind(root: ParentNode | null) {
  root?.querySelectorAll("[data-screen]").forEach((node) => {
    node.addEventListener("click", () => {
      const name = (node as HTMLElement).dataset.screen
      if (SCREENS.includes(name as (typeof SCREENS)[number])) {
        screen = name as (typeof SCREENS)[number]
        void reload()
      }
    })
  })
  root?.querySelectorAll("[data-kind]").forEach((node) => {
    node.addEventListener("click", () => {
      kind = kindFromCode((node as HTMLElement).dataset.kind || "0")
      void reload()
    })
  })
  root?.querySelectorAll("[data-id]").forEach((node) => {
    node.addEventListener("click", (event) => {
      event.stopPropagation()
      const id = (node as HTMLElement).dataset.id
      if (id) void openRecord(id)
    })
  })
  root?.querySelectorAll("[data-more]").forEach((node) => {
    node.addEventListener("click", () => {
      const col = (node as HTMLElement).closest(".col")
      const hidden = [...(col?.querySelectorAll("article[hidden]") ?? [])].slice(0, 50)
      for (const el of hidden) el.removeAttribute("hidden")
      const left = col?.querySelectorAll("article[hidden]").length ?? 0
      if (!left) node.remove()
      else node.textContent = showMore(Math.min(50, left))
    })
  })
  root?.querySelectorAll("[data-copy]").forEach((node) => {
    node.addEventListener("click", async () => {
      const text = (node as HTMLElement).dataset.copy ?? ""
      try {
        await navigator.clipboard.writeText(text)
      } catch {
        const code = (node as HTMLElement).parentElement?.querySelector("code")
        const sel = window.getSelection()
        if (code && sel) {
          const range = document.createRange()
          range.selectNodeContents(code)
          sel.removeAllRanges()
          sel.addRange(range)
        }
      }
    })
  })
  root?.querySelectorAll("[data-back]").forEach((node) => {
    node.addEventListener("click", () => closeDetail())
  })
  root?.querySelectorAll("[data-act]").forEach((node) => {
    node.addEventListener("click", () => {
      const el = node as HTMLElement
      const payload: Record<string, unknown> = { action: el.dataset.act }
      if (el.dataset.target) payload.id = el.dataset.target
      if (el.dataset.role) payload.role = el.dataset.role
      if (el.dataset.phase) payload.seen = { phase: el.dataset.phase, step: el.dataset.step ?? "", pendingHash: el.dataset.hash ?? "" }
      const note = el.closest("article")?.querySelector("textarea[data-note]")
      if (note instanceof HTMLTextAreaElement && note.value) payload.note = note.value
      void postAction(payload)
    })
  })
  root?.querySelectorAll("form[data-decide]").forEach((node) => {
    node.addEventListener("submit", (event) => event.preventDefault())
  })
}

async function postAction(payload: Record<string, unknown>, opts: { toast?: boolean } = {}): Promise<{ status: number; outcome: string; queued?: string }> {
  const action = String(payload.action ?? "")
  const id = String(payload.id ?? "")
  const role = String(payload.role ?? "")
  if (!token) {
    if (opts.toast !== false) showToast(action, id, "session expired", role)
    return { status: 401, outcome: "session expired" }
  }
  const res = await fetch("/api/action", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })
  let outcome = "queued"
  let queued = ""
  if (res.status !== 202) {
    let code = String(res.status)
    try {
      const body = await res.json() as { error?: unknown }
      if (typeof body.error === "string") code = body.error
    } catch { /* status only */ }
    outcome = res.status === 401 ? "session expired" : code
  } else {
    try {
      const body = await res.json() as { queued?: unknown }
      if (typeof body.queued === "string") queued = body.queued
    } catch { /* ignore */ }
  }
  await reload()
  if (res.status === 202) {
    if (action === "file") {
      clearDraft("file:kind")
      clearDraft("file:title")
      clearDraft("file:body")
    }
    if (id && (action === "approve" || action === "reject" || action === "requeue")) clearDraft(`note:${id}`)
  }
  if (opts.toast !== false) showToast(action, id, outcome, role)
  return { status: res.status, outcome, queued }
}

function closeDetail() {
  if (detailEl) {
    detailEl.innerHTML = ""
    detailEl.setAttribute("hidden", "")
  }
}

function markFresh() {
  appEl?.querySelectorAll("[data-event]").forEach((node) => {
    const key = (node as HTMLElement).dataset.event ?? ""
    if (primed && key && !seenEvents.has(key)) node.classList.add("fresh")
    if (key) seenEvents.add(key)
  })
  primed = true
}

function insideScroll(el: Element): boolean {
  let node = el.parentElement
  while (node) {
    const computed = getComputedStyle(node)
    if (/(auto|scroll)/.test(computed.overflowX) || /(auto|scroll)/.test(computed.overflowY)) {
      const rect = node.getBoundingClientRect()
      if (rect.left >= -1 && rect.right <= window.innerWidth + 1) return true
    }
    node = node.parentElement
  }
  return false
}

function selectorOf(el: Element): string {
  const id = (el as HTMLElement).id ? `#${(el as HTMLElement).id}` : ""
  const cls = [...el.classList].slice(0, 2).map((name) => `.${name}`).join("")
  return `${el.tagName.toLowerCase()}${id}${cls}`
}

function probe() {
  if (!debugLayout || !probeEl) return
  const overflowing: string[] = []
  const smallTargets: string[] = []
  document.querySelectorAll("body *").forEach((el) => {
    const box = el as HTMLElement
    if (box.id === "layout-probe" || box.closest("#layout-probe") || box.closest("[hidden]")) return
    const rect = box.getBoundingClientRect()
    if (rect.width > 0 && (rect.left < -1 || rect.right > window.innerWidth + 1) && !insideScroll(box) && overflowing.length < 20) overflowing.push(selectorOf(box))
  })
  document.querySelectorAll("nav button, button, summary, .chip").forEach((el) => {
    const box = el as HTMLElement
    if (box.offsetParent === null && getComputedStyle(box).position !== "fixed") return
    if ((box.offsetWidth > 0 && box.offsetWidth < 44) || (box.offsetHeight > 0 && box.offsetHeight < 44)) {
      if (smallTargets.length < 20) smallTargets.push(selectorOf(box))
    }
  })
  probeEl.textContent = JSON.stringify({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    overflowing,
    smallTargets,
  })
}

async function api(path: string): Promise<Response> {
  return fetch(path, { headers: { Authorization: `Bearer ${token}` } })
}

function latestAge(views: Record<string, unknown> | undefined): string {
  const events = (views?.activity as { events?: { ts?: string }[] } | undefined)?.events ?? []
  let best = 0
  for (const event of events) {
    const parsed = Date.parse(event.ts ?? "")
    if (Number.isFinite(parsed) && parsed > best) best = parsed
  }
  if (!best) return unknownWhen
  return ago((Date.now() - best) / 1000)
}

type BoardBody = { columns?: { id: string; cards?: Record<string, unknown>[]; truncated?: boolean }[]; truncated?: boolean }

async function kindBoards(): Promise<{ unauthorized: boolean; counts: Record<string, number>; byKind: Record<string, BoardBody> }> {
  const keys = ["task", "spec_row", "epic", "milestone", "roadmap_phase", "release", "bug", "risk", "idea"]
  const rows = await Promise.all(keys.map(async (name) => {
    const res = await api(`/api/view/board?kind=${encodeURIComponent(name)}`)
    if (res.status === 401) return { name, unauthorized: true, n: 0, body: null as BoardBody | null }
    if (!res.ok) return { name, unauthorized: false, n: 0, body: null as BoardBody | null }
    const body = await res.json() as BoardBody
    const n = (body.columns ?? []).reduce((sum, column) => sum + (column.cards?.length ?? 0), 0)
    return { name, unauthorized: false, n, body }
  }))
  const byKind: Record<string, BoardBody> = {}
  for (const row of rows) if (row.body) byKind[row.name] = row.body
  return {
    unauthorized: rows.some((row) => row.unauthorized),
    counts: Object.fromEntries(rows.map((row) => [row.name, row.n])),
    byKind,
  }
}

function paint(model: { views?: Record<string, unknown>; journal?: string; write?: boolean }, board?: unknown): void {
  captureDrafts(appEl)
  captureDrafts(railEl)
  captureDrafts(composerHost)
  captureNeeds(appEl)
  const write = Boolean(model.write)
  paintCompose(write)
  if (board) show(renderApp({ views: { board, needs: model.views?.needs }, journal: model.journal }, screen, refreshedAt, write))
  else show(renderApp(model, screen, refreshedAt, write))
  show(renderRail(model.views?.agents as { roles?: Record<string, unknown>[] } | undefined, write), railEl)
  restoreDrafts(appEl)
  restoreDrafts(railEl)
  restoreDrafts(composerHost)
  applyNeeds(appEl)
  applyRail()
  if (window.matchMedia("(min-width: 721px)").matches) {
    appEl?.querySelectorAll("details.col:not(.col-empty)").forEach((node) => node.setAttribute("open", ""))
  }
  bind(appEl)
  bind(railEl)
  if (pendingOpen) {
    const id = findQueuedRecord(model.views)
    if (id) {
      const form = composerDialog()?.querySelector("form[data-file]")
      const openBtn = form?.querySelector("[data-compose-open-id]")
      if (openBtn instanceof HTMLButtonElement) {
        openBtn.hidden = false
        openBtn.dataset.id = id
        openBtn.textContent = composerOpenId(id)
      }
    }
  }
  markFresh()
  probe()
}

async function reload() {
  if (screen !== "board") {
    const res = await api(`/api/view/${screen}`)
    if (res.status === 401) { setStatus("token missing"); return }
  }
  const snapRes = await api("/api/snapshot")
  if (snapRes.status === 401) { setStatus("token missing"); return }
  const snap = await snapRes.json() as { seq: number; journal: string; write?: boolean; views: Record<string, unknown> }
  seq = snap.seq
  stopped = snap.journal === "stopped"
  refreshedAt = Date.now()
  bannerWhen = stopped ? latestAge(snap.views) : ago(0)
  setStatus(stopped ? "journal stopped" : "live")
  if (screen === "board") {
    const loaded = await kindBoards()
    if (loaded.unauthorized) { setStatus("token missing"); return }
    const present = Object.entries(loaded.byKind).filter(([name]) => (loaded.counts[name] ?? 0) > 0).map(([, body]) => body)
    const source = kind === "all" ? mergeBoardColumns(present) : (loaded.byKind[kind] ?? { columns: [] })
    const board = { ...source, counts: loaded.counts, kind }
    paint(snap, board)
  } else paint(snap)
}

async function openRecord(id: string) {
  const res = await api(`/api/record/${encodeURIComponent(id)}`)
  if (!res.ok || !detailEl) return
  detailEl.removeAttribute("hidden")
  show(renderRecord(await res.json() as Record<string, unknown>), detailEl)
  bind(detailEl)
  probe()
}

async function stream() {
  const res = await fetch(`/api/stream?after=${seq}`, { headers: { Authorization: `Bearer ${token}`, "Last-Event-ID": String(seq) } })
  if (!res.ok || !res.body) { setStatus("reconnecting"); return }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ""
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) break
    buf += decoder.decode(chunk.value, { stream: true })
    const parts = buf.split("\n\n")
    buf = parts.pop() ?? ""
    for (const part of parts) {
      if (part.includes("event: error")) setStatus("reconnecting")
      else if (part.includes("event: reset") || part.includes("event: changed")) await reload()
    }
  }
}

async function loop() {
  for (;;) {
    try {
      await reload()
      await stream()
    } catch { /* reconnect below */ }
    setStatus("reconnecting")
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
}

setInterval(() => {
  if (!stopped && refreshedAt) setStatus("live")
}, 1000)

function typingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    const dialog = composerDialog()
    if (dialog?.open) {
      closeComposer()
      return
    }
    closeDetail()
    helpEl?.setAttribute("hidden", "")
    return
  }
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    const dialog = composerDialog()
    const form = dialog?.querySelector("form[data-file]")
    if (dialog?.open && form instanceof HTMLFormElement) {
      event.preventDefault()
      void submitComposer(form)
    }
    return
  }
  if (typingTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return
  if (event.key === "n" || event.key === "N") {
    if (writeMode) {
      event.preventDefault()
      openComposer()
    }
    return
  }
  if (event.key === "?") {
    if (!helpEl) return
    if (helpEl.hasAttribute("hidden")) helpEl.removeAttribute("hidden")
    else helpEl.setAttribute("hidden", "")
    return
  }
  if (event.key >= "1" && event.key <= "8") {
    screen = SCREENS[Number(event.key) - 1]!
    closeDetail()
    void reload()
    return
  }
  const index = SCREENS.indexOf(screen)
  if (event.key === "ArrowRight") screen = SCREENS[(index + 1) % SCREENS.length]!
  else if (event.key === "ArrowLeft") screen = SCREENS[(index + SCREENS.length - 1) % SCREENS.length]!
  else return
  void reload()
})

document.querySelector("#help button")?.addEventListener("click", () => helpEl?.setAttribute("hidden", ""))
toastEl?.addEventListener("click", (event) => {
  const target = event.target
  if (target instanceof HTMLElement && target.closest("[data-toast-close]") && toastEl) toastEl.innerHTML = ""
})

const listen = (globalThis as { addEventListener?: (type: string, cb: () => void) => void }).addEventListener
if (typeof listen === "function") listen("hashchange", () => {
  consumeHash()
  if (!token) return
  if (!started) { started = true; void loop() }
  else void reload()
})

if (!token) {
  setStatus("token missing")
  if (appEl) appEl.textContent = missingTokenText()
  probe()
} else {
  started = true
  void loop()
}
