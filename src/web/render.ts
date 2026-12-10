const MAX = 240
const TITLE_MAX = 2000
const SHOW = 50

const COLUMNS: { id: string; label: string; mark: string }[] = [
  { id: "queued", label: "Queued", mark: "○" },
  { id: "in_progress", label: "In progress", mark: "▶" },
  { id: "in_review", label: "In review", mark: "◆" },
  { id: "needs_you", label: "Needs you", mark: "!" },
  { id: "done", label: "Done", mark: "✓" },
  { id: "held", label: "Held", mark: "–" },
  { id: "failed", label: "Failed", mark: "×" },
]

export const SCREENS = ["needs", "board", "agents", "failures", "roadmap", "release", "activity"] as const

const SCREEN_LABELS: Record<(typeof SCREENS)[number], string> = {
  needs: "Needs me",
  board: "Board",
  agents: "Agents",
  failures: "Failures",
  roadmap: "Roadmap",
  release: "Release",
  activity: "Activity",
}

export const KIND_LABEL: Record<string, string> = {
  task: "Tâches",
  spec_row: "Spec rows",
  epic: "Epics",
  milestone: "Milestones",
  roadmap_phase: "Phases",
  release: "Releases",
  bug: "Bugs",
  risk: "Risks",
  idea: "Ideas",
}
export const KIND_KEYS = Object.keys(KIND_LABEL)

export const STATE_TEXT: Record<string, { text: string; command: string; after?: string }> = {
  live: { text: "Live · mis à jour il y a {when}", command: "" },
  reconnecting: { text: "Reconnexion… la page se met à jour dès que le flux revient.", command: "" },
  "journal stopped": {
    text: "Aucun serveur opencode n'écrit sur ce board. Tu vois le dernier état connu (dernier événement il y a {when}). Pour reprendre : ouvre opencode dans ce projet, ou lance",
    command: "openboard status",
  },
  "token missing": {
    text: "Pas de jeton. Ouvre l'URL imprimée par",
    command: "openboard web",
    after: "(le jeton est dans la partie après #, affichée une seule fois).",
  },
}

const EMPTY: Record<(typeof SCREENS)[number], string> = {
  needs: "Rien ne t'attend. Les agents travaillent seuls.",
  board: "Aucune fiche sur ce tableau.",
  agents: "Aucun rôle configuré.",
  failures: "Aucun échec enregistré.",
  roadmap: "Aucune phase sur la feuille de route.",
  release: "Aucune release en cours.",
  activity: "Aucun événement pour l'instant.",
}

const AGENT: Record<string, { label: string; mark: string; cls: string }> = {
  running: { label: "Running", mark: "▶", cls: "in_progress" },
  waiting: { label: "Waiting", mark: "○", cls: "queued" },
  suspended: { label: "Suspended", mark: "!", cls: "needs_you" },
  off: { label: "Off", mark: "–", cls: "held" },
}

export function ago(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 5) return "à l'instant"
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  const rem = m % 60
  if (h < 48) return rem ? `${h} h ${rem}` : `${h} h`
  return `${Math.floor(h / 24)} j`
}

export function esc(value: unknown): string {
  return escapeText(value, MAX)
}

function escapeText(value: unknown, max: number): string {
  const raw = value === null || value === undefined ? "" : typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : JSON.stringify(value)
  const clean = raw.replace(/[\u0000-\u001F\u007F]/g, "\uFFFD")
  const chars = [...clean]
  const shown = chars.length > max ? chars.slice(0, max - 1).join("") + "…" : clean
  return shown.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")
}

function titleAttr(value: unknown): string {
  return escapeText(value, TITLE_MAX)
}

function row(label: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return ""
  return `<p><span class="k">${esc(label)}</span> ${esc(value)}</p>`
}

function evidenceLine(value: unknown): string {
  if (value === null || value === undefined || value === "") return ""
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).slice(0, 12)
    const bits = entries.map(([key, val]) => `<span class="bit">${esc(String(key).replaceAll("_", " "))} : ${esc(val)}</span>`)
    return `<p class="evidence">${bits.join(`<span class="dot"> · </span>`)}</p>`
  }
  return `<p class="evidence">${esc(value)}</p>`
}

function flag(view: { truncated?: boolean } | undefined): string {
  return view?.truncated ? `<p class="cut">Liste tronquée (truncated).</p>` : ""
}

function empty(screen: (typeof SCREENS)[number]): string {
  const live = screen === "needs" ? `<span class="mark live">●</span> ` : ""
  return `<p class="empty">${live}${esc(EMPTY[screen])}</p>`
}

function copyBlock(command: string, label = "Copier"): string {
  if (!command) return ""
  return `<span class="copy"><code class="cmd">${esc(command)}</code><button type="button" data-copy="${esc(command)}">${esc(label)}</button></span>`
}

export function renderBanner(state: string, when = ""): string {
  const entry = STATE_TEXT[state] ?? { text: state, command: "" }
  const raw = when || "un moment"
  const shown = raw === "à l'instant" ? "à l'instant" : esc(raw)
  const text = entry.text.replaceAll("il y a {when}", shown === "à l'instant" ? "à l'instant" : `il y a ${shown}`).replaceAll("{when}", shown)
  const after = entry.after ? ` ${esc(entry.after)}` : ""
  const cls = state === "journal stopped" ? "stopped" : state === "token missing" ? "missing" : state === "reconnecting" ? "reconnecting" : "live"
  const mark = cls === "live" ? "●" : cls === "reconnecting" ? "…" : cls === "stopped" ? "■" : "!"
  return `<div class="banner is-${cls}" role="status" aria-live="polite"><span class="mark">${mark}</span> <span class="banner-text">${text}</span> ${copyBlock(entry.command)}${after}</div>`
}

function pill(cls: string, mark: string, label: string): string {
  return `<span class="pill is-${esc(cls)}"><span class="mark">${esc(mark)}</span> ${esc(label)}</span>`
}

function columnMeta(id: string): { id: string; label: string; mark: string } {
  return COLUMNS.find((c) => c.id === id) ?? { id, label: id, mark: "·" }
}

export function kindLabel(kind: string): string {
  if (KIND_LABEL[kind]) return KIND_LABEL[kind]
  const clean = kind.replace(/[^\p{L}\p{N}]+/gu, " ").trim()
  if (!clean) return "Autre"
  return clean.charAt(0).toUpperCase() + clean.slice(1)
}

export function kindCode(kind: string, extras: readonly string[] = []): string {
  if (kind === "all") return "a"
  const known = KIND_KEYS.indexOf(kind)
  if (known >= 0) return String(known + 1)
  const at = extras.indexOf(kind)
  return at >= 0 ? `e${at}` : "1"
}

export function kindFromCode(code: string, extras: readonly string[] = []): string {
  if (code === "a") return "all"
  if (!code || code === "0") return "task"
  if (code.startsWith("e")) return extras[Number(code.slice(1))] || "task"
  const n = Number(code)
  return KIND_KEYS[n - 1] || "task"
}

function rel(seconds: number): string {
  const text = ago(seconds)
  return text === "à l'instant" ? text : `il y a ${text}`
}

function metaLine(parts: string[]): string {
  const items = parts.filter(Boolean)
  if (!items.length) return ""
  return `<p class="meta">${items.map((part) => `<span class="bit">${part}</span>`).join(`<span class="dot"> · </span>`)}</p>`
}

function openButton(id: unknown, label: unknown): string {
  return `<button type="button" class="card-open" data-id="${esc(id)}">${esc(label)}</button>`
}

function dependBits(card: Record<string, unknown>): string {
  const ids = Array.isArray(card.openDependsOn) ? card.openDependsOn.map((id) => String(id)) : []
  const fromText = typeof card.blocked === "string" ? /^waiting on (.+)$/.exec(card.blocked)?.[1]?.split(",").map((id) => id.trim()).filter(Boolean) ?? [] : []
  const all = ids.length ? ids : fromText
  return all.map((id) => `<button type="button" class="chip" data-id="${esc(id)}">attend ${esc(id)}</button>`).join("")
}

function cardArticle(card: Record<string, unknown>, column: string, hidden: boolean): string {
  const spec = columnMeta(column)
  const reason = typeof card.blocked === "string" && !card.blocked.startsWith("waiting on ") ? esc(card.blocked) : ""
  const age = typeof card.ageSeconds === "number" ? rel(card.ageSeconds) : ""
  return `<article class="card is-${esc(column)}"${hidden ? " hidden" : ""}>
<p class="idline"><span class="id">${esc(card.id)}</span>${pill(column, spec.mark, spec.label)}</p>
<h3 class="title" title="${titleAttr(card.title)}">${openButton(card.id, card.title)}</h3>
${metaLine([card.role ? esc(card.role) : "", card.step ? esc(card.step) : "", dependBits(card), reason, age])}
</article>`
}

function columnBlock(column: { id: string; cards?: Record<string, unknown>[]; truncated?: boolean }): string {
  const spec = columnMeta(column.id)
  const cards = column.cards ?? []
  const n = cards.length
  const head = `${esc(spec.mark)} ${esc(spec.label)} · <span class="n">${n}</span>`
  if (!n) return `<details class="col col-empty is-${esc(column.id)}"><summary>${head}</summary></details>`
  const shown = cards.map((card, index) => cardArticle(card, column.id, index >= SHOW)).join("")
  const rest = Math.max(0, n - SHOW)
  const more = rest ? `<button type="button" data-more="${rest}">Afficher ${rest} de plus</button>` : ""
  const cut = column.truncated ? `<p class="cut">Liste tronquée (truncated).</p>` : ""
  const open = column.id === "needs_you" ? " open" : ""
  return `<details class="col is-${esc(column.id)}"${open}><summary><h2>${head}</h2></summary>${shown}${more}${cut}</details>`
}

export function renderNeeds(view: { items?: Record<string, unknown>[]; truncated?: boolean } | undefined): string {
  const items = view?.items ?? []
  if (!items.length) return `${empty("needs")}${flag(view)}`
  const cards = [...items].sort((a, b) => Number(b.ageSeconds ?? 0) - Number(a.ageSeconds ?? 0)).map((item) => `<article class="card is-needs_you">
<p class="idline"><span class="id">${esc(item.id)}</span>${pill("needs_you", "!", "Needs you")}</p>
<h3 class="title" title="${titleAttr(item.title)}">${openButton(item.id, item.title)}</h3>
${metaLine([item.kind ? esc(kindLabel(String(item.kind))) : "", typeof item.ageSeconds === "number" ? (ago(item.ageSeconds) === "à l'instant" ? "à l'instant" : `depuis ${ago(item.ageSeconds)}`) : ""])}
${item.summary ? `<p class="summary">${esc(item.summary)}</p>` : ""}
${evidenceLine(item.evidence)}
<section class="reply"><h4>Pour répondre</h4><p>Read only. ${copyBlock(String(item.reply ?? ""))}</p></section>
</article>`).join("")
  return cards + flag(view)
}

export function mergeBoardColumns(views: { columns?: { id: string; cards?: Record<string, unknown>[]; truncated?: boolean }[]; truncated?: boolean }[]): { kind: string; columns: { id: string; cards: Record<string, unknown>[]; truncated: boolean }[]; truncated: boolean } {
  const order: string[] = []
  const byId = new Map<string, { id: string; cards: Record<string, unknown>[]; truncated: boolean }>()
  let truncated = false
  for (const view of views) {
    if (view.truncated) truncated = true
    for (const column of view.columns ?? []) {
      let slot = byId.get(column.id)
      if (!slot) {
        slot = { id: column.id, cards: [], truncated: false }
        byId.set(column.id, slot)
        order.push(column.id)
      }
      if (column.cards?.length) slot.cards = slot.cards.concat(column.cards)
      if (column.truncated) slot.truncated = true
    }
  }
  return { kind: "all", truncated, columns: order.map((id) => byId.get(id)!) }
}

export function renderBoard(view: { kind?: string; counts?: Record<string, number>; columns?: { id: string; cards?: Record<string, unknown>[]; truncated?: boolean }[]; truncated?: boolean } | undefined): string {
  const counts = view?.counts ?? {}
  const active = view?.kind || "task"
  const extras = Object.keys(counts).filter((key) => !KIND_KEYS.includes(key))
  const keys = [...KIND_KEYS, ...extras]
  const buttons: string[] = []
  for (const key of keys) {
    const n = counts[key] ?? (key === active ? (view?.columns ?? []).reduce((sum, column) => sum + (column.cards?.length ?? 0), 0) : 0)
    if (n === 0 && key !== active) continue
    if (!view?.counts && key !== active) continue
    buttons.push(`<button type="button" data-kind="${kindCode(key, extras)}" aria-pressed="${key === active ? "true" : "false"}">${esc(kindLabel(key))} <span class="n">${n}</span></button>`)
  }
  if (view?.counts) {
    const sum = Object.values(counts).reduce((total, n) => total + (Number(n) || 0), 0)
    buttons.unshift(`<button type="button" data-kind="${kindCode("all", extras)}" aria-pressed="${active === "all" ? "true" : "false"}">Tous <span class="n">${sum}</span></button>`)
  } else {
    const n = (view?.columns ?? []).reduce((sum, column) => sum + (column.cards?.length ?? 0), 0)
    buttons.length = 0
    buttons.push(`<button type="button" data-kind="${kindCode(active, extras)}" aria-pressed="true">${esc(kindLabel(active))} <span class="n">${n}</span></button>`)
  }
  const columns = view?.columns ?? COLUMNS.map((c) => ({ id: c.id, cards: [] }))
  const ordered = [...columns]
  const needs = ordered.find((column) => column.id === "needs_you")
  if (needs && (needs.cards?.length ?? 0) > 0) {
    ordered.splice(ordered.indexOf(needs), 1)
    ordered.unshift(needs)
  }
  const filled = ordered.filter((column) => (column.cards?.length ?? 0) > 0).map(columnBlock).join("")
  const blank = ordered.filter((column) => (column.cards?.length ?? 0) === 0).map(columnBlock).join("")
  const body = filled || blank ? `<div class="cols">${filled}</div><div class="rest">${blank}</div>` : empty("board")
  return `<div class="filters" role="group" aria-label="Filtres">${buttons.join("")}</div>${body}${flag(view)}`
}

function agentClass(kind: string): string {
  if (kind === "running" || kind === "waiting" || kind === "suspended") return kind
  return "off"
}

export function renderAgents(view: { roles?: Record<string, unknown>[]; truncated?: boolean } | undefined, now = 0): string {
  const roles = view?.roles ?? []
  if (!roles.length) return `${empty("agents")}${flag(view)}`
  return roles.map((role) => {
    const state = role.state && typeof role.state === "object" ? role.state as { kind?: string; detail?: string } : { kind: "off", detail: "" }
    const why = String(state.detail || "Aucun détail.").replace(/\s*Fix:\s*undefined\s*$/, "")
    const cls = agentClass(String(state.kind ?? "off"))
    const look = AGENT[cls] ?? AGENT.off!
    const exit = role.lastExit && typeof role.lastExit === "object" ? role.lastExit as { ts?: string; outcome?: string } : undefined
    const when = exit?.ts ? rel((now - Date.parse(exit.ts)) / 1000) : ""
    return `<article class="card is-agent is-${look.cls}"><h2>${esc(role.role)}</h2>${pill(look.cls, look.mark, look.label)}<p>${esc(why)}</p>${row("modèle", role.model)}${when ? `<p class="meta"><span class="bit">${esc(when)}</span></p>` : ""}</article>`
  }).join("") + flag(view)
}

export function renderFailures(view: { events?: Record<string, unknown>[]; records?: Record<string, unknown>[]; truncated?: boolean } | undefined): string {
  const events = view?.events ?? []
  const records = view?.records ?? []
  if (!events.length && !records.length) return `${empty("failures")}${flag(view)}`
  const drawn = [...events].sort((a, b) => String(b.ts ?? "").localeCompare(String(a.ts ?? ""))).map((event) => `<article class="card is-failed">
<h3 class="title" title="${titleAttr(event.message)}">${openButton(event.record, event.message || event.causeKind)}</h3>
<p>${esc(event.role)} · ${esc(event.causeKind)}</p>
<section class="reply"><h4>Remède</h4><p>Lis la cause, puis relance avec ${copyBlock("openboard status")}</p></section>
</article>`).join("")
  const cards = records.map((record) => `<article class="card is-failed"><p class="idline"><span class="id">${esc(record.id)}</span>${pill("failed", "×", "Failed")}</p><h3 class="title" title="${titleAttr(record.title)}">${openButton(record.id, record.title)}</h3><p>${esc(record.reason)}</p><section class="reply"><h4>Remède</h4><p>${copyBlock("openboard status")}</p></section></article>`).join("")
  return drawn + cards + flag(view)
}

function bar(done: number, total: number): string {
  const label = `${done} faites sur ${total}`
  const filled = total > 0 ? Math.round((done / total) * 10) : 0
  const bits = Array.from({ length: 10 }, (_, i) => `<span class="bit${i < filled ? " on" : ""}"></span>`).join("")
  return `<div class="bar" role="img" aria-label="${esc(label)}">${bits}</div><p class="alt">${esc(label)}</p>`
}

function countsOf(node: Record<string, unknown>): { done: number; total: number } {
  const counts = node.counts && typeof node.counts === "object" ? node.counts as Record<string, unknown> : {}
  const done = Number(counts.done) || 0
  const total = Object.values(counts).reduce<number>((sum, n) => sum + (Number(n) || 0), 0)
  return { done, total }
}

export function renderRoadmap(view: { nodes?: Record<string, unknown>[]; truncated?: boolean } | undefined): string {
  const nodes = view?.nodes ?? []
  if (!nodes.length) return `${empty("roadmap")}${flag(view)}`
  const walk = (node: Record<string, unknown>, phase: boolean): string => {
    const { done, total } = countsOf(node)
    const children = Array.isArray(node.children) ? node.children as Record<string, unknown>[] : []
    const inner = children.map((child) => walk(child, false)).join("")
    if (!phase) return `<li><button type="button" class="chip" data-id="${esc(node.id)}">${esc(node.id)}</button> <span class="title" title="${titleAttr(node.title)}">${esc(node.title)}</span>${inner ? `<ul>${inner}</ul>` : ""}</li>`
    return `<section class="phase"><h2><span class="title" title="${titleAttr(node.title)}">${esc(node.title)}</span></h2>${bar(done, total)}${inner ? `<ul class="epics">${inner}</ul>` : ""}</section>`
  }
  return nodes.map((node) => walk(node, true)).join("") + flag(view)
}

export function renderRelease(view: { releases?: Record<string, unknown>[]; truncated?: boolean } | undefined): string {
  const items = view?.releases ?? []
  if (!items.length) return `${empty("release")}${flag(view)}`
  return items.map((item) => {
    const blockers = Array.isArray(item.blockers) ? item.blockers as Record<string, unknown>[] : []
    const list = Array.isArray(item.checklist) ? item.checklist as Record<string, unknown>[] : []
    const ships = Array.isArray(item.ships) ? item.ships as Record<string, unknown>[] : []
    const blocked = blockers.map((b) => `<li><button type="button" class="chip" data-id="${esc(b.id)}">${esc(b.id)}</button> ${esc(b.why)}</li>`).join("")
    const checks = list.map((step) => {
      const done = step.state === "done"
      return `<li><span class="mark">${done ? "✓" : "○"}</span> ${done ? "Fait" : "À faire"} : ${esc(step.step)}</li>`
    }).join("")
    const content = ships.map((ship) => `<li>${esc(ship.id)} ${esc(ship.title)}</li>`).join("")
    return `<article class="card"><p class="idline"><span class="id">${esc(item.id)}</span></p><h3 class="title" title="${titleAttr(item.title)}">${openButton(item.id, item.title)}</h3>${blocked ? `<section><h4>Bloqueurs</h4><ul>${blocked}</ul></section>` : ""}<ul class="checks">${checks}</ul>${content ? `<ul>${content}</ul>` : ""}</article>`
  }).join("") + flag(view)
}

function dayOf(ts: string): string {
  const parsed = Date.parse(ts)
  if (!Number.isFinite(parsed)) return "Date inconnue"
  return new Date(parsed).toISOString().slice(0, 10)
}

export function renderActivity(view: { events?: Record<string, unknown>[]; truncated?: boolean } | undefined, now = 0): string {
  const events = view?.events ?? []
  if (!events.length) return `${empty("activity")}${flag(view)}`
  const groups = new Map<string, Record<string, unknown>[]>()
  for (const event of events) {
    const day = dayOf(String(event.ts ?? ""))
    const list = groups.get(day) ?? []
    list.push(event)
    groups.set(day, list)
  }
  const body = [...groups].map(([day, list]) => `<section><h2>${esc(day)}</h2>${list.map((event) => {
    const ts = String(event.ts ?? "")
    const parsed = Date.parse(ts)
    const when = Number.isFinite(parsed) ? rel((now - parsed) / 1000) : esc(ts)
    const iso = Number.isFinite(parsed) ? new Date(parsed).toISOString() : ""
    return `<article class="card" data-event="${esc(`${ts}|${event.verb}|${event.record}`)}"><time title="${esc(iso)}">${when}</time><p class="title">${openButton(event.record, `${event.actor} · ${event.verb}`)}</p><p>${esc(event.detail)}</p></article>`
  }).join("")}</section>`).join("")
  return body + flag(view)
}

export function renderRecord(record: Record<string, unknown> | undefined): string {
  if (!record) return `<article class="panel">${empty("needs")}</article>`
  const history = Array.isArray(record.history) ? record.history as Record<string, unknown>[] : []
  const lines = history.map((entry) => {
    const ts = String(entry.ts ?? "")
    const iso = Number.isFinite(Date.parse(ts)) ? new Date(ts).toISOString() : ""
    return `<li><time title="${esc(iso)}">${esc(ts)}</time> ${esc(entry.event)} ${esc(entry.reason ?? "")}</li>`
  }).join("")
  const reply = typeof record.reply === "string" ? record.reply : ""
  return `<article class="panel card"><button type="button" data-back>Retour</button><p class="idline">${esc(record.id)}</p><h2 class="title" title="${titleAttr(record.title)}">${esc(record.title)}</h2>${row("kind", record.kind)}${row("status", record.status)}${row("phase", record.phase)}${row("step", record.step)}${row("reason", record.reason)}${row("pending", record.pending)}<section><h2>Chronologie</h2><ol>${lines}</ol></section>${reply ? `<section class="reply"><h2>Pour répondre</h2>${copyBlock(reply)}</section>` : `<p class="reply">Read only. Decisions stay in opencode, the approval form, or the owner agent.</p>`}${record.truncated ? `<p class="cut">Liste tronquée (truncated).</p>` : ""}</article>`
}

const RENDER: Partial<Record<(typeof SCREENS)[number], (view: never) => string>> = {
  needs: renderNeeds,
  board: renderBoard,
  failures: renderFailures,
  roadmap: renderRoadmap,
  release: renderRelease,
}

export function renderNav(current: string, needsCount = 0): string {
  const buttons = SCREENS.map((name) => {
    const badge = name === "needs" && needsCount > 0 ? ` <span class="badge">${needsCount}</span>` : ""
    return `<button type="button" data-screen="${name}"${name === current ? ` aria-current="page"` : ""}>${SCREEN_LABELS[name]}${badge}</button>`
  }).join("")
  return `<nav aria-label="Écrans">${buttons}</nav>`
}

export function renderApp(model: { views?: Record<string, unknown>; journal?: string }, screen: string, now = 0): string {
  const name = SCREENS.includes(screen as (typeof SCREENS)[number]) ? screen as (typeof SCREENS)[number] : "needs"
  const needs = model.views?.needs as { items?: unknown[] } | undefined
  const count = Array.isArray(needs?.items) ? needs.items.length : 0
  const view = model.views?.[name] as never
  const body = name === "agents" ? renderAgents(view, now) : name === "activity" ? renderActivity(view, now) : RENDER[name]!(view)
  return `${renderNav(name, count)}<div class="screen"><h1>${SCREEN_LABELS[name]}</h1>${body}</div>`
}
