import type { Message, Proposal } from "../../chat.ts"
import type { ActivityLine } from "../../activity.ts"
import { domainLabel } from "../domains.ts"
import { renderToday, renderWorking, workingNow, type TodayNumbers, type WorkWaiting } from "../live.ts"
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
    const row = (event.target as Element | null)?.closest<HTMLElement>("[data-record]")
    const id = row?.dataset.record
    if (id) actions.record(id)
  })
  const openAll = h("a", { href: "#screen=needs" }, HOME.openAll)
  openAll.addEventListener("click", (event) => { event.preventDefault(); actions.navigate("needs") })
  const root = h("section", { class: "home" }, h("h1", null, HOME.title), pulse,
    h("div", { class: "home-columns" },
      h("div", { class: "home-main" },
        h("section", { class: "ui-card home-work" }, h("h2", null, HOME.working), working),
        h("section", { class: "ui-card home-chat" },
          h("header", null, h("div", { class: "home-primary" }, h("h2", null, HOME.primary), h("code", null, HOME.model)),
            h("p", { class: "quiet" }, HOME.promise)), stream, form)),
      h("div", { class: "home-side" },
        h("section", { class: "ui-card home-needs" }, h("header", { class: "section-head" }, h("h2", null, HOME.needs), openAll), needs),
        h("section", { class: "ui-card home-today" }, h("h2", null, HOME.today), today))))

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
  let live: { lines: ActivityLine[]; showText: boolean; titles: Record<string, string>; waiting: WorkWaiting[] } = { lines: [], showText: false, titles: {}, waiting: [] }
  let todayNumbers: TodayNumbers | undefined
  function paintWork() {
    working.innerHTML = renderWorking(workingNow(live.lines, { now: Date.now(), showText: live.showText, titles: live.titles, waiting: live.waiting }))
  }
  function update(data: { pulse?: Pulse; chat?: Chat; write: boolean; needs: Row[]; activity: Row[]; live?: typeof live; today?: TodayNumbers }) {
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
    needs.replaceChildren(...(data.needs.length ? data.needs.slice(0, 3).map((item) => h("div", { class: "home-line" },
      h("p", { class: "meta" }, h("code", null, String(item.id)),
        h("span", null, kindLabel(String(item.kind))),
        h("span", null, domainLabel(String(item.domain ?? ""))),
        h("time", null, ago(Number(item.ageSeconds ?? 0)))),
      button(String(item.title), { class: "home-link" }, () => actions.record(String(item.id)))))
      : [h("p", { class: "quiet" }, HOME.noneWaiting)]))
    if (data.live) live = data.live
    if (data.today) todayNumbers = data.today
    paintWork()
    const strip = renderToday(todayNumbers ?? { sessions: 0, limit: 0, done: 0, failures: 0, tokens: null, cost: null, cells: 0 })
    const recent = data.activity.length ? data.activity.map((event) => h("p", { class: "home-line" },
      h("time", { class: "quiet" }, ago((Date.now() - Date.parse(String(event.ts))) / 1000)), " ",
      String(event.sentence ?? ""))) : [h("p", { class: "quiet" }, HOME.noActivity)]
    today.replaceChildren(h("div", { class: "today-slot" }), ...recent)
    const slot = today.querySelector(".today-slot")
    if (slot) slot.innerHTML = strip
  }
  const tick = setInterval(paintWork, 1000)
  tick.unref?.()
  return { root, update, stop() { clearInterval(tick) } }
}
