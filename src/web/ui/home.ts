import type { Message, Proposal } from "../../chat.ts"
import { domainLabel } from "../domains.ts"
import { ago, HOME, kindLabel } from "../text.ts"
import { button, h } from "./dom.ts"

type Row = Record<string, unknown>
export type ListedProposal = Proposal & {
  state: "Pending" | "Queued" | "Applied" | "Stalled" | "Refused" | "Stale"
  reason?: string
}
export type Chat = { messages: (Message & { pending?: true })[]; proposals: ListedProposal[]; write: boolean }
export type Pulse = { domains: {
  name: string; title: string; metric: { value: number; label: string }; context?: string
  state: "Healthy" | "Needs you" | "On track" | "Blocked"; waiting: number; screen: string
}[] }

const stateClass = { Healthy: "ok", "Needs you": "warn", "On track": "accent", Blocked: "danger" }
const dismissKey = (id: string) => `openboard-dismissed:${id}`

export function home(actions: {
  navigate: (screen: string, domain?: string) => void
  record: (id: string) => void
  session?: (id: string) => void
  send: (text: string) => Promise<boolean>
  confirm: (proposal: ListedProposal) => Promise<boolean>
  edit: (proposal: ListedProposal) => void
  toast: (message: string) => void
}) {
  const pulse = h("section", { class: "pulse", "aria-label": HOME.pulse })
  const stream = h("div", { class: "chat-stream", role: "log", "aria-live": "polite", "aria-label": HOME.message })
  const composer = h("textarea", { rows: 2, "aria-label": HOME.message, disabled: true })
  const send = h("button", { type: "submit", class: "primary", disabled: true }, HOME.send)
  const readonly = h("p", { class: "quiet", hidden: true }, HOME.readOnly)
  const form = h("form", { class: "chat-compose" }, composer, send, readonly)
  const needs = h("div", null)
  const today = h("div", null)
  const working = h("div", null)
  working.addEventListener("click", (event) => {
    const row = (event.target as Element | null)?.closest<HTMLElement>("[data-session], [data-record]")
    const session = row?.dataset.session
    if (session && actions.session) { actions.session(session); return }
    const id = row?.dataset.record
    if (id) actions.record(id)
  })
  const openAll = h("a", { href: "#screen=needs" }, HOME.openAll)
  openAll.addEventListener("click", (event) => { event.preventDefault(); actions.navigate("needs") })
  today.addEventListener("click", (event) => {
    const link = (event.target as Element | null)?.closest("a")
    if (!link || !link.getAttribute("href")?.includes("screen=stats")) return
    event.preventDefault()
    actions.navigate("stats")
  })
  const root = h("section", { class: "home" }, h("h1", null, HOME.title),
    h("section", { class: "ui-card home-today" }, h("h2", null, HOME.today), today),
    pulse,
    h("div", { class: "home-columns" },
      h("div", { class: "home-main" },
        h("section", { class: "ui-card home-work" }, h("h2", null, HOME.working), working),
        h("section", { class: "ui-card home-chat" },
          h("header", null, h("div", { class: "home-primary" }, h("h2", null, HOME.primary), h("code", null, HOME.model)),
            h("p", { class: "quiet" }, HOME.promise)), stream, form)),
      h("div", { class: "home-side" },
        h("section", { class: "ui-card home-needs" }, h("header", { class: "section-head" }, h("h2", null, HOME.needs), openAll), needs))))

  let writable = false
  let sending = false
  const confirming = new Set<string>()
  const confirmed = new Set<string>()

  function syncForm() {
    composer.disabled = !writable
    readonly.hidden = writable
    send.disabled = !writable || sending || !composer.value.trim()
    send.textContent = sending ? HOME.sending : HOME.send
  }
  function fill(text: string) {
    composer.value = text
    syncForm()
    composer.focus()
  }
  composer.addEventListener("input", syncForm)
  composer.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      event.stopPropagation()
      form.requestSubmit()
    }
  })
  form.addEventListener("submit", async (event) => {
    event.preventDefault()
    const text = composer.value
    if (!text.trim() || !writable || sending) return
    sending = true
    composer.focus()
    syncForm()
    try {
      if (await actions.send(text) && composer.value === text) composer.value = ""
    } finally {
      sending = false
      syncForm()
    }
  })

  function proposalCard(proposal: ListedProposal) {
    const canConfirm = () => writable && proposal.state === "Pending" && !confirming.has(proposal.id) && !confirmed.has(proposal.id)
    const confirm = button(HOME.confirm, { class: "primary", "data-confirm": true, disabled: !canConfirm() }, async () => {
      if (!canConfirm()) return
      confirming.add(proposal.id)
      confirm.disabled = true
      try {
        if (await actions.confirm(proposal)) confirmed.add(proposal.id)
      } finally {
        confirming.delete(proposal.id)
        confirm.disabled = !canConfirm()
        for (const other of stream.querySelectorAll<HTMLButtonElement>("[data-confirm]")) {
          if (other.dataset.confirm === proposal.id) other.disabled = !canConfirm()
        }
      }
    })
    confirm.dataset.confirm = proposal.id
    const target = [proposal.domain ? domainLabel(proposal.domain) : "", proposal.kind ? kindLabel(proposal.kind) : ""].filter(Boolean).join(" / ")
    const reason = proposal.state === "Stale" ? HOME.stale : proposal.reason
    const card = h("article", { class: "proposal" },
      h("div", { class: "meta" }, h("span", { class: "ui-pill" }, HOME.proposal),
        target ? h("span", { class: "ui-pill" }, target) : null,
        proposal.state !== "Pending" ? h("span", null, proposal.state) : null),
      h("h3", null, proposal.title), h("h4", null, HOME.steps),
      h("ul", null, ...proposal.steps.map((step) => h("li", null, step))),
      reason ? h("p", { class: "quiet" }, reason) : null,
      h("div", { class: "proposal-actions" }, confirm,
        button(HOME.edit, { disabled: !writable }, () => {
          if (proposal.action === "file") actions.edit(proposal)
          else fill(proposal.title)
        }),
        button(HOME.dismiss, { "data-dismiss": true }, () => {
          sessionStorage.setItem(dismissKey(proposal.id), "1")
          card.remove()
          actions.toast(HOME.dismissed)
        })))
    return card
  }

  let chatKey = ""
  let pulseData: Pulse | undefined
  function tickWork() {
    for (const node of working.querySelectorAll<HTMLElement>("[data-start]")) {
      const seconds = Math.max(0, Math.floor((Date.now() - Number(node.dataset.start)) / 1000))
      const minutes = Math.floor(seconds / 60)
      const hours = Math.floor(minutes / 60)
      node.textContent = hours ? `${hours}h${minutes % 60 ? `${minutes % 60}m` : ""}` : minutes ? `${minutes}m` : `${seconds}s`
    }
  }
  function update(data: { pulse?: Pulse; chat?: Chat; write: boolean; needs: Row[]; usageWarnings?: string[]; work?: string; today?: string }) {
    writable = Boolean(data.write && data.chat?.write)
    syncForm()
    if (data.pulse !== pulseData) {
      pulseData = data.pulse
      pulse.replaceChildren(...(data.pulse?.domains ?? []).map((tile) => {
        const hash = new URLSearchParams({ domain: tile.name, dscreen: tile.screen })
        const link = h("a", { class: "ui-card pulse-tile", href: `#${hash}` }, h("h2", null, tile.title),
          h("p", { class: "pulse-count" }, h("strong", { class: "num" }, tile.metric.value), " ", tile.metric.label),
          h("p", { class: "pulse-context quiet", title: tile.context }, tile.context),
          h("span", { class: `ui-pill state-${stateClass[tile.state]}` }, tile.state))
        link.addEventListener("click", (event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
          event.preventDefault()
          actions.navigate(tile.screen, tile.name)
        })
        return link
      }))
    }
    const key = JSON.stringify([data.chat, writable])
    if (key !== chatKey) {
      chatKey = key
      const messages = data.chat?.messages ?? []
      const proposals = (data.chat?.proposals ?? []).filter((p) => !sessionStorage.getItem(dismissKey(p.id)))
      const entries = [
        ...messages.map((message) => ({ at: message.at, node: h("p", { class: `message message-${message.role}` },
          message.text, message.pending ? h("span", { class: "quiet" }, HOME.sending) : null) })),
        ...proposals.map((proposal) => ({ at: proposal.createdAt, node: proposalCard(proposal) })),
      ].sort((a, b) => a.at.localeCompare(b.at))
      const follow = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 16
      stream.replaceChildren(...(entries.length ? entries.map(({ node }) => node) : HOME.starters.map((text) =>
        button(text, { class: "starter", disabled: !writable }, () => fill(text)))))
      if (follow) stream.scrollTop = stream.scrollHeight
    }
    const items: HTMLElement[] = data.needs.slice(0, 3).map((item) => {
      const row = h("a", { class: "home-need", href: `#${String(item.id)}` },
        h("span", { class: "home-need-line" },
          h("code", { class: "chip" }, String(item.id)),
          h("span", { class: "home-need-title" }, String(item.title)),
          h("time", null, ago(Number(item.ageSeconds ?? 0)))),
        item.summary ? h("p", { class: "home-need-summary" }, String(item.summary)) : null)
      row.addEventListener("click", (event) => {
        event.preventDefault()
        actions.record(String(item.id))
      })
      return row
    })
    items.push(...(data.usageWarnings ?? []).map((text) => h("p", { class: "home-line" }, text)))
    needs.replaceChildren(...(items.length ? items : [h("p", { class: "quiet" }, HOME.noneWaiting)]))
    if (data.work !== undefined) working.innerHTML = data.work
    if (data.today !== undefined) today.innerHTML = data.today
    tickWork()
  }
  const tick = setInterval(tickWork, 1000)
  tick.unref?.()
  return { root, update, stop() { clearInterval(tick) } }
}
