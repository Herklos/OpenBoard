import { ago, activityEventKey, copyBlock, countNewActivity, decideShortcut, depositAtOf, esc, isQueuedStalled, jumpQuery, keyAction, KIND_KEYS, kindFromCode, mergeBoardColumns, mergeRefusedIntoActivity, navOverflowOrder, nextListCursor, openListItem, paintListCursor, refreshRelativeLabels, rejectNoteError, renderApp, renderBanner, renderComposer, renderDomainSwitcher, renderNewButton, renderRecord, renderSessionDrawer, renderStatusPill, renderToast, resolveBoardKind, SCREENS, needsCounts, screenAlias, selectDecide, type DomainInfo, type DomainScreen, type FeedChip, type InboxOverlay, type JumpItem, type OverlayItem, type RecordRow } from "./render.ts"
import { iconMarkup } from "./icons.ts"
import { ACTIVITY_LIMIT, SCHEME_KEY, canonicalDomain, actionVerb, alreadyQueuedLine, authOrRun, authPasteHint, toastExpired, composerHeading, composerKindLabel, composerOpenId, composerParentLine, composerQueuedLine, composerQueuing, composerSubmit, composerTitleError, invalidTokenText, missingTokenText, nextThemeMode, pasteUrlLabel, pasteUrlSubmit, schemeChoice, schemeFromHash, schemeToDark, schemeToLight, schemeToSystem, searchLoadedLabel, showMore, staleApprovalReason, themeMode, tokenFromPastedUrl, unknownWhen } from "./text.ts"

import { domainLabel, globalHome, homeHref, resolveNew } from "./domains.ts"
import { agentsBody, type AgentsView } from "./ui/agents.ts"
import { h } from "./ui/dom.ts"
import { drawer } from "./ui/drawer.ts"
import { home, type Chat, type ListedProposal, type Pulse } from "./ui/home.ts"
import { HOME, SCREEN_LABEL, moreLabel } from "./text.ts"

declare const FILE_KINDS: readonly string[]

const statusEl = document.querySelector("#status")
const appEl = document.querySelector("#app")
const agentsOpener = document.querySelector<HTMLButtonElement>("[data-agents-open]")
const detailEl = document.querySelector("#detail")
const helpEl = document.querySelector("#help")
const jumpEl = document.querySelector("#jump")
const probeEl = document.querySelector("#layout-probe")
const toastEl = document.querySelector("#toast")
const composeSlot = document.querySelector("#compose-slot")
const needsSlot = document.querySelector<HTMLElement>("#needs-slot")
const needsButton = needsSlot?.querySelector("button")
const needsBadge = needsButton?.querySelector(".needs-badge")
needsButton?.addEventListener("click", () => { if (screen !== "needs") navigate("needs") })
const composerHost = document.querySelector("#composer-host")
const utilityLinks = document.querySelector("#utility .utility-links")
const brandHome = document.querySelector(".brand-home")
const searchOpener = document.querySelector("#search-open")
const navHost = document.querySelector("#nav-host")
const domainHost = document.querySelector("#domain-host")
const contextHost = document.querySelector<HTMLElement>("#context")
let listCursor = -1
let jumpHits: JumpItem[] = []
let jumpIndex = 0
let token = sessionStorage.getItem("openboard-token") ?? ""
let writeMode = false
let screen = ""
let agentsRequested = false
let agentsPanel: HTMLElement | undefined
let homePage: ReturnType<typeof home> | undefined
let pulse: Pulse | undefined
let chat: Chat | undefined
let homeFetch = 0
let kind = "task"
let kindExplicit = false
let selectedDomain = ""
let domainScreenId = ""
let domainRecords: RecordRow[] = []
let lastDomains: DomainInfo[] = []
let seq = 0
let stopped = false
let streamLive = false
let bannerWhen = ""
let refreshedAt = 0
let activityFilter = "all"
let needsFilter = "all"
let activityN = 50
let activityNewCount = 0
let activityHoldScroll = false
let activityChip: FeedChip | null = null
let activityText = false
const seenEvents = new Set<string>()
let activityBaseline: Set<string> | null = null
const activityNewKeys = new Set<string>()
let primed = false
let lastViews: Record<string, unknown> | undefined
let lastRunner: { state: string; why: string } | undefined
let authDead = false
let reconnectDelay = 1000
let loopAbort: AbortController | null = null
let loopGen = 0
let pendingOpen: { kind: string; title: string; before: Set<string> } | null = null
let started = false

function hashParamsOf(hash: string): URLSearchParams {
  return new URLSearchParams(hash.replace(/^#/, ""))
}

function replaceHash(params: URLSearchParams): void {
  const rest = params.toString()
  history.replaceState(null, "", location.pathname + location.search + (rest ? `#${rest}` : ""))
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
    replaceHash(hashParams)
  }
  const root = document.documentElement
  if (root && scheme) root.dataset.theme = scheme
  const record = hashParams.get("record")
  pendingRecord = record
  const requested = hashParams.get("screen")
  const dscreen = hashParams.get("dscreen")
  agentsRequested = requested === "agents" || dscreen === "agents" || hashParams.has("agents")
  if (agentsRequested) {
    selectedDomain = ""
    domainScreenId = ""
    screen = ""
    hashParams.delete("agents")
    hashParams.delete("dscreen")
    hashParams.delete("screen")
    hashParams.delete("domain")
    replaceHash(hashParams)
    return
  }
  selectedDomain = canonicalDomain(hashParams.get("domain") ?? "")
  domainScreenId = dscreen ?? ""
  const alias = screenAlias(requested ?? domainScreenId)
  if (alias.filter) activityFilter = alias.filter
  screen = alias.screen
}

function syncDomainHash() {
  const params = hashParamsOf(location.hash)
  if (selectedDomain) params.set("domain", selectedDomain)
  else params.delete("domain")
  if (domainScreenId) params.set("dscreen", domainScreenId)
  else params.delete("dscreen")
  if (domainScreenId) params.delete("screen")
  else if (screen) params.set("screen", screen)
  replaceHash(params)
}

function currentDomainScreen(): DomainScreen | undefined {
  const domain = lastDomains.find((d) => d.name === selectedDomain) ?? lastDomains[0]
  if (!domain) return undefined
  return (domain.screens ?? []).find((s) => s.id === domainScreenId)
}

let pendingRecord: string | null = null
let detailReturn: HTMLElement | null = null
let detailPushed = false
const searchParam = (key: string) => {
  try {
    return new URLSearchParams(location.search).get(key) || ""
  } catch {
    return ""
  }
}

consumeHash()
const debugLayout = hashParamsOf(location.hash).get("debug") === "layout"
let fitNav: (() => void) | undefined
if (navHost && typeof ResizeObserver !== "undefined") new ResizeObserver(() => fitNav?.()).observe(navHost)

const chrome = document.querySelector(".chrome")
if (chrome && typeof ResizeObserver !== "undefined") {
  new ResizeObserver(() => {
    document.documentElement.style.setProperty("--stick", `${chrome.getBoundingClientRect().height}px`)
  }).observe(chrome, { box: "border-box" })
}

function hoistNav(nav: Element | null | undefined): void {
  const source = nav?.querySelector(".utility-links")
  utilityLinks?.replaceChildren(...(source?.childNodes ?? []))
  source?.remove()
  const wasOpen = Boolean(navHost?.querySelector("details.more[open]"))
  navHost?.replaceChildren(...(nav ? [nav] : []))
  fitNav = undefined
  if (!(navHost instanceof HTMLElement)) return
  navHost.style.minWidth = ""
  if (!nav) return
  const buttons = Array.from(nav.querySelectorAll<HTMLButtonElement>(":scope > button"))
  const described = buttons.map((button) => ({
    screen: button.getAttribute("data-screen") ?? "",
    label: button.childNodes[0]?.textContent?.trim() || button.textContent?.trim() || "",
    button,
  }))
  const overflowable = navOverflowOrder(described).map((tab) => tab.button)
  const pinned = described.filter((tab) => !overflowable.includes(tab.button)).map((tab) => tab.button)
  const panel = h("div", { class: "more-panel" })
  const more = h("details", { class: "more" }, h("summary", null, moreLabel), panel)
  nav.append(more)
  fitNav = () => {
    let next: Element = more
    for (const button of buttons.slice().reverse()) {
      if (button.nextElementSibling !== next || button.parentElement !== nav) nav.insertBefore(button, next)
      next = button
    }
    more.hidden = false
    const gap = parseFloat(getComputedStyle(nav).columnGap)
    const pinnedWidth = pinned.reduce((sum, el) => sum + el.getBoundingClientRect().width, 0)
    const minimum = pinnedWidth + (overflowable.length ? more.getBoundingClientRect().width + gap : 0)
    navHost.style.minWidth = `${Math.ceil(minimum)}px`
    const right = nav.getBoundingClientRect().right
    more.hidden = buttons.every((button) => button.getBoundingClientRect().right <= right)
    for (const tab of overflowable.slice().reverse()) {
      if (more.hidden || more.getBoundingClientRect().right <= right) break
      panel.prepend(tab)
    }
    more.hidden = !panel.childElementCount
    if (more.hidden) more.open = false
  }
  more.open = wasOpen
  fitNav()
}

function hoistChrome(nav = appEl?.querySelector(":scope > nav") ?? null): void {
  hoistNav(nav)
  const ctx = appEl?.querySelector(":scope > .context")
  const filters = ctx?.querySelector(".filters")
  if (contextHost) {
    contextHost.replaceChildren(...(filters ? [filters] : []))
    contextHost.hidden = !filters
  }
  ctx?.remove()
}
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
const noteChoices = new Map<string, string>()
const noteErrors = new Map<string, string>()

function rememberDepositedAt(items: OverlayItem[], receiptNow: number): void {
  for (const item of items) {
    if ((item.state !== "queued" && item.state !== "refused") || !item.requestId) continue
    if (!depositedAtByRequestId.has(item.requestId)) {
      depositedAtByRequestId.set(item.requestId, depositAtOf(item.ageMs, receiptNow))
    }
  }
}

function pruneDepositedAt(items: OverlayItem[]): void {
  const live = new Set<string>()
  for (const item of items) {
    if ((item.state === "queued" || item.state === "refused") && item.requestId) live.add(item.requestId)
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
    if (item.state !== "queued" && item.state !== "refused") return item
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
  const next = nextThemeMode(stored, prefersLightNow())
  const label = next === "light" ? schemeToLight : next === "dark" ? schemeToDark : schemeToSystem
  const icon = stored === "system" ? "monitor" : mode === "light" ? "sun" : "moon"
  button.setAttribute("aria-label", label)
  button.innerHTML = `${iconMarkup(icon)}<span class="nav-label">${esc(label)}</span>`
}

function toggleScheme(): void {
  let stored: string | null = null
  try { stored = localStorage.getItem(SCHEME_KEY) } catch { stored = null }
  const next = nextThemeMode(stored, prefersLightNow())
  document.documentElement.dataset.theme = schemeChoice(next, prefersLightNow())
  try { localStorage.setItem(SCHEME_KEY, next) } catch { void 0 }
  schemeLabel()
}

const themeToggle = document.querySelector("[data-theme-toggle]")
const phoneOptions = document.querySelector<HTMLDetailsElement>("#phone-options")
const phoneOptionsPanel = phoneOptions?.querySelector(".phone-options-panel")
const topBar = phoneOptions?.parentElement
if (topBar && navHost && phoneOptions && phoneOptionsPanel && themeToggle && searchOpener) {
  const phone = window.matchMedia("(width < 480px)")
  const searchLabel = searchOpener.getAttribute("aria-label") ?? ""
  const layoutHeader = () => {
    if (phone.matches) {
      topBar.after(navHost)
      phoneOptionsPanel.append(themeToggle, searchOpener)
    } else {
      composeSlot?.before(navHost)
      topBar.append(themeToggle, searchOpener)
      phoneOptions.open = false
    }
    searchOpener.setAttribute("aria-label", phone.matches ? "Search (/)" : searchLabel)
    fitNav?.()
  }
  layoutHeader()
  phone.addEventListener("change", layoutHeader)
}
schemeLabel()
themeToggle?.addEventListener("click", () => {
  toggleScheme()
  if (phoneOptions?.open) {
    phoneOptions.open = false
    phoneOptions.querySelector("summary")?.focus()
  }
})

let since = "7d"
const searchSince = searchParam("since")
if (searchSince === "30d" || searchSince === "7d") since = searchSince

function syncSearchUrl(): void {
  const url = new URL(location.href)
  if (kind && kind !== "task") url.searchParams.set("kind", kind)
  else url.searchParams.delete("kind")
  if (since === "30d") url.searchParams.set("since", "30d")
  else url.searchParams.delete("since")
  history.replaceState(null, "", url.pathname + url.search + location.hash)
}

const searchKind = searchParam("kind")
if (searchKind) {
  kind = searchKind
  kindExplicit = true
}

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
    const choice = noteChoices.get(node.dataset.draft ?? "")
    const field = choice ? node.closest<HTMLElement>("[data-note-field]") : null
    if (field && choice) {
      field.hidden = false
      field.dataset.choice = choice
      if (node instanceof HTMLTextAreaElement) node.required = choice === "reject"
    }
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

const cardClamps = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measureCards)

function measureCards(): void {
  for (const card of appEl?.querySelectorAll("article[data-need]") ?? []) {
    const details = card.querySelector<HTMLDetailsElement>(".record-details[data-measure]")
    if (!details || details.open) continue
    details.hidden = ![...card.querySelectorAll(".record-summary, .blocker-cause, .title a, .record-reason")]
      .some((node) => node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth)
  }
}

function applyNeeds(root: ParentNode | null): void {
  cardClamps?.disconnect()
  root?.querySelectorAll<HTMLDetailsElement>(".record-details").forEach((node) => {
    const id = node.dataset.need ?? ""
    node.open = needOpen.get(id) === true
    if (node.open) node.hidden = false
    node.addEventListener("toggle", () => {
      needOpen.set(id, node.open)
      measureCards()
    })
    if (node.parentElement) cardClamps?.observe(node.parentElement)
  })
  measureCards()
}

function showToast(action: string, id: string, outcome: string, role = ""): void {
  if (!toastEl) return
  toastEl.innerHTML = renderToast(action, id, outcome, role)
  window.clearTimeout(toastTimer)
  if (outcome === "queued") toastTimer = window.setTimeout(() => { if (toastEl) toastEl.innerHTML = "" }, 12_000)
}

function clearDraft(key: string): void {
  drafts.delete(key)
  noteChoices.delete(key)
  document.querySelectorAll(`[data-draft="${key}"]`).forEach((node) => {
    if (node instanceof HTMLInputElement && node.type === "radio") {
      node.checked = node.value === "spec_row"
      return
    }
    if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) node.value = ""
    if (node instanceof HTMLSelectElement) node.selectedIndex = 0
  })
}

function offlineNow(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false
}

let statusMarkup = ""

function paintStatus(html: string) {
  if (!statusEl || html === statusMarkup) return
  statusMarkup = html
  const open = new Set<string>()
  statusEl.querySelectorAll<HTMLElement>("details[data-status][open]").forEach((node) => {
    if (node.dataset.status) open.add(node.dataset.status)
  })
  statusEl.innerHTML = html.replace(/data-status="([^"]+)"/g, (attr, key: string) => open.has(key) ? `${attr} open` : attr)
  bindCopy(statusEl)
}

function paintNeeds(): void {
  if (!needsSlot || !needsBadge) return
  needsSlot.hidden = !lastViews || authDead
  const needsOffline = !streamLive || stopped || offlineNow()
  const view = lastViews?.needs as { items?: { id: string }[]; ids?: string[] } | undefined
  const { active } = needsCounts(view?.items ?? [], overlayForPaint(), view?.ids)
  needsBadge.textContent = needsOffline ? "–" : active > 99 ? "99+" : active ? String(active) : ""
  needsBadge.classList.toggle("offline", needsOffline)
  if (screen === "needs") needsButton?.setAttribute("aria-current", "page")
  else needsButton?.removeAttribute("aria-current")
  needsButton?.setAttribute("aria-label", active && !needsOffline ? `${SCREEN_LABEL.needs} · ${needsBadge.textContent}` : SCREEN_LABEL.needs)
}

function setStatus(text: string) {
  if (authDead && text !== "token missing" && text !== "token invalid") return
  if (text === "reconnecting") streamLive = false
  if (text === "live" && offlineNow()) {
    streamLive = false
    text = "reconnecting"
  }
  if (text === "live" && refreshedAt) bannerWhen = ago((Date.now() - refreshedAt) / 1000)
  paintNeeds()
  if (!statusEl) return
  if (text === "token missing" || text === "token invalid") {
    paintStatus(renderBanner(text, bannerWhen))
    return
  }
  const overlay = overlayForPaint()
  const refusedItems = (overlay?.items ?? []).filter((item) => item.state === "refused")
  const banner = renderBanner(stopped && text === "live" ? "journal stopped" : text, bannerWhen)
  const warning = refusedItems.length > 0 ? renderStatusPill({
    severity: "rejected",
    label: `${refusedItems.length} rejected`,
    command: "openboard inbox --clear-rejected",
    rejected: refusedItems.map((item) => ({
      id: item.targetId ?? item.requestId,
      reason: item.error?.message ?? item.error?.code ?? "Rejected",
      target: item.targetId,
    })),
    write: writeMode,
  }) : overlay?.drift ? renderStatusPill({
    severity: "drift",
    label: "Plugin drift",
    detail: `Installed ${overlay.drift.installed}, CLI ${overlay.drift.current}.`,
    command: "openboard doctor --fix",
  }) : ""
  paintStatus(banner + warning)
}

function show(html: string, target: Element | null = appEl) {
  if (target) target.innerHTML = html
}

function composerDialog(): HTMLDialogElement | null {
  const node = document.querySelector("#composer")
  if (!node || node.tagName !== "DIALOG") return null
  return node as HTMLDialogElement
}

function composeFields(form: ParentNode): { title: HTMLInputElement | null; body: HTMLTextAreaElement | null } {
  const title = form.querySelector('input[name="title"]')
  const body = form.querySelector('textarea[name="body"]')
  return {
    title: title instanceof HTMLInputElement ? title : null,
    body: body instanceof HTMLTextAreaElement ? body : null,
  }
}

function updateCounts(form: HTMLFormElement): void {
  const { title, body } = composeFields(form)
  const titleCount = form.querySelector('[data-count="title"]')
  const bodyCount = form.querySelector('[data-count="body"]')
  if (title && titleCount) titleCount.textContent = `${[...title.value].length}/200`
  if (body && bodyCount) bodyCount.textContent = `${[...body.value].length}/8000`
  const submit = form.querySelector("[data-compose-submit]")
  if (submit instanceof HTMLButtonElement && title) submit.disabled = !title.value.trim()

}

function setComposerMode(form: HTMLFormElement, mode: "edit" | "success"): void {
  const body = form.querySelector(".composer-body")
  const success = form.querySelector("[data-compose-success]")
  const actions = form.querySelector("[data-compose-actions]")
  if (body instanceof HTMLElement) body.hidden = mode === "success"
  if (success instanceof HTMLElement) success.hidden = mode !== "success"
  if (actions instanceof HTMLElement) actions.hidden = mode === "success"
}

let editedRefs: unknown

function resetComposer(form: HTMLFormElement): void {
  clearDraft("file:title")
  clearDraft("file:body")
  const { title, body } = composeFields(form)
  const err = form.querySelector("[data-compose-error]")
  const titleErr = form.querySelector("[data-compose-title-error]")
  if (title) {
    title.value = ""
    title.removeAttribute("aria-invalid")
  }
  if (body) body.value = ""
  const kindInput = form.querySelector<HTMLSelectElement>('select[name="kind"]')
  const preset = newPreset()
  composerParent = preset.parent
  parentKind = composerParent ? preset.kind : undefined
  proposalDomain = undefined
  editedRefs = undefined
  if (kindInput) {
    setComposerOptions(form, preset.kind)
    paintComposerContext(form, preset.kind)
  }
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
  updateCounts(form)
  pendingOpen = null
}

const LAST_KIND = "ob-new-kind"
type OpenRecord = { id: string; kind: string; domain?: string; parent?: string }
let openForNew: OpenRecord | undefined
let composerParent: string | undefined
let parentKind: string | undefined
let proposalDomain: string | undefined

function newPreset() {
  let last: string | undefined
  try { last = localStorage.getItem(LAST_KIND) ?? undefined } catch { void 0 }
  const current = document.querySelector("#agents-drawer[open]") ? "agents" : screen
  const domainScreen = currentDomainScreen()
  const filter = domainScreen?.kinds?.length === 1 ? domainScreen.kinds[0]
    : (current === "board" || domainScreen?.builtin === "board") && kind !== "all" ? kind : undefined
  return resolveNew(lastDomains, selectedDomain, current, filter, openForNew, last)
}

function refreshNewLabel(): void {
  if (writeMode) {
    const { kind, parent } = newPreset()
    composeSlot?.firstElementChild?.setAttribute("aria-label", composerHeading(kind, parent))
  }
}

function rememberKind(kind: string): void {
  try { localStorage.setItem(LAST_KIND, kind) } catch { void 0 }
  refreshNewLabel()
}

function paintComposerContext(form: ParentNode, kind: string, note = false): void {
  const box = form.querySelector<HTMLElement>("[data-compose-parent]")!
  const parentDomain = lastDomains.find((domain) => domain.name === openForNew?.domain)
  const target = lastDomains.find((domain) => domain.owns?.includes(kind))
  box.hidden = !composerParent
  box.firstElementChild!.textContent = composerParent ? composerParentLine(composerParent, parentDomain?.title) : ""
  form.querySelector<HTMLElement>("[data-parent-note]")!.hidden = !note
  form.querySelector("[data-compose-title]")!.textContent = composerHeading(kind, composerParent,
    composerParent && target !== parentDomain ? target?.title : undefined)
}

function setComposerOptions(form: ParentNode, current: string): void {
  const select = form.querySelector<HTMLSelectElement>('select[name="kind"]')!
  const installed = lastDomains.flatMap(({ owns }) => owns ?? [])
  const option = (kind: string) => new Option(composerKindLabel(kind), kind)
  const groups = lastDomains.filter(({ owns }) => owns?.length).map(({ title, owns }) => {
    const group = document.createElement("optgroup")
    group.label = title
    group.append(...[...owns!].sort((a, b) => Number(b === current) - Number(a === current)).map(option))
    return group
  })
  const first = groups.findIndex((group) => group.querySelector("option")?.value === current)
  if (first > 0) groups.unshift(...groups.splice(first, 1))
  select.replaceChildren(...(installed.length
    ? [...(first < 0 ? [option(current)] : []), ...groups] : FILE_KINDS.map(option)))
  select.value = current
}

function openComposer(proposal?: ListedProposal): void {
  if (!writeMode) return
  ensureComposer(true)
  const dialog = composerDialog()
  const form = dialog?.querySelector("form[data-file]")
  if (!(dialog && form instanceof HTMLFormElement) || dialog.open) return
  setComposerMode(form, "edit")
  const preset = newPreset()
  const chosen = String(proposal?.fields.kind ?? proposal?.kind ?? preset.kind)
  const explicitDomain = proposal?.fields.domain ?? proposal?.domain
  proposalDomain = lastDomains.find((domain) => domain.scope !== "global" && domain.name === explicitDomain)?.name
  editedRefs = proposal?.fields.refs
  composerParent = proposal ? undefined : preset.parent
  parentKind = composerParent ? preset.kind : undefined
  setComposerOptions(form, chosen)
  paintComposerContext(form, chosen)
  if (proposal) {
    const { title, body } = composeFields(form)
    if (title) title.value = String(proposal.fields.title ?? proposal.title)
    if (body) body.value = String(proposal.fields.body ?? "")
    updateCounts(form)
  }
  setBackdrop(true)
  if (typeof dialog.showModal === "function") dialog.showModal()
  else dialog.setAttribute("open", "")
  composeFields(form).title?.focus()
}

function closeComposer(): void {
  const dialog = composerDialog()
  if (!dialog) return
  if (typeof dialog.close === "function") dialog.close()
  else dialog.removeAttribute("open")
  if (!detailEl || detailEl.hasAttribute("hidden")) setBackdrop(false)
}

function ensureComposer(write = writeMode): void {
  if (!composerHost) return
  if (composerHost.querySelector("#composer") && Boolean(composerHost.querySelector("[data-compose-readonly]")) === !write) return
  composerHost.innerHTML = renderComposer(write)
  if (write) bindComposer(composerHost)
}

function bindComposer(root: ParentNode): void {
  const form = root.querySelector("form[data-file]")
  if (!(form instanceof HTMLFormElement)) return
  updateCounts(form)
  const fields = composeFields(form)
  fields.title?.addEventListener("input", () => {
    updateCounts(form)
    const titleErr = form.querySelector("[data-compose-title-error]")
    if (fields.title?.value.trim()) {
      fields.title.removeAttribute("aria-invalid")
      if (titleErr instanceof HTMLElement) titleErr.hidden = true
    }
  })
  fields.body?.addEventListener("input", () => updateCounts(form))
  const kindInput = form.querySelector<HTMLSelectElement>('select[name="kind"]')!
  kindInput.addEventListener("change", () => {
    proposalDomain = undefined
    const removed = Boolean(composerParent && kindInput.value !== parentKind)
    if (removed) composerParent = undefined
    rememberKind(kindInput.value)
    paintComposerContext(form, kindInput.value, removed)
  })
  root.querySelector("[data-parent-remove]")?.addEventListener("click", () => {
    composerParent = undefined
    paintComposerContext(form, kindInput.value)
    kindInput.focus()
  })
  root.querySelectorAll("[data-compose-close]").forEach((node) => {
    node.addEventListener("click", () => closeComposer())
  })
  root.querySelector("[data-compose-another]")?.addEventListener("click", () => {
    resetComposer(form)
    composeFields(form).title?.focus()
  })
  root.querySelector("[data-compose-open-id]")?.addEventListener("click", () => {
    const btn = root.querySelector("[data-compose-open-id]")
    const id = btn instanceof HTMLElement ? btn.dataset.id : ""
    if (id) {
      closeComposer()
      void openRecord(id).catch(() => setStatus("reconnecting"))
    }
  })
  form.addEventListener("submit", (event) => {
    event.preventDefault()
    void submitComposer(form)
  })
}

let filing = false

async function submitComposer(form: HTMLFormElement): Promise<void> {
  if (filing || !writeMode || !form.querySelector("[data-compose-success]")?.hasAttribute("hidden")) return
  const { title, body } = composeFields(form)
  const titleErr = form.querySelector("[data-compose-title-error]")
  const err = form.querySelector("[data-compose-error]")
  const submit = form.querySelector("[data-compose-submit]")
  if (!title || !body) return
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
  const kindValue = form.querySelector<HTMLSelectElement>('select[name="kind"]')?.value ?? "spec_row"
  const domain = proposalDomain ?? lastDomains.find((item) => item.owns?.includes(kindValue))?.name
  const titleValue = title.value
  const before = new Set(listedRecords(lastViews).map((item) => item.id ?? ""))
  filing = true
  const res = await postAction({ action: "file", kind: kindValue, title: titleValue, body: body.value, ...(domain ? { domain } : {}), ...(editedRefs ? { refs: editedRefs } : {}), ...(composerParent ? { parent: composerParent } : {}) }, { toast: false })
    .catch(() => ({ status: 0, outcome: "network error", queued: "" }))
    .finally(() => { filing = false })
  if (res.status === 202) {
    rememberKind(kindValue)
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
  if (composeSlot && (!composeSlot.firstElementChild || composeSlot.firstElementChild.hasAttribute("disabled") === write)) {
    composeSlot.innerHTML = renderNewButton(write)
    composeSlot.querySelector("[data-compose-open]")?.addEventListener("click", () => openComposer())
  }
  refreshNewLabel()
  ensureComposer(write)
  if (!write) closeComposer()
}

function bindCopy(root: ParentNode | null) {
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
}

function navigate(name: string, domain?: string, domainScreen = ""): void {
  if (name === "agents") { openAgents(); return }
  const alias = screenAlias(name)
  if (alias.filter) activityFilter = alias.filter
  if (domain) selectedDomain = domain
  domainScreenId = domainScreen
  screen = alias.screen
  syncDomainHash()
  listCursor = -1
  closeDetail()
  void reload().catch(() => setStatus("reconnecting"))
}

function bindDomainHost() {
  domainHost?.querySelectorAll<HTMLElement>("[data-domain]").forEach((node) => {
    node.addEventListener("click", () => {
      const domain = lastDomains.find((item) => item.name === node.dataset.domain)
      if (!domain) return
      const first = domain.screens?.[0]?.id
      domainHost.querySelector("details.domain-switch")?.removeAttribute("open")
      navigate(first ?? "needs", domain.name, first)
    })
  })
}

function onClick(root: ParentNode | null, sel: string, fn: (node: HTMLElement, event: Event) => void): void {
  root?.querySelectorAll<HTMLElement>(sel).forEach((node) => {
    node.addEventListener("click", (event) => fn(node, event))
  })
}

function bind(root: ParentNode | null) {
  onClick(root, "[data-screen]", (node) => {
    const name = node.dataset.screen
    if (!name) return
    node.closest("details.more")?.removeAttribute("open")
    const [domain, sid] = node.dataset.domainScreen?.split(":") ?? []
    if (name === "home" && !domain) {
      const home = globalHome(lastDomains)
      navigate(home?.id ?? "needs", home?.name, home?.id)
      return
    }
    navigate(name, domain, sid)
  })
  onClick(root, "[data-kind], [data-since]", (el) => {
    if (el.dataset.since) since = el.dataset.since === "30d" ? "30d" : "7d"
    else {
      kind = kindFromCode(el.dataset.kind || "0")
      kindExplicit = true
    }
    syncSearchUrl()
    void reload().catch(() => setStatus("reconnecting"))
  })
  onClick(root, "[data-id]", (el, event) => {
    if (event instanceof MouseEvent && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return
    event.preventDefault()
    event.stopPropagation()
    const id = el.dataset.id
    if (id) void openRecord(id).catch(() => setStatus("reconnecting"))
  })
  const query = root?.querySelector<HTMLInputElement>("[data-activity-query]")
  const commitActivityQuery = (raw: string) => {
    const value = raw.trim()
    if (!value) return
    if (value.toLowerCase() === "problems") {
      activityFilter = "problems"
      activityChip = null
    } else if (/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(value)) {
      activityFilter = "all"
      activityChip = { kind: "card", value }
    } else {
      activityFilter = "all"
      activityChip = { kind: "role", value }
    }
    activityNewCount = 0
    activityNewKeys.clear()
    paintLast()
  }
  query?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return
    event.preventDefault()
    commitActivityQuery(query.value)
  })
  query?.addEventListener("change", () => commitActivityQuery(query.value))
  query?.addEventListener("input", () => {
    const value = query.value.trim()
    if (value.toLowerCase() === "problems" || /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(value)) commitActivityQuery(value)
  })
  root?.querySelector("[data-feed-clear]")?.addEventListener("click", () => {
    activityChip = null
    if (activityFilter === "problems" || activityFilter === "failures") activityFilter = "all"
    paintLast()
  })
  onClick(root, "[data-feed-role], [data-feed-card]", (node) => {
    if (node.dataset.feedRole) activityChip = { kind: "role", value: node.dataset.feedRole }
    else if (node.dataset.feedCard) activityChip = { kind: "card", value: node.dataset.feedCard }
    paintLast()
  })
  onClick(root, "[data-session]", (node) => {
    const id = node.dataset.session
    if (id) void openSession(id).catch(() => setStatus("reconnecting"))
  })
  root?.querySelector("[data-activity-new]")?.addEventListener("click", () => {
    activityNewCount = 0
    activityHoldScroll = false
    activityBaseline = null
    activityNewKeys.clear()
    window.scrollTo(0, 0)
    paintLast()
  })
  root?.querySelector("[data-activity-older]")?.addEventListener("click", () => {
    void loadOlderActivity().catch(() => setStatus("reconnecting"))
  })
  onClick(root, "[data-needs-filter]", (node) => {
    needsFilter = node.dataset.needsFilter || "all"
    paintLast()
  })
  onClick(root, "[data-more]", (node) => {
    const col = node.closest(".col")
    const hidden = [...(col?.querySelectorAll("article[hidden]") ?? [])].slice(0, 50)
    for (const el of hidden) el.removeAttribute("hidden")
    const left = col?.querySelectorAll("article[hidden]").length ?? 0
    if (!left) node.remove()
    else node.textContent = showMore(Math.min(50, left))
  })
  bindCopy(root)
  onClick(root, "[data-back]", () => closeDetail())
  onClick(root, "[data-act], [data-add-note]", (el) => {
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
      const field = note?.closest<HTMLElement>("[data-note-field]")
      const addNote = el.hasAttribute("data-add-note")
      const choice = addNote ? "approve" : el.dataset.option ?? el.dataset.act
      if (field && (addNote || ((choice === "reject" || choice === "requeue" || el.hasAttribute("data-needs-note")) && (field.hidden || field.dataset.choice !== choice)))) {
        field.hidden = false
        if (!choice) return
        field.dataset.choice = choice
        if (note instanceof HTMLTextAreaElement) {
          if (note.dataset.draft) noteChoices.set(note.dataset.draft, choice)
          note.required = choice === "reject" || el.hasAttribute("data-needs-note")
          note.focus()
        }
        return
      }
      if (addNote) return
      if (el.dataset.act === "reject") {
        const decision = decideShortcut("reject", note instanceof HTMLTextAreaElement ? note.value : "")
        if (decision.kind === "error") {
          showNoteError(note instanceof HTMLTextAreaElement ? note : null, form, decision.error)
          return
        }
      }
      if (el.dataset.act === "choose") {
        if (field?.dataset.choice === choice && note instanceof HTMLTextAreaElement && note.required && !note.reportValidity()) return
        const applies = card?.querySelector("[data-applies]")?.textContent
        if (applies && !window.confirm(applies)) return
        payload.option = el.dataset.option
        payload.hash = el.dataset.hash
      }
      if (note instanceof HTMLTextAreaElement && note.value && field?.dataset.choice === choice) payload.note = note.value
      const buttons = card?.querySelectorAll("[data-act], [data-add-note]") ?? []
      buttons.forEach((btn) => { if (btn instanceof HTMLButtonElement) btn.disabled = true })
      void postAction(payload)
        .catch(() => setStatus("reconnecting"))
        .finally(() => {
          buttons.forEach((btn) => { if (btn instanceof HTMLButtonElement) btn.disabled = false })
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
      const note = form?.querySelector<HTMLTextAreaElement>("textarea[data-note]")
      const field = note?.closest<HTMLElement>("[data-note-field]")
      if (field && note && node.value === "reject") {
        field.hidden = false
        field.dataset.choice = node.value
        if (note.dataset.draft) noteChoices.set(note.dataset.draft, node.value)
      }
      const hint = form?.querySelector("[data-decide-hint]")
      if (hint instanceof HTMLElement) hint.hidden = true
    })
  })
  onClick(root, "[data-cancel]", (node) => {
    const id = node.dataset.cancel ?? ""
    if (id) void cancelInbox(id).catch(() => setStatus("reconnecting"))
  })
  onClick(root, "[data-refused-dismiss]", (node) => {
    const id = node.dataset.refusedDismiss ?? ""
    if (!id) return
    const hit = inboxOverlay?.items.find((item) => item.targetId === id && item.state === "refused")
    if (hit?.requestId) dismissedRefused.add(hit.requestId)
    refusedById.delete(id)
    paintLast()
  })
  root?.querySelectorAll("form[data-decide]").forEach((node) => {
    node.addEventListener("submit", (event) => event.preventDefault())
  })
}

function writeRequest(path: string, payload: Record<string, unknown>): Promise<Response> {
  return fetch(path, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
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
  const res = await writeRequest("/api/action", payload)
  let outcome = "queued"
  let queued = ""
  let requestId = ""
  let body: { queued?: unknown; requestId?: unknown; error?: unknown; action?: unknown; duplicate?: unknown } = {}
  try { body = await res.json() as typeof body } catch { /* status only */ }
  if (typeof body.queued === "string") queued = body.queued
  if (typeof body.requestId === "string") requestId = body.requestId
  if (isAuthStatus(res.status) && !(payload.proposalId && res.status === 403)) {
    killAuth("invalid")
    if (opts.toast !== false) showToast(action, id, "session expired", role)
    return { status: res.status, outcome: "session expired" }
  }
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
    if (code === "note_required") {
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
    } else if (code === "stale_proposal") outcome = HOME.stale
    else outcome = code
  }
  if (outcome !== "note_required") {
    try {
      await loadInbox()
      await reload()
    } catch { /* keep the action outcome */ }
  }
  if (res.status === 202 || (res.status === 200 && body.duplicate === true)) {
    if (action === "file") {
      clearDraft("file:title")
      clearDraft("file:body")
    }
    if (id && (action === "approve" || action === "reject" || action === "requeue" || action === "choose")) clearDraft(`note:${id}`)
  }
  if (opts.toast !== false && outcome !== "note_required") showToast(action, id, outcome, role)
  return { status: res.status, outcome, queued }
}

async function cancelInbox(requestId: string): Promise<void> {
  if (!token) {
    showToast("cancel", "", "session expired")
    return
  }
  const res = await fetch(`/api/inbox/${encodeURIComponent(requestId)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  })
  if (isAuthStatus(res.status)) {
    killAuth("invalid")
    return
  }
  for (const [targetId, row] of optimisticQueued) {
    if (row.requestId === requestId) optimisticQueued.delete(targetId)
  }
  await loadInbox()
  await reload()
}

async function loadInbox(): Promise<void> {
  if (!token || authDead) return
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
  } catch (error) {
    if (authDead || (error instanceof Error && error.message === "auth")) return
    /* keep last overlay */
  }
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

function clearDetailUi() {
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
  openForNew = undefined
  refreshNewLabel()
}

function closeDetail() {
  const params = hashParamsOf(location.hash)
  const pushed = detailPushed
  detailPushed = false
  clearDetailUi()
  if (!params.has("record")) return
  if (pushed) history.back()
  else {
    params.delete("record")
    replaceHash(params)
  }
}

function markFresh() {
  appEl?.querySelectorAll("[data-event]").forEach((node) => {
    const key = (node as HTMLElement).dataset.event ?? ""
    const isNew = Boolean(primed && key && activityBaseline && !activityBaseline.has(key) && !seenEvents.has(key))
    if (isNew) node.classList.add("fresh")
    if (key) seenEvents.add(key)
  })
  primed = true
}

function renderAuthScreen(kind: "missing" | "invalid"): void {
  if (!appEl) return
  const lead = kind === "invalid" ? invalidTokenText() : missingTokenText()
  appEl.innerHTML = `<div class="auth-screen"><p class="empty">${lead}</p><p class="quiet">${pasteUrlLabel()}</p><form data-auth-paste class="auth-paste"><input name="url" type="text" inputmode="url" autocomplete="off" placeholder="${authPasteHint}" aria-label="${pasteUrlLabel()}"><button type="submit" class="primary">${pasteUrlSubmit()}</button></form><p class="quiet">${authOrRun}</p>${copyBlock("openboard web")}</div>`
  agentsOpener?.setAttribute("hidden", "")
  searchOpener?.setAttribute("hidden", "")
  document.body.removeAttribute("data-screen")
  hoistChrome()
  bindCopy(appEl)
  const form = appEl.querySelector("form[data-auth-paste]")
  form?.addEventListener("submit", (event) => {
    event.preventDefault()
    const input = form.querySelector("input[name=url]")
    if (!(input instanceof HTMLInputElement)) return
    const next = tokenFromPastedUrl(input.value)
    if (!next) {
      input.setAttribute("aria-invalid", "true")
      return
    }
    token = next
    sessionStorage.setItem("openboard-token", token)
    authDead = false
    reconnectDelay = 1000
    setStatus("reconnecting")
    if (!started) started = true
    void loadInbox().then(() => loop()).catch(() => setStatus("reconnecting"))
  })
}

function killAuth(kind: "missing" | "invalid" = "invalid"): void {
  if (authDead) return
  authDead = true
  streamLive = false
  loopAbort?.abort()
  loopAbort = null
  closeComposer()
  document.querySelector<HTMLDialogElement>("#agents-drawer")?.close()
  clearDetailUi()
  setStatus(kind === "missing" ? "token missing" : "token invalid")
  renderAuthScreen(kind)
}

function isAuthStatus(status: number): boolean {
  return status === 401 || status === 403
}

function probe() {
  if (!debugLayout || !probeEl) return
  probeEl.textContent = JSON.stringify({ scrollWidth: document.documentElement.scrollWidth, innerWidth, overflowing: [], smallTargets: [] })
}

async function api(path: string, init?: RequestInit): Promise<Response> {
  if (authDead) throw new Error("auth")
  const headers = new Headers(init?.headers)
  headers.set("Authorization", `Bearer ${token}`)
  const res = await fetch(path, { ...init, headers, signal: init?.signal ?? loopAbort?.signal })
  if (isAuthStatus(res.status)) {
    killAuth("invalid")
    throw new Error("auth")
  }
  return res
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
  if (authDead) return { unauthorized: true, counts: {}, byKind: {} }
  const rows = await Promise.all(KIND_KEYS.map(async (name) => {
    try {
      const res = await api(`/api/view/board?kind=${encodeURIComponent(name)}`)
      if (!res.ok) return { name, unauthorized: false, n: 0, body: null as BoardBody | null }
      const body = await res.json() as BoardBody
      const n = (body.columns ?? []).reduce((sum, column) => sum + (column.cards?.length ?? 0), 0)
      return { name, unauthorized: false, n, body }
    } catch (error) {
      if (authDead || (error instanceof Error && error.message === "auth"))
        return { name, unauthorized: true, n: 0, body: null as BoardBody | null }
      return { name, unauthorized: false, n: 0, body: null as BoardBody | null }
    }
  }))
  const byKind: Record<string, BoardBody> = {}
  for (const row of rows) if (row.body) byKind[row.name] = row.body
  return {
    unauthorized: rows.some((row) => row.unauthorized) || authDead,
    counts: Object.fromEntries(rows.map((row) => [row.name, row.n])),
    byKind,
  }
}

let lastModel: { views?: Record<string, unknown>; journal?: string; write?: boolean; runner?: { state: string; why: string } } | undefined
let lastBoard: unknown

function activityEventsOf(views: Record<string, unknown> | undefined): Record<string, unknown>[] {
  const base = (views?.activity as { events?: Record<string, unknown>[] } | undefined)?.events ?? []
  const refused = (overlayForPaint()?.items ?? []).filter((item) => item.state === "refused")
  return mergeRefusedIntoActivity(base, refused, refreshedAt || Date.now())
}

function noteActivityIncoming(views: Record<string, unknown> | undefined): void {
  if (screen !== "activity") {
    activityNewCount = 0
    activityHoldScroll = false
    activityBaseline = null
    activityNewKeys.clear()
    return
  }
  const events = activityEventsOf(views)
  const scrolled = window.scrollY > 8
  if (!scrolled) {
    activityNewCount = 0
    activityBaseline = null
    activityNewKeys.clear()
    for (const event of events) {
      const key = activityEventKey(event)
      if (key) seenEvents.add(key)
    }
    return
  }
  if (!primed) return
  if (!activityBaseline) activityBaseline = new Set(seenEvents)
  activityNewCount = countNewActivity(events, activityBaseline, activityNewKeys, false, activityFilter)
  if (activityNewCount > 0) activityHoldScroll = true
}

async function loadOlderActivity(): Promise<void> {
  activityN = ACTIVITY_LIMIT
  const res = await api(`/api/view/activity?n=${activityN}`)
  if (!res.ok || !lastModel) return
  const body = await res.json() as { events?: Record<string, unknown>[]; truncated?: boolean }
  for (const event of body.events ?? []) {
    const key = activityEventKey(event)
    if (!key) continue
    seenEvents.add(key)
    if (activityBaseline) activityBaseline.add(key)
  }
  lastModel = {
    ...lastModel,
    views: { ...lastModel.views, activity: body },
  }
  paint(lastModel, lastBoard)
}

async function loadHome(chatChanged = true): Promise<void> {
  const request = ++homeFetch
  const [nextPulse, nextChat] = await Promise.all([
    api("/api/pulse").then((res) => res.ok ? res.json() as Promise<Pulse> : undefined),
    chatChanged || !chat ? api("/api/chat").then((res) => res.ok ? res.json() as Promise<Chat> : undefined) : chat,
  ])
  if (request !== homeFetch) return
  pulse = nextPulse
  chat = nextChat
}

async function sendChat(text: string): Promise<boolean> {
  try {
    const res = await writeRequest("/api/chat", { text })
    if (res.status === 401) killAuth("invalid")
    if (res.status === 403 && chat) chat = { ...chat, write: false }
    if (res.status !== 202) showToast("", "", res.status === 403 ? HOME.readOnly : "Message could not be sent.")
    await loadHome().then(paintLast).catch(() => setStatus("reconnecting"))
    return res.status === 202
  } catch {
    showToast("", "", "Message could not be sent.")
    return false
  }
}

function paintHome() {
  homePage ??= home({
    navigate: (name, domain) => navigate(name, domain, domain ? name : ""),
    record: (id) => { void openRecord(id).catch(() => setStatus("reconnecting")) },
    session: (id) => { void openSession(id).catch(() => setStatus("reconnecting")) },
    send: sendChat,
    confirm: async (proposal) => {
      try {
        const result = await postAction({ action: proposal.action, ...proposal.fields, via: "web", proposalId: proposal.id })
        return result.status === 202
      } catch {
        showToast("", "", "Confirmation could not be sent.")
        return false
      }
    },
    edit: openComposer,
    toast: (message) => showToast("", "", message),
  })
  if (!homePage.root.isConnected) appEl?.replaceChildren(homePage.root)
  const needs = lastViews?.needs as { items?: Record<string, unknown>[]; usageWarnings?: string[] } | undefined
  const queued = new Set(overlayForPaint()?.items.filter((item) => item.state === "queued").map((item) => item.targetId))
  homePage.update({
    pulse, chat, write: writeMode,
    needs: (needs?.items ?? []).filter((item) => !queued.has(String(item.id))),
    usageWarnings: needs?.usageWarnings,
    work: typeof lastViews?.work === "string" ? lastViews.work : undefined,
    today: typeof lastViews?.today === "string" ? lastViews.today : undefined,
  })
}

let agentsKey = ""

function paintAgents() {
  if (!agentsOpener) return
  const view = lastViews?.agents as AgentsView | undefined
  agentsOpener.hidden = false
  if (agentsPanel?.isConnected) {
    const overlay = overlayForPaint()
    const key = JSON.stringify([view, lastRunner, overlay?.writer, overlay?.drift, writeMode, stopped])
    if (agentsKey !== key) {
      agentsKey = key
      const focused = agentsPanel.contains(document.activeElement)
      agentsPanel.replaceChildren(...agentsBody(view, lastRunner, overlay, writeMode, stopped, (action) =>
        postAction({ action }).catch(() => setStatus("reconnecting"))))
      if (focused) (agentsPanel.querySelector<HTMLButtonElement>("button:not(:disabled)") ??
        agentsPanel.parentElement?.querySelector("button"))?.focus()
    }
  }
  if (agentsRequested) {
    agentsRequested = false
    openAgents()
  }
}

function openAgents(): void {
  if (!agentsOpener || agentsOpener.hidden || modalOpen()) return
  agentsPanel = h("div", { class: "agents-stack" })
  agentsKey = ""
  const dialog = drawer("agents-drawer", SCREEN_LABEL.agents, agentsOpener, agentsPanel)
  agentsOpener.setAttribute("aria-current", "page")
  refreshNewLabel()
  dialog.addEventListener("close", () => {
    agentsOpener.removeAttribute("aria-current")
    refreshNewLabel()
  })
  paintAgents()
}

function paintBrand(): void {
  const brand = brandHome
  const home = globalHome(lastDomains)
  brand?.setAttribute("href", home ? homeHref(home) : "#screen=needs")
  if (home && selectedDomain === home.name && domainScreenId === home.id) brand?.setAttribute("aria-current", "page")
  else brand?.removeAttribute("aria-current")
}

function paint(model: { views?: Record<string, unknown>; journal?: string; write?: boolean; runner?: { state: string; why: string } }, board?: unknown): void {
  if (authDead) return
  paintBrand()
  lastModel = model
  lastBoard = board
  lastViews = model.views
  if (model.runner) lastRunner = model.runner
  if (document.body) document.body.dataset.screen = screen
  const scrollY = window.scrollY
  noteActivityIncoming(model.views)
  captureDrafts(appEl)
  const write = Boolean(model.write)
  const overlay = overlayForPaint()
  const refused = Object.fromEntries(refusedById)
  const runnerOn = !stopped && (model.runner ?? lastRunner)?.state === "on"
  const activity = model.views?.activity && typeof model.views.activity === "object"
    ? { ...(model.views.activity as Record<string, unknown>), events: activityEventsOf(model.views) }
    : model.views?.activity
  const views = model.views ? { ...model.views, ...(activity ? { activity } : {}) } : model.views
  if (domainHost) {
    const html = renderDomainSwitcher(lastDomains, selectedDomain)
    if (domainHost.innerHTML !== html && (html || domainHost.firstChild)) {
      const open = domainHost.querySelector("details")?.open
      domainHost.innerHTML = html
      if (open) domainHost.querySelector("details")?.setAttribute("open", "")
      bindDomainHost()
    }
  }
  searchOpener?.removeAttribute("hidden")
  const dscreen = currentDomainScreen()
  const appOpts = {
    showText: activityText,
    chip: activityChip,
    runnerOn,
    domain: selectedDomain,
    ...(dscreen && screen === dscreen.id ? { domainScreen: dscreen, domainRecords } : {}),
  }
  paintCompose(write)
  paintNeeds()
  const modelForScreen = { ...model, views: board ? { ...views, board } : views, runner: model.runner ?? lastRunner }
  const homeScreen = dscreen?.builtin === "home" && screen === dscreen.id
  show(renderApp(modelForScreen, screen, refreshedAt, write, overlay, refused, dismissedRefused, activityFilter, since, needsFilter, activityNewCount, appOpts), homeScreen ? navHost : appEl)
  if (homeScreen) {
    hoistChrome(navHost?.querySelector("nav") ?? null)
    paintHome()
  } else hoistChrome()
  paintAgents()
  restoreDrafts(appEl)
  applyNeeds(appEl)
  if (window.matchMedia("(min-width: 721px)").matches) {
    appEl?.querySelectorAll("details.col:not(.col-empty)").forEach((node) => node.setAttribute("open", ""))
  }
  bind(navHost)
  bind(utilityLinks)
  bind(contextHost)
  if (dscreen?.builtin !== "home") bind(appEl)
  if (listCursor >= 0) paintCursor()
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
  if (activityHoldScroll) {
    window.scrollTo(0, scrollY)
    activityHoldScroll = false
  }
  scheduleRelative()
  if (pendingRecord && detailEl?.hasAttribute("hidden")) {
    const id = pendingRecord
    pendingRecord = null
    void openRecord(id).catch(() => setStatus("reconnecting"))
  }
  probe()
}

function paintLast(): void {
  if (lastModel) paint(lastModel, lastBoard)
}

async function reload(chatChanged = true) {
  if (authDead) return
  const snapRes = await api(`/api/snapshot?since=${since}`)
  const snap = await snapRes.json() as { seq: number; journal: string; write?: boolean; project?: string; runner?: { state: string; why: string }; views: Record<string, unknown> }
  seq = snap.seq
  stopped = snap.journal === "stopped"
  refreshedAt = Date.now()
  bannerWhen = stopped ? latestAge(snap.views) : ago(0)
  if (snap.project) {
    const node = document.querySelector("#project")
    if (node) {
      node.textContent = snap.project
      node.setAttribute("title", snap.project)
      node.setAttribute("aria-label", snap.project)
    }
  }
  if (snap.runner) lastRunner = snap.runner
  writeMode = Boolean(snap.write)
  await loadInbox()
  setStatus(stopped ? "journal stopped" : "live")
  if (activityN > 50) {
    const res = await api(`/api/view/activity?n=${activityN}`)
    if (res.ok) snap.views.activity = await res.json()
  }
  lastDomains = (snap.views.domains as { items?: DomainInfo[] } | undefined)?.items ?? []
  const home = globalHome(lastDomains)
  const hash = hashParamsOf(location.hash)
  const named = Boolean(pendingRecord) || ["screen", "domain", "dscreen", "record", "agents"].some((key) => hash.has(key))
  if (home && ((screen === "home" && (!selectedDomain || selectedDomain === home.name)) || (!named && !screen && !selectedDomain))) {
    selectedDomain = home.name
    domainScreenId = home.id
    screen = home.id
  }
  if (!selectedDomain) selectedDomain = lastDomains.find((domain) => domain.scope !== "global")?.name ?? ""
  if (!screen) {
    domainScreenId = lastDomains.find((domain) => domain.name === selectedDomain)?.screens?.[0]?.id ?? ""
    screen = hashParamsOf(location.hash).has("domain") ? domainScreenId || "needs" : "needs"
    if (screen === "needs") domainScreenId = ""
  }
  if (screen === "board" && !domainScreenId) selectedDomain = lastDomains.find((domain) => domain.scope !== "global")?.name ?? selectedDomain
  const dscreen = currentDomainScreen()
  if (home) await loadHome(chatChanged)
  if (dscreen && screen === dscreen.id && !dscreen.builtin) {
    const kinds = (dscreen.kinds ?? []).join(",")
    const statuses = (dscreen.statuses ?? []).join(",")
    const q = new URLSearchParams()
    if (kinds) q.set("kind", kinds)
    if (statuses) q.set("status", statuses)
    const res = await api(`/api/view/records?${q}`)
    if (res.ok) {
      const body = await res.json() as { items?: RecordRow[] }
      domainRecords = Array.isArray(body.items) ? body.items : []
    } else domainRecords = []
  } else domainRecords = []
  if (screen === "board" || dscreen?.builtin === "board") {
    const loaded = await kindBoards()
    if (loaded.unauthorized) { killAuth("invalid"); return }
    kind = resolveBoardKind(kind, loaded.counts, kindExplicit)
    const present = Object.entries(loaded.byKind).filter(([name]) => (loaded.counts[name] ?? 0) > 0).map(([, body]) => body)
    const source = kind === "all" ? mergeBoardColumns(present) : (loaded.byKind[kind] ?? { columns: [] })
    const board = { ...source, counts: loaded.counts, kind }
    paint(snap, board)
  } else paint(snap)
}

async function openSession(id: string) {
  const res = await api(`/api/session/${encodeURIComponent(id)}`)
  const body = res.ok ? await res.json() as { drawer?: Parameters<typeof renderSessionDrawer>[0]; text?: boolean } : {}
  if (!detailEl || !body.drawer) return
  openForNew = undefined
  refreshNewLabel()
  if (document.activeElement instanceof HTMLElement) detailReturn = document.activeElement
  detailEl.removeAttribute("hidden")
  detailEl.setAttribute("role", "dialog")
  detailEl.setAttribute("aria-modal", "true")
  setBackdrop(true)
  activityText = body.text === true
  detailEl.removeAttribute("aria-labelledby")
  show(renderSessionDrawer(body.drawer), detailEl)
  bind(detailEl)
  const closeBtn = detailEl.querySelector<HTMLElement>("[data-back], [data-detail-close]")
  closeBtn?.focus()
}

async function openRecord(id: string) {
  const res = await api(`/api/record/${encodeURIComponent(id)}`)
  if (!res.ok || !detailEl) return
  if (document.activeElement instanceof HTMLElement) detailReturn = document.activeElement
  detailEl.removeAttribute("hidden")
  detailEl.setAttribute("role", "dialog")
  detailEl.setAttribute("aria-modal", "true")
  setBackdrop(true)
  const record = await res.json() as OpenRecord & Record<string, unknown> & {
    links?: { type: string; target: string }[]; cites?: string[]; refs?: string[]; options?: unknown
  }
  openForNew = { ...record, parent: record.links?.find((link) => link.type === "part_of")?.target ??
    [...(record.cites ?? []), ...(record.refs ?? [])].find((id) => id.startsWith("S-")) ??
    record.links?.find((link) => link.type === "depends_on" && link.target.startsWith("S-"))?.target }
  refreshNewLabel()
  const needs = lastViews?.needs as { items?: { id: string; sameAs?: string[]; sameAsHash?: string }[] } | undefined
  const group = needs?.items?.find((item) => item.sameAs?.length && (item.id === id || item.sameAs.includes(id)))
  if (group?.id === id) Object.assign(record, { sameAs: group.sameAs, sameAsHash: group.sameAsHash })
  else if (group) record.options = []
  detailEl.setAttribute("aria-labelledby", "record-title")
  show(renderRecord(record, writeMode, Date.now()), detailEl)
  bind(detailEl)
  const params = hashParamsOf(location.hash)
  if (params.get("record") !== id) {
    params.set("record", id)
    history.pushState(null, "", location.pathname + location.search + `#${params.toString()}`)
    detailPushed = true
  }
  pendingRecord = id
  const closeBtn = detailEl.querySelector<HTMLElement>("[data-back], [data-detail-close]")
  closeBtn?.focus()
  probe()
}

function eventData(part: string): string | undefined {
  return part.split("\n").find((line) => line.startsWith("data: "))
}

async function stream() {
  if (authDead) return
  const res = await fetch(`/api/stream?after=${seq}`, {
    headers: { Authorization: `Bearer ${token}`, "Last-Event-ID": String(seq) },
    signal: loopAbort?.signal,
  })
  if (isAuthStatus(res.status)) {
    killAuth("invalid")
    return
  }
  if (!res.ok || !res.body) { setStatus("reconnecting"); return }
  streamLive = true
  paintNeeds()
  reconnectDelay = 1000
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ""
  while (true) {
    if (authDead) break
    const chunk = await reader.read()
    if (chunk.done) break
    buf += decoder.decode(chunk.value, { stream: true })
    const parts = buf.split("\n\n")
    buf = parts.pop() ?? ""
    for (const part of parts) {
      if (part.includes("event: error")) setStatus("reconnecting")
      else if (part.includes("event: inbox")) {
        const dataLine = eventData(part)
        if (dataLine) {
          try {
            inboxOverlay = JSON.parse(dataLine.slice(6)) as InboxOverlay
            overlayReceivedAt = Date.now()
            rememberDepositedAt(inboxOverlay.items, overlayReceivedAt)
            pruneDepositedAt(inboxOverlay.items)
            syncOptimisticFromOverlay()
            paintLast()
          } catch { await loadInbox().catch(() => {}); paintLast() }
        } else {
          await loadInbox().catch(() => {})
          paintLast()
        }
        setStatus(stopped ? "journal stopped" : "live")
      } else if (part.includes("event: activity")) {
        const dataLine = eventData(part)
        if (dataLine) {
          try {
            const body = JSON.parse(dataLine.slice(6)) as { html?: string; lines?: Record<string, unknown>[]; text?: boolean; feed?: { key?: string; session?: string }[] }
            if (lastViews && typeof body.html === "string") lastViews.work = body.html
            if (lastViews && Array.isArray(body.lines)) {
              const activity = (lastViews.activity && typeof lastViews.activity === "object" ? lastViews.activity : { events: [] }) as { lines?: Record<string, unknown>[]; feed?: { key?: string; session?: string }[] }
              activity.lines = [...(activity.lines ?? []), ...body.lines].slice(-200)
              if (Array.isArray(body.feed)) {
                const keys = new Set(body.feed.map((item) => item.key).filter(Boolean))
                const kept = (activity.feed ?? []).filter((item) => !item.session || !keys.has(item.key))
                activity.feed = [...body.feed, ...kept]
              }
              lastViews.activity = activity
              if (typeof body.text === "boolean") activityText = body.text
            }
            if (homePage) paintHome()
            else if (screen === "activity") paintLast()
          } catch { /* the next snapshot replaces the rows */ }
        }
      } else if (part.includes("event: reset") || part.includes("event: changed")) {
        const data = eventData(part)
        const chatChanged = part.includes("event: reset") || Boolean(data && JSON.parse(data.slice(6)).chat)
        await reload(chatChanged).catch(() => setStatus("reconnecting"))
      }
    }
  }
  streamLive = false
}

async function loop() {
  const gen = ++loopGen
  loopAbort?.abort()
  loopAbort = new AbortController()
  streamLive = false
  paintNeeds()
  for (;;) {
    if (authDead || gen !== loopGen) return
    try {
      await reload()
      if (authDead || gen !== loopGen) return
      await stream()
      if (authDead || gen !== loopGen) return
    } catch (error) {
      streamLive = false
      if (authDead || gen !== loopGen) return
      if (error instanceof Error && error.message === "auth") return
    }
    if (authDead || gen !== loopGen) return
    setStatus("reconnecting")
    const wait = reconnectDelay
    reconnectDelay = Math.min(reconnectDelay * 2, 15_000)
    await new Promise((resolve) => setTimeout(resolve, wait))
  }
}

setInterval(() => {
  if (authDead) return
  if (offlineNow()) {
    streamLive = false
    setStatus("reconnecting")
    return
  }
  if (streamLive && !stopped && refreshedAt) setStatus("live")
}, 1000)

window.addEventListener("offline", () => {
  if (authDead) return
  streamLive = false
  setStatus("reconnecting")
  loopAbort?.abort()
})

window.addEventListener("online", () => {
  if (authDead || !started) return
  reconnectDelay = 1000
  void loop()
})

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
  if (dialog?.open || document.querySelector("#agents-drawer[open]")) return true
  if (detailEl && !detailEl.hasAttribute("hidden")) return true
  if (helpEl && !helpEl.hasAttribute("hidden")) return true
  if (jumpEl && !jumpEl.hasAttribute("hidden")) return true
  return false
}

function cursorItems(): HTMLElement[] {
  if (!appEl) return []
  if (screen === "needs") return [...appEl.querySelectorAll<HTMLElement>("article[data-need]")]
  if (screen === "board") return [...appEl.querySelectorAll<HTMLElement>(".board article.card:not([hidden])")]
  if (screen === "activity") return [...appEl.querySelectorAll<HTMLElement>(".act-group[data-event], .act-runner[data-event]")]
  return []
}

function paintCursor(): void {
  const items = cursorItems()
  if (!items.length) { listCursor = -1; return }
  if (listCursor < 0) listCursor = 0
  if (listCursor >= items.length) listCursor = items.length - 1
  paintListCursor(items, listCursor)
}

function moveCursor(delta: number): void {
  const items = cursorItems()
  if (!items.length) return
  listCursor = nextListCursor(items.length, listCursor, delta)
  paintCursor()
}

function openCursor(): void {
  const item = cursorItems()[listCursor]
  const session = item?.querySelector<HTMLElement>("[data-session]")
  if (session) { session.click(); return }
  openListItem(item)
}

function decideOnCursor(action: "approve" | "reject"): void {
  const form = cursorItems()[listCursor]?.querySelector("form[data-decide]")
  if (!(form instanceof HTMLFormElement)) return
  selectDecide(form, action)
}

function jumpUniverse(): JumpItem[] {
  const cards = listedRecords(lastViews)
    .filter((item) => item.id)
    .map((item) => ({ id: String(item.id), title: String(item.title ?? ""), actor: "" }))
  const events = ((lastModel?.views?.activity as { events?: Record<string, unknown>[] } | undefined)?.events ?? [])
    .filter((event) => event.record)
    .map((event) => ({
      id: String(event.record),
      title: String(event.title ?? ""),
      actor: String(event.actor ?? ""),
      record: String(event.record),
    }))
  return [...cards, ...events]
}

function closeJump(): void {
  jumpEl?.setAttribute("hidden", "")
  setBackdrop(Boolean(detailEl && !detailEl.hasAttribute("hidden")) || Boolean(composerDialog()?.open))
}

function paintJumpList(): void {
  const list = jumpEl?.querySelector("#jump-list")
  if (!(list instanceof HTMLElement)) return
  if (!jumpHits.length) { list.innerHTML = ""; return }
  if (jumpIndex < 0) jumpIndex = 0
  if (jumpIndex >= jumpHits.length) jumpIndex = jumpHits.length - 1
  list.innerHTML = jumpHits.map((item, i) => {
    const label = `${item.id}${item.title ? ` · ${item.title}` : ""}${item.actor ? ` · ${item.actor}` : ""}`
    return `<li role="option" data-jump="${esc(item.record || item.id)}" aria-selected="${i === jumpIndex ? "true" : "false"}">${esc(label)}</li>`
  }).join("")
  list.querySelector(`[aria-selected="true"]`)?.scrollIntoView({ block: "nearest" })
}

function refreshJump(): void {
  const all = jumpUniverse()
  const count = jumpEl?.querySelector("[data-jump-count]")
  if (count) count.textContent = searchLoadedLabel(all.length)
  const input = jumpEl?.querySelector("input")
  jumpHits = jumpQuery(all, input instanceof HTMLInputElement ? input.value : "")
  paintJumpList()
}

function openJump(): void {
  if (!jumpEl) return
  jumpEl.removeAttribute("hidden")
  setBackdrop(true)
  jumpIndex = 0
  const input = jumpEl.querySelector("input")
  if (input instanceof HTMLInputElement) input.value = ""
  refreshJump()
  if (input instanceof HTMLInputElement) input.focus()
}

function openJumpSelection(): void {
  const hit = jumpHits[jumpIndex]
  const id = hit?.record || hit?.id
  if (!id) return
  closeJump()
  void openRecord(id)
}

function showNoteError(note: HTMLTextAreaElement | null, form: ParentNode | null, error: string): void {
  if (note) {
    note.setAttribute("aria-invalid", "true")
    note.focus()
    if (note.dataset.draft) noteErrors.set(note.dataset.draft, error)
  }
  const err = form?.querySelector("[data-note-error]")
  if (err instanceof HTMLElement) { err.hidden = false; err.textContent = error }
}

function runSelectedDecide(form: HTMLFormElement): void {
  const picked = form.querySelector('input[name^="decide-action-"]:checked')
  const noteEl = form.querySelector("textarea[data-note]")
  const note = noteEl instanceof HTMLTextAreaElement ? noteEl : null
  const decision = decideShortcut(picked instanceof HTMLInputElement ? picked.value : null, note?.value ?? "")
  const hint = form.querySelector("[data-decide-hint]")
  if (decision.kind === "hint") { if (hint instanceof HTMLElement) hint.hidden = false; return }
  if (hint instanceof HTMLElement) hint.hidden = true
  if (decision.kind === "error") { showNoteError(note, form, decision.error); return }
  const btn = form.querySelector(`[data-act="${decision.action}"]`)
  if (btn instanceof HTMLButtonElement) btn.click()
}

document.addEventListener("keydown", (event) => {
  if (!composerDialog()?.open && !typingTarget(event.target) && !event.metaKey && !event.ctrlKey && !event.altKey &&
    event.key.toLowerCase() === "n" && (openForNew || document.querySelector("#agents-drawer[open]"))) {
    event.preventDefault()
    openComposer()
    return
  }
  if (document.querySelector("#agents-drawer[open]") && !composerDialog()?.open) return
  if (!composerDialog()?.open && detailEl && !detailEl.hasAttribute("hidden")) trapFocus(detailEl as HTMLElement, event)
  if (jumpEl && !jumpEl.hasAttribute("hidden")) {
    if (event.key === "Escape") { event.preventDefault(); closeJump(); return }
    if (event.key === "ArrowDown") { event.preventDefault(); jumpIndex++; paintJumpList(); return }
    if (event.key === "ArrowUp") { event.preventDefault(); jumpIndex--; paintJumpList(); return }
    if (event.key === "Enter") { event.preventDefault(); openJumpSelection(); return }
    return
  }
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
    if (helpEl && !helpEl.hasAttribute("hidden")) {
      helpEl.setAttribute("hidden", "")
      setBackdrop(false)
      return
    }
    if (phoneOptions?.open) {
      phoneOptions.open = false
      phoneOptions.querySelector("summary")?.focus()
      return
    }
    statusEl?.querySelectorAll("details[open]").forEach((panel) => panel.removeAttribute("open"))
    document.querySelector("nav details.more[open]")?.removeAttribute("open")
    domainHost?.querySelector("details[open]")?.removeAttribute("open")
    return
  }
  if (event.metaKey || event.ctrlKey || event.altKey) return
  if (action && "agents" in action) {
    event.preventDefault()
    openAgents()
    return
  }
  if (action && "domains" in action) {
    const details = domainHost?.querySelector("details")
    if (details) {
      event.preventDefault()
      details.open = !details.open
      details.querySelector<HTMLElement>(details.open ? "[aria-checked=true]" : "summary")?.focus()
    }
    return
  }
  if (action && "compose" in action) {
    if (writeMode) {
      event.preventDefault()
      openComposer()
    }
    return
  }
  if (action && "help" in action) {
    if (!helpEl) return
    event.preventDefault()
    if (helpEl.hasAttribute("hidden")) {
      helpEl.removeAttribute("hidden")
      setBackdrop(true)
    } else {
      helpEl.setAttribute("hidden", "")
      setBackdrop(false)
    }
    return
  }
  if (action && "search" in action) {
    event.preventDefault()
    openJump()
    return
  }
  if (action && "move" in action) {
    event.preventDefault()
    moveCursor(action.move)
    return
  }
  if (action && "open" in action) {
    if (event.target instanceof HTMLElement && event.target.closest(".chrome :is(a, button, summary)")) return
    event.preventDefault()
    openCursor()
    return
  }
  if (action && "decide" in action) {
    event.preventDefault()
    decideOnCursor(action.decide)
    return
  }
  if (action && "screen" in action) navigate(action.screen)
})

document.querySelector("#backdrop")?.addEventListener("click", () => {
  if (composerDialog()?.open) closeComposer()
  else if (helpEl && !helpEl.hasAttribute("hidden")) {
    helpEl.setAttribute("hidden", "")
    setBackdrop(false)
  } else if (jumpEl && !jumpEl.hasAttribute("hidden")) closeJump()
  else closeDetail()
})

document.querySelector("#help button")?.addEventListener("click", () => {
  helpEl?.setAttribute("hidden", "")
  setBackdrop(false)
})
jumpEl?.querySelector("input")?.addEventListener("input", () => { jumpIndex = 0; refreshJump() })
jumpEl?.addEventListener("click", (event) => {
  const opt = event.target instanceof HTMLElement ? event.target.closest("[data-jump]") : null
  if (!(opt instanceof HTMLElement)) return
  const id = opt.dataset.jump
  if (!id) return
  closeJump()
  void openRecord(id)
})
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
    void openRecord(pendingRecord).catch(() => setStatus("reconnecting"))
    return
  }
  void reload().catch(() => setStatus("reconnecting"))
})

window.addEventListener("popstate", () => {
  const record = hashParamsOf(location.hash).get("record")
  if (!record && detailEl && !detailEl.hasAttribute("hidden")) {
    detailPushed = false
    clearDetailUi()
  } else if (record) void openRecord(record).catch(() => setStatus("reconnecting"))
})

agentsOpener?.addEventListener("click", openAgents)
searchOpener?.addEventListener("click", () => {
  if (phoneOptions) phoneOptions.open = false
  openJump()
})
document.addEventListener("click", (event) => {
  for (const panel of document.querySelectorAll("details.status-pill[open], .chrome .more[open], #domain-host details[open], #phone-options[open]")) {
    if (event.target instanceof Node && event.target.isConnected && !panel.contains(event.target)) panel.removeAttribute("open")
  }
})
statusEl?.addEventListener("click", (event) => {
  const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-status-requeue]") : null
  const id = button?.dataset.statusRequeue
  if (!button || !id || button.disabled) return
  button.disabled = true
  void postAction({ action: "requeue", id }).catch(() => setStatus("reconnecting")).finally(() => { button.disabled = false })
})

if (!token) {
  killAuth("missing")
  probe()
} else {
  started = true
  void loadInbox().then(() => loop()).catch(() => setStatus("reconnecting"))
}
