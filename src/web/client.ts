import { ago, depositAtOf, isQueuedStalled, keyAction, kindFromCode, mergeBoardColumns, refreshRelativeLabels, rejectNoteError, rejectSubmission, renderApp, renderBanner, renderComposer, renderNewButton, renderRail, renderRecord, renderStatusPill, renderToast, SCREENS, type InboxOverlay, type OverlayItem } from "./render.ts"
import { iconMarkup } from "./icons.ts"
import { SCHEME_KEY, actionVerb, alreadyQueuedLine, toastExpired, composerOpenId, composerQueuedLine, composerQueuing, composerSubmit, composerTitleError, composerTitle, composerTitleTask, missingTokenText, nextThemeMode, schemeChoice, schemeDarkWord, schemeFromHash, schemeLightWord, schemeSystemWord, schemeToDark, schemeToLight, schemeToSystem, showMore, staleApprovalReason, themeMode, unknownWhen } from "./text.ts"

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
let lastViews: Record<string, unknown> | undefined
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
  if (root && scheme) root.dataset.theme = scheme
  const record = hashParams.get("record")
  pendingRecord = record
}

let pendingRecord: string | null = null
let detailReturn: HTMLElement | null = null
const RAIL_KEY = "openboard-rail"
const kindFromSearch = () => {
  try {
    return new URLSearchParams(location.search).get("kind") || ""
  } catch {
    return ""
  }
}

consumeHash()
const debugLayout = hashParamsOf(location.hash).get("debug") === "layout"
let started = false
let railOpen: boolean | null = null
try {
  const saved = localStorage.getItem(RAIL_KEY)
  if (saved === "0") railOpen = false
  if (saved === "1") railOpen = true
} catch { /* ignore */ }
let toastTimer = 0
let relativeTimer = 0
let inboxOverlay: InboxOverlay | null = null
let overlayReceivedAt = 0
const depositedAtByRequestId = new Map<string, number>()
const refusedById = new Map<string, string>()
const dismissedRefused = new Set<string>()
const optimisticQueued = new Map<string, { requestId: string; action: string; at: number }>()
const needOpen = new Map<string, boolean>()
const drafts = new Map<string, { value: string; start: number | null; end: number | null; focus: boolean }>()
const noteErrors = new Map<string, string>()

function rememberDepositedAt(items: OverlayItem[], receiptNow: number): void {
  for (const item of items) {
    if (item.state !== "queued" || !item.requestId) continue
    if (!depositedAtByRequestId.has(item.requestId)) {
      depositedAtByRequestId.set(item.requestId, depositAtOf(item.ageMs, receiptNow))
    }
  }
}

function pruneDepositedAt(items: OverlayItem[]): void {
  const live = new Set<string>()
  for (const item of items) {
    if (item.state === "queued" && item.requestId) live.add(item.requestId)
  }
  for (const row of optimisticQueued.values()) live.add(row.requestId)
  for (const id of depositedAtByRequestId.keys()) {
    if (!live.has(id)) depositedAtByRequestId.delete(id)
  }
}

function overlayForPaint(): InboxOverlay | null {
  if (!inboxOverlay && !optimisticQueued.size) return inboxOverlay
  const base: InboxOverlay = inboxOverlay ?? { writer: { alive: true }, items: [] }
  const now = Date.now()
  const items = base.items.map((item) => {
    if (item.state !== "queued") return item
    let depositedAt = depositedAtByRequestId.get(item.requestId)
    if (depositedAt === undefined && overlayReceivedAt) {
      depositedAt = depositAtOf(item.ageMs, overlayReceivedAt)
      if (item.requestId) depositedAtByRequestId.set(item.requestId, depositedAt)
    }
    if (depositedAt === undefined) return item
    return { ...item, depositedAt, ageMs: Math.max(0, now - depositedAt) }
  })
  for (const [targetId, row] of optimisticQueued) {
    if (items.some((item) => item.state === "queued" && item.targetId === targetId)) continue
    items.push({
      requestId: row.requestId,
      action: row.action,
      targetId,
      state: "queued",
      depositedAt: row.at,
      ageMs: Math.max(0, now - row.at),
    })
  }
  return { ...base, items }
}

function syncOptimisticFromOverlay(): void {
  if (!inboxOverlay) return
  for (const [targetId] of optimisticQueued) {
    const hit = inboxOverlay.items.find((item) => item.targetId === targetId && (item.state === "queued" || item.state === "refused" || item.state === "done"))
    if (hit) optimisticQueued.delete(targetId)
  }
}

function scheduleRelative(): void {
  window.clearTimeout(relativeTimer)
  if (document.hidden) return
  const now = Date.now()
  const nodes = document.querySelectorAll("time[data-ts]")
  const result = refreshRelativeLabels(nodes, now)
  const overlay = overlayForPaint()
  const writerAlive = overlay?.writer.alive !== false
  const due = (overlay?.items ?? []).some((item) => {
    if (item.state !== "queued") return false
    const depositAt = item.depositedAt ?? (now - item.ageMs)
    const clock = item.depositedAt != null ? item.depositedAt + item.ageMs : now
    return isQueuedStalled(depositAt, clock, writerAlive)
  })
  if (due && document.querySelector(".card.is-queued") && !document.querySelector(".card.is-stalled")) {
    paintLast()
    return
  }
  const delay = result.anyUnder60s ? 1000 : 30_000
  relativeTimer = window.setTimeout(() => scheduleRelative(), delay)
}

function prefersLightNow(): boolean {
  try {
    return window.matchMedia("(prefers-color-scheme: light)").matches
  } catch {
    return false
  }
}

function schemeLabel(): void {
  const button = document.querySelector("[data-theme-toggle]")
  if (!button || button.tagName !== "BUTTON") return
  let stored: string | null = null
  try { stored = localStorage.getItem(SCHEME_KEY) } catch { stored = null }
  const mode = themeMode(stored)
  const label = mode === "light" ? schemeToDark : mode === "dark" ? schemeToSystem : schemeToLight
  const word = mode === "light" ? schemeLightWord : mode === "dark" ? schemeDarkWord : schemeSystemWord
  const icon = mode === "light" ? "sun" : mode === "dark" ? "moon" : "monitor"
  button.setAttribute("aria-label", label)
  button.innerHTML = `${iconMarkup(icon)} <span>${word}</span>`
}

function toggleScheme(): void {
  let stored: string | null = null
  try { stored = localStorage.getItem(SCHEME_KEY) } catch { stored = null }
  const next = nextThemeMode(stored, prefersLightNow())
  document.documentElement.dataset.theme = schemeChoice(next, prefersLightNow())
  try { localStorage.setItem(SCHEME_KEY, next) } catch { void 0 }
  schemeLabel()
}

schemeLabel()
document.querySelector("[data-theme-toggle]")?.addEventListener("click", () => toggleScheme())

function syncKindUrl(): void {
  const url = new URL(location.href)
  if (kind && kind !== "task") url.searchParams.set("kind", kind)
  else url.searchParams.delete("kind")
  history.replaceState(null, "", url.pathname + url.search + location.hash)
}

const searchKind = kindFromSearch()
if (searchKind) kind = searchKind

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
  root?.querySelectorAll("[data-note-error]").forEach((node) => {
    if (!(node instanceof HTMLElement) || node.hidden || !node.textContent) return
    const note = node.closest("form")?.querySelector("textarea[data-note]")
    const key = note instanceof HTMLTextAreaElement ? note.dataset.draft ?? "" : ""
    if (key) noteErrors.set(key, node.textContent)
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
  root?.querySelectorAll("textarea[data-note]").forEach((node) => {
    if (!(node instanceof HTMLTextAreaElement)) return
    const msg = noteErrors.get(node.dataset.draft ?? "")
    if (!msg) return
    node.setAttribute("aria-invalid", "true")
    const err = node.closest("form")?.querySelector("[data-note-error]")
    if (err instanceof HTMLElement) { err.hidden = false; err.textContent = msg }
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
  node.open = railOpen === null ? window.matchMedia("(min-width: 1100px)").matches : railOpen
  node.addEventListener("toggle", () => {
    railOpen = node.open
    try { localStorage.setItem(RAIL_KEY, node.open ? "1" : "0") } catch { /* ignore */ }
  })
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
  if (!statusEl) return
  if (text === "reconnecting") {
    statusEl.innerHTML = renderBanner("reconnecting", bannerWhen)
    return
  }
  if (text === "token missing") {
    statusEl.innerHTML = renderBanner("token missing", bannerWhen)
    return
  }
  const overlay = overlayForPaint()
  const refusedItems = (overlay?.items ?? []).filter((item) => item.state === "refused")
  if (refusedItems.length > 0) {
    statusEl.innerHTML = renderStatusPill({
      severity: "rejected",
      label: `${refusedItems.length} rejected`,
      detail: refusedItems.at(-1)?.error?.message ?? "",
      command: "openboard inbox --clear-rejected",
    })
    return
  }
  if (overlay?.drift) {
    statusEl.innerHTML = renderStatusPill({
      severity: "drift",
      label: "Plugin drift",
      detail: `Installed ${overlay.drift.installed}, CLI ${overlay.drift.current}.`,
      command: "openboard doctor --fix",
    })
    return
  }
  if (text === "journal stopped" || stopped) {
    statusEl.innerHTML = renderBanner("journal stopped", bannerWhen)
    return
  }
  statusEl.innerHTML = renderBanner("live", bannerWhen)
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
  if (title instanceof HTMLInputElement && titleCount) titleCount.textContent = `${[...title.value].length}/200`
  if (body instanceof HTMLTextAreaElement && bodyCount) bodyCount.textContent = `${[...body.value].length}/8000`
  const submit = form.querySelector("[data-compose-submit]")
  if (submit instanceof HTMLButtonElement && title instanceof HTMLInputElement) {
    submit.disabled = !title.value.trim()
  }
  const heading = form.querySelector("#composer-title")
  if (heading) heading.textContent = selectedKind(form) === "task" ? composerTitleTask : composerTitle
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
  setBackdrop(true)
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
  if (!detailEl || detailEl.hasAttribute("hidden")) setBackdrop(false)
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
  const before = new Set(listedRecords(lastViews).map((item) => item.id ?? ""))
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

type Listed = { id?: string; title?: string; kind?: string }

function listedRecords(views: Record<string, unknown> | undefined): Listed[] {
  const board = views?.board as { kind?: string; columns?: { cards?: Listed[] }[] } | undefined
  const needs = views?.needs as { items?: Listed[] } | undefined
  return [
    ...(board?.columns ?? []).flatMap((column) => column.cards ?? []).map((card) => ({ ...card, kind: board?.kind })),
    ...(needs?.items ?? []),
  ]
}

function findQueuedRecord(views: Record<string, unknown> | undefined): string {
  if (!pendingOpen) return ""
  const { kind, title, before } = pendingOpen
  return listedRecords(views).find((item) => item.id && item.kind === kind && item.title === title && !before.has(item.id))?.id ?? ""
}

function paintCompose(write: boolean): void {
  writeMode = write
  if (composeSlot) composeSlot.innerHTML = renderNewButton(write)
  composeSlot?.querySelector("[data-compose-open]")?.addEventListener("click", () => {
    if (writeMode) openComposer()
  })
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
      syncKindUrl()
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
  root?.querySelectorAll("[data-tab]").forEach((node) => {
    node.addEventListener("click", () => {
      const name = (node as HTMLElement).dataset.tab
      const host = node.closest(".panel, #detail, article")
      if (!host || !name) return
      host.querySelectorAll("[data-tab]").forEach((tab) => {
        const on = (tab as HTMLElement).dataset.tab === name
        tab.setAttribute("aria-selected", on ? "true" : "false")
      })
      host.querySelectorAll("[data-tab-panel]").forEach((panel) => {
        if (!(panel instanceof HTMLElement)) return
        panel.hidden = panel.dataset.tabPanel !== name
      })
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
      if (el instanceof HTMLButtonElement && el.disabled) return
      const form = el.closest("form[data-decide]")
      if (form && el.dataset.act) {
        const radio = form.querySelector<HTMLInputElement>(`input[name^="decide-action-"][value="${el.dataset.act}"]`)
        if (radio) radio.checked = true
        form.querySelectorAll("[data-act]").forEach((btn) => {
          if (btn instanceof HTMLButtonElement) btn.setAttribute("aria-pressed", btn === el ? "true" : "false")
        })
      }
      const payload: Record<string, unknown> = { action: el.dataset.act }
      if (el.dataset.target) payload.id = el.dataset.target
      if (el.dataset.role) payload.role = el.dataset.role
      if (el.dataset.phase) payload.seen = { phase: el.dataset.phase, step: el.dataset.step ?? "", pendingHash: el.dataset.hash ?? "" }
      const card = el.closest("article")
      const note = card?.querySelector("textarea[data-note]")
      const noteError = card?.querySelector("[data-note-error]")
      if (el.dataset.act === "reject") {
        const value = note instanceof HTMLTextAreaElement ? note.value : ""
        const decision = rejectSubmission(value)
        if (!decision.post) {
          if (note instanceof HTMLTextAreaElement) {
            note.setAttribute("aria-invalid", "true")
            note.focus()
            if (note.dataset.draft) noteErrors.set(note.dataset.draft, decision.error)
          }
          if (noteError instanceof HTMLElement) {
            noteError.hidden = false
            noteError.textContent = decision.error
          }
          return
        }
      }
      if (note instanceof HTMLTextAreaElement && note.value) payload.note = note.value
      const buttons = card?.querySelectorAll("[data-act]") ?? []
      buttons.forEach((btn) => { if (btn instanceof HTMLButtonElement) btn.disabled = true })
      void postAction(payload).finally(() => {
        buttons.forEach((btn) => { if (btn instanceof HTMLButtonElement) btn.disabled = false })
      })
    })
  })
  root?.querySelectorAll("textarea[data-note]").forEach((node) => {
    node.addEventListener("input", () => {
      if (!(node instanceof HTMLTextAreaElement)) return
      node.removeAttribute("aria-invalid")
      noteErrors.delete(node.dataset.draft ?? "")
      const err = node.closest("form")?.querySelector("[data-note-error]")
      if (err instanceof HTMLElement) { err.hidden = true; err.textContent = "" }
    })
  })
  root?.querySelectorAll('input[name^="decide-action-"]').forEach((node) => {
    node.addEventListener("change", () => {
      if (!(node instanceof HTMLInputElement) || !node.checked) return
      const form = node.closest("form[data-decide]")
      form?.querySelectorAll("[data-act]").forEach((btn) => {
        if (btn instanceof HTMLButtonElement) {
          btn.setAttribute("aria-pressed", btn.dataset.act === node.value ? "true" : "false")
        }
      })
      const hint = form?.querySelector("[data-decide-hint]")
      if (hint instanceof HTMLElement) hint.hidden = true
    })
  })
  root?.querySelectorAll("[data-cancel]").forEach((node) => {
    node.addEventListener("click", () => {
      const id = (node as HTMLElement).dataset.cancel ?? ""
      if (id) void cancelInbox(id)
    })
  })
  root?.querySelectorAll("[data-refused-dismiss]").forEach((node) => {
    node.addEventListener("click", () => {
      const id = (node as HTMLElement).dataset.refusedDismiss ?? ""
      if (id) {
        const hit = inboxOverlay?.items.find((item) => item.targetId === id && item.state === "refused")
        if (hit?.requestId) dismissedRefused.add(hit.requestId)
        refusedById.delete(id)
        paintLast()
      }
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
  let requestId = ""
  let body: { queued?: unknown; requestId?: unknown; error?: unknown; action?: unknown; duplicate?: unknown } = {}
  try { body = await res.json() as typeof body } catch { /* status only */ }
  if (typeof body.queued === "string") queued = body.queued
  if (typeof body.requestId === "string") requestId = body.requestId
  if (res.status === 202 || (res.status === 200 && body.duplicate === true)) {
    outcome = "queued"
    if (id && (action === "approve" || action === "reject" || action === "requeue")) {
      const at = Date.now()
      optimisticQueued.set(id, { requestId: requestId || "optimistic", action, at })
      if (requestId && !depositedAtByRequestId.has(requestId)) depositedAtByRequestId.set(requestId, at)
      refusedById.delete(id)
    }
  } else {
    const code = typeof body.error === "string" ? body.error : String(res.status)
    if (res.status === 401) outcome = "session expired"
    else if (code === "note_required") {
      outcome = code
      const note = id ? document.querySelector(`textarea[data-draft="note:${id}"]`) : null
      const noteError = note?.closest("form")?.querySelector("[data-note-error]")
      const message = rejectNoteError(note instanceof HTMLTextAreaElement ? note.value : "", code)
      if (note instanceof HTMLTextAreaElement) {
        note.setAttribute("aria-invalid", "true")
        note.focus()
        if (message && note.dataset.draft) noteErrors.set(note.dataset.draft, message)
      }
      if (noteError instanceof HTMLElement && message) {
        noteError.hidden = false
        noteError.textContent = message
      }
    } else if (code === "already_queued") {
      const other = typeof body.action === "string" ? body.action : action
      outcome = alreadyQueuedLine(id, actionVerb(other))
    } else if (code === "stale_approval") {
      outcome = staleApprovalReason(id)
      if (id) refusedById.set(id, outcome)
    } else outcome = code
  }
  if (outcome !== "note_required") {
    try {
      await loadInbox()
      await reload()
    } catch { /* keep the action outcome */ }
  }
  if (res.status === 202 || (res.status === 200 && body.duplicate === true)) {
    if (action === "file") {
      clearDraft("file:kind")
      clearDraft("file:title")
      clearDraft("file:body")
    }
    if (id && (action === "approve" || action === "reject" || action === "requeue")) clearDraft(`note:${id}`)
  }
  if (opts.toast !== false && outcome !== "note_required") showToast(action, id, outcome, role)
  return { status: res.status, outcome, queued }
}

async function cancelInbox(requestId: string): Promise<void> {
  if (!token) {
    showToast("cancel", "", "session expired")
    return
  }
  await fetch(`/api/inbox/${encodeURIComponent(requestId)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  })
  for (const [targetId, row] of optimisticQueued) {
    if (row.requestId === requestId) optimisticQueued.delete(targetId)
  }
  await loadInbox()
  await reload()
}

async function loadInbox(): Promise<void> {
  if (!token) return
  try {
    const res = await api("/api/inbox")
    if (!res.ok) return
    inboxOverlay = await res.json() as InboxOverlay
    overlayReceivedAt = Date.now()
    rememberDepositedAt(inboxOverlay.items, overlayReceivedAt)
    pruneDepositedAt(inboxOverlay.items)
    syncOptimisticFromOverlay()
    for (const item of inboxOverlay.items) {
      if (item.state === "refused" && item.targetId && item.error?.message) {
        if (dismissedRefused.has(item.requestId)) continue
        if (!refusedById.has(item.targetId)) refusedById.set(item.targetId, item.error.message)
      }
    }
  } catch { /* keep last overlay */ }
}

function setBackdrop(open: boolean): void {
  const backdrop = document.querySelector("#backdrop")
  if (!(backdrop instanceof HTMLElement)) return
  if (open) backdrop.removeAttribute("hidden")
  else backdrop.setAttribute("hidden", "")
}

function trapFocus(root: HTMLElement, event: KeyboardEvent): void {
  if (event.key !== "Tab") return
  const nodes = [...root.querySelectorAll<HTMLElement>("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])")]
    .filter((node) => !node.hasAttribute("disabled") && node.offsetParent !== null)
  if (!nodes.length) return
  const first = nodes[0]!
  const last = nodes[nodes.length - 1]!
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

function closeDetail() {
  if (detailEl) {
    detailEl.innerHTML = ""
    detailEl.setAttribute("hidden", "")
    detailEl.removeAttribute("aria-modal")
    detailEl.removeAttribute("role")
  }
  setBackdrop(false)
  const params = hashParamsOf(location.hash)
  if (params.has("record")) {
    params.delete("record")
    const rest = params.toString()
    history.pushState(null, "", location.pathname + location.search + (rest ? `#${rest}` : location.hash.includes("debug") ? `#${rest}` : ""))
  }
  pendingRecord = null
  detailReturn?.focus()
  detailReturn = null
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

let lastModel: { views?: Record<string, unknown>; journal?: string; write?: boolean } | undefined
let lastBoard: unknown

function paint(model: { views?: Record<string, unknown>; journal?: string; write?: boolean }, board?: unknown): void {
  lastModel = model
  lastBoard = board
  lastViews = model.views
  captureDrafts(appEl)
  captureDrafts(railEl)
  captureDrafts(composerHost)
  captureNeeds(appEl)
  const write = Boolean(model.write)
  const overlay = overlayForPaint()
  const refused = Object.fromEntries(refusedById)
  paintCompose(write)
  if (board) show(renderApp({ views: { board, needs: model.views?.needs }, journal: model.journal }, screen, refreshedAt, write, overlay, refused, dismissedRefused))
  else show(renderApp(model, screen, refreshedAt, write, overlay, refused, dismissedRefused))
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
  scheduleRelative()
  if (pendingRecord && detailEl?.hasAttribute("hidden")) {
    const id = pendingRecord
    pendingRecord = null
    void openRecord(id)
  }
  probe()
}

function paintLast(): void {
  if (lastModel) paint(lastModel, lastBoard)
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
  await loadInbox()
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
  if (document.activeElement instanceof HTMLElement) detailReturn = document.activeElement
  detailEl.removeAttribute("hidden")
  detailEl.setAttribute("role", "dialog")
  detailEl.setAttribute("aria-modal", "true")
  setBackdrop(true)
  show(renderRecord(await res.json() as Record<string, unknown>), detailEl)
  bind(detailEl)
  const params = hashParamsOf(location.hash)
  if (params.get("record") !== id) {
    params.set("record", id)
    history.pushState(null, "", location.pathname + location.search + `#${params.toString()}`)
  }
  pendingRecord = id
  const closeBtn = detailEl.querySelector<HTMLElement>("[data-back], [data-detail-close]")
  closeBtn?.focus()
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
      else if (part.includes("event: inbox")) {
        const dataLine = part.split("\n").find((line) => line.startsWith("data: "))
        if (dataLine) {
          try {
            inboxOverlay = JSON.parse(dataLine.slice(6)) as InboxOverlay
            overlayReceivedAt = Date.now()
            rememberDepositedAt(inboxOverlay.items, overlayReceivedAt)
            pruneDepositedAt(inboxOverlay.items)
            syncOptimisticFromOverlay()
            paintLast()
          } catch { await loadInbox(); paintLast() }
        } else {
          await loadInbox()
          paintLast()
        }
      } else if (part.includes("event: reset") || part.includes("event: changed")) await reload()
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

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) scheduleRelative()
  else window.clearTimeout(relativeTimer)
})

function typingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable
}

function modalOpen(): boolean {
  const dialog = composerDialog()
  if (dialog?.open) return true
  if (detailEl && !detailEl.hasAttribute("hidden")) return true
  if (helpEl && !helpEl.hasAttribute("hidden")) return true
  return false
}

function runSelectedDecide(form: HTMLFormElement): void {
  const picked = form.querySelector('input[name^="decide-action-"]:checked')
  const hint = form.querySelector("[data-decide-hint]")
  if (!(picked instanceof HTMLInputElement) || !picked.value) {
    if (hint instanceof HTMLElement) hint.hidden = false
    return
  }
  if (hint instanceof HTMLElement) hint.hidden = true
  const btn = form.querySelector(`[data-act="${picked.value}"]`)
  if (btn instanceof HTMLButtonElement) btn.click()
}

document.addEventListener("keydown", (event) => {
  if (detailEl && !detailEl.hasAttribute("hidden")) trapFocus(detailEl as HTMLElement, event)
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault()
    const dialog = composerDialog()
    const fileForm = dialog?.querySelector("form[data-file]")
    if (dialog?.open && fileForm instanceof HTMLFormElement) {
      void submitComposer(fileForm)
      return
    }
    const target = event.target
    const decide = target instanceof HTMLElement ? target.closest("form[data-decide]") : null
    if (decide instanceof HTMLFormElement) runSelectedDecide(decide)
    return
  }
  const action = keyAction(event.key, { typing: typingTarget(event.target), modalOpen: modalOpen() })
  if (action && "close" in action) {
    const dialog = composerDialog()
    if (dialog?.open) {
      closeComposer()
      return
    }
    if (detailEl && !detailEl.hasAttribute("hidden")) {
      closeDetail()
      return
    }
    helpEl?.setAttribute("hidden", "")
    document.querySelector("details.status-pill[open]")?.removeAttribute("open")
    document.querySelector("nav details.more[open]")?.removeAttribute("open")
    return
  }
  if (event.metaKey || event.ctrlKey || event.altKey) return
  if (action && "compose" in action) {
    if (writeMode) {
      event.preventDefault()
      openComposer()
    }
    return
  }
  if (action && "help" in action) {
    if (!helpEl) return
    if (helpEl.hasAttribute("hidden")) helpEl.removeAttribute("hidden")
    else helpEl.setAttribute("hidden", "")
    return
  }
  if (action && "screen" in action) {
    screen = action.screen
    closeDetail()
    void reload()
    return
  }
  if (typingTarget(event.target) || modalOpen()) return
  const index = SCREENS.indexOf(screen)
  if (event.key === "ArrowRight") screen = SCREENS[(index + 1) % SCREENS.length]!
  else if (event.key === "ArrowLeft") screen = SCREENS[(index + SCREENS.length - 1) % SCREENS.length]!
  else return
  void reload()
})

document.querySelector("#backdrop")?.addEventListener("click", () => {
  if (composerDialog()?.open) closeComposer()
  else closeDetail()
})

document.querySelector("#help button")?.addEventListener("click", () => helpEl?.setAttribute("hidden", ""))
toastEl?.addEventListener("click", (event) => {
  const target = event.target
  if (target instanceof HTMLElement && target.closest("[data-toast-close]") && toastEl) toastEl.innerHTML = ""
})

const listen = (globalThis as { addEventListener?: (type: string, cb: () => void) => void }).addEventListener
if (typeof listen === "function") listen("hashchange", () => {
  const before = pendingRecord
  consumeHash()
  if (!token) return
  if (!started) { started = true; void loop(); return }
  if (!pendingRecord && before && detailEl && !detailEl.hasAttribute("hidden")) {
    closeDetail()
    return
  }
  if (pendingRecord) {
    void openRecord(pendingRecord)
    return
  }
  void reload()
})

window.addEventListener("popstate", () => {
  const params = hashParamsOf(location.hash)
  const record = params.get("record")
  if (!record && detailEl && !detailEl.hasAttribute("hidden")) {
    if (detailEl) {
      detailEl.innerHTML = ""
      detailEl.setAttribute("hidden", "")
      detailEl.removeAttribute("aria-modal")
      detailEl.removeAttribute("role")
    }
    setBackdrop(false)
    detailReturn?.focus()
    detailReturn = null
    pendingRecord = null
  } else if (record) void openRecord(record)
})

if (!token) {
  setStatus("token missing")
  if (appEl) appEl.textContent = missingTokenText()
  probe()
} else {
  started = true
  void loadInbox().then(() => loop())
}
