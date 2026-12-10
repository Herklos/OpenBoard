/// <reference types="node" />
// Read-only OB13 views in the opencode TUI. Data comes from BoardRpc view/status only.
// t27 measured dialogs and a live home.footer.status slot, not a full-frame route. An open
// view refreshes from `changed` after 200 ms. A 2 s poll runs only while a view is open and
// the slot could not be claimed. Nothing polls in the background. No write RPC.
import { appendFileSync } from "node:fs"
import { env } from "node:process"
import { clearInterval, clearTimeout, setInterval, setTimeout } from "node:timers"
import type { Plugin } from "@opencode/plugin/tui"
import { BoardRpc } from "../../src/rpc.ts"
import { COLUMN_LABELS, renderViews } from "../shared/render.ts"

const VIEWS = [
  ["needs", "Needs me"],
  ["board", "Board"],
  ["agents", "Agents"],
  ["failures", "Failures"],
  ["roadmap", "Roadmap"],
  ["release", "Release"],
  ["activity", "Activity"],
] as const
const HINT = "r refresh · esc back"
const PAGE = 12
const COALESCE_MS = 200
const POLL_MS = 2000
const HOST_JSX = "opentui:runtime-module:" + encodeURIComponent("@opentui/solid/jsx-runtime")

type Loc = { location: { directory: string }; signal: undefined } | undefined
type Row = Record<string, unknown>
type Paint = (type: string, props: { children?: string }) => unknown
type Rpc = {
  view: (input: { view?: string; id?: string }, loc: Loc) => Promise<Row>
  status: (input: Record<string, never>, loc: Loc) => Promise<Row>
  events: { on: (type: "changed", handler: (event: { data?: { id?: string; phase?: string } }) => void) => () => void }
}

export function approveCommand(id: string): string {
  return `/approve ${id} or openboard approve ${id} / openboard reject ${id} --note "…"`
}

export function counterLine(needs: number, running: number, runnerOn: boolean): string {
  return `OpenBoard: ${needs} need you · ${running} running · runner ${runnerOn ? "on" : "off"}`
}

function plain(text: string): string {
  return text
    .replace(/\u001b(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, "\uFFFD")
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F\u0080-\u009F]/g, "\uFFFD")
}

function clip(text: string, width: number): string {
  const clean = plain(text).replace(/\n/g, "\uFFFD")
  const chars = [...clean]
  if (chars.length <= width) return clean
  if (width <= 1) return "…"
  return chars.slice(0, width - 1).join("") + "…"
}

function toastLine(text: string): string {
  const clean = plain(text).replace(/\n/g, "\uFFFD")
  const chars = [...clean]
  const max = 240
  if (chars.length <= max) return clean
  const marker = [..."Fix:"]
  let at = -1
  // The last "Fix:" is the real remedy: a cause is provider text and may contain its own "Fix:".
  for (let i = chars.length - marker.length; i >= 0; i--) {
    if (marker.every((ch, j) => chars[i + j] === ch)) { at = i; break }
  }
  if (at < 0) return chars.slice(0, max - 1).join("") + "…"
  const remedy = chars.slice(at)
  if (remedy.length >= max) return remedy.slice(0, max - 1).join("") + "…"
  const room = max - remedy.length
  if (room <= 1) return "…" + remedy.join("")
  return chars.slice(0, room - 1).join("") + "…" + remedy.join("")
}

function row(value: unknown): Row | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : undefined
}

function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.flatMap((item) => { const found = row(item); return found ? [found] : [] }) : []
}

function str(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value)
}

function idOf(value: Row): string {
  return plain(str(value.id))
}

export default {
  id: "openboard.view",
  async setup(context: Plugin.Context) {
    const out = env.BOARDVIEW_OUT
    const trace = (entry: object) => {
      if (out) try { appendFileSync(out, JSON.stringify({ t: Date.now(), ...entry }) + "\n") } catch { /* trace is optional */ }
    }
    const report = (error: unknown) => trace({
      error: String(error),
      stack: (error instanceof Error ? error.stack ?? "" : "").slice(0, 500),
    })

    let stop: (() => void) | undefined
    let unslot: (() => void) | undefined
    let poll: ReturnType<typeof setInterval> | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let paint: Paint | null = null
    let depth = 0
    let epoch = 0
    const marks: number[] = []
    let seeded = false
    const seenSuspended = new Map<string, string>()
    const location = env.BOARDVIEW_DIR ? { directory: env.BOARDVIEW_DIR } : context.location
    const loc: Loc = location ? { location, signal: undefined } : undefined
    const raw = context.client.rpc(BoardRpc) as unknown as Rpc
    const board: Rpc = {
      events: raw.events,
      status: (input, where) => raw.status(input, where),
      view: async (input, where) => {
        try {
          const data = await raw.view(input, where)
          const needs = rows(row(data.needs)?.items).map(idOf).slice(0, 20)
          trace({
            view: input?.view ?? "overview",
            ...(input?.id ? { id: input.id } : {}),
            ...(typeof data.error === "string" ? { error: data.error } : {}),
            ...(needs.length ? { needs } : {}),
          })
          return data
        } catch (error) {
          trace({ view: input?.view ?? "overview", ...(input?.id ? { id: input.id } : {}), error: String(error) })
          throw error
        }
      },
    }
    const { dialog, toast } = context.ui
    let counter = { text: "" }
    let setCounter: ((mutate: (draft: { text: string }) => void) => void) | undefined
    try {
      const [state, setState] = context.storage.memory("openboard.counter", { initial: { text: "" } })
      counter = state
      setCounter = setState
    } catch (error) { report(error) }

    const widthOf = () => {
      const width = context.renderer?.width
      return typeof width === "number" && width > 0 ? Math.floor(width) : 80
    }
    const fit = (text: string) => clip(text, widthOf())
    const showToast = (item: { message: string; variant?: "warning" }) => {
      toast.show({ ...item, message: toastLine(item.message) })
    }
    const alert = (spec: { title: string; message: string }) => dialog.alert({
      title: fit(spec.title),
      message: spec.message.split("\n").map((line) => fit(line)).join("\n"),
    })
    const select = (spec: {
      title: string
      placeholder?: string
      current?: string
      options: { title: string; value: string; description?: string }[]
      actions?: { bind: string; title: string; selection: "none"; onTrigger: () => void }[]
    }) => dialog.select({
      title: fit(spec.title),
      ...(spec.placeholder !== undefined ? { placeholder: fit(spec.placeholder) } : {}),
      ...(spec.current !== undefined ? { current: plain(spec.current) } : {}),
      options: spec.options.map((option) => ({
        title: fit(option.title),
        value: plain(option.value),
        ...(option.description !== undefined ? { description: fit(option.description) } : {}),
      })),
      ...(spec.actions ? { actions: spec.actions.map((action) => ({ ...action, title: fit(action.title) })) } : {}),
    })
    const publish = (text: string) => {
      counter.text = text
      try { setCounter?.((draft) => { draft.text = text }) } catch (error) { report(error) }
    }
    const refreshActions = () => [{
      bind: "r",
      title: "Refresh",
      selection: "none" as const,
      onTrigger: () => {
        epoch++
        try { dialog.clear() } catch (error) { report(error) }
      },
    }]

    const noteSuspensions = (status: Row) => {
      const current = new Map<string, string>()
      for (const role of rows(status.roles)) {
        const line = str(role.line)
        if (line.startsWith("suspended")) current.set(str(role.role), line)
      }
      if (!seeded) {
        seeded = true
        for (const [role, line] of current) seenSuspended.set(role, line)
        return
      }
      for (const [role, line] of current) {
        if (seenSuspended.get(role) === line) continue
        seenSuspended.set(role, line)
        showToast({ message: `OpenBoard: ${role} ${line}`, variant: "warning" })
      }
      for (const role of [...seenSuspended.keys()]) if (!current.has(role)) seenSuspended.delete(role)
    }

    const refreshCounter = async () => {
      try {
        await context.client.location.get(loc).catch(() => {})
        const [overview, status] = await Promise.all([board.view({}, loc), board.status({}, loc)])
        if (overview.error) return
        const needs = rows(row(overview.needs)?.items).length
        const running = rows(row(overview.agents)?.roles).filter((role) => str(row(role.state)?.kind) === "running").length
        const runnerOn = str(row(status.runner)?.state) === "on"
        publish(counterLine(needs, running, runnerOn))
        noteSuspensions(status)
      } catch (error) { report(error) }
    }

    const arm = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = undefined
        epoch++
        void refreshCounter()
        if (depth > 0) try { dialog.clear() } catch (error) { report(error) }
      }, COALESCE_MS)
    }

    const watchPoll = () => {
      if (unslot || depth === 0 || poll) return
      poll = setInterval(() => {
        epoch++
        try { dialog.clear() } catch (error) { report(error) }
        void refreshCounter()
      }, POLL_MS)
    }
    const stopPoll = () => {
      if (!poll) return
      clearInterval(poll)
      poll = undefined
    }

    try {
      trace({ loaded: true, version: context.app?.version })
      void loadPaint().then((fn) => {
        paint = fn
        if (fn && counter.text) publish(counter.text)
      }).catch((error) => report(error))
      try {
        unslot = context.ui.slot({
          append: "home.footer.status",
          render: () => {
            const label = counter.text
            if (!label || !paint) return null
            return paint("text", { children: label }) as never
          },
        })
      } catch (error) { report(error) }

      stop = board.events.on("changed", (event) => {
        try {
          trace({ event: "changed", data: event.data })
          const phase = event.data?.phase
          const id = event.data?.id
          if ((phase === "awaiting_approval" || phase === "held") && id) showToast({ message: `OpenBoard: ${plain(id)} needs you` })
          arm()
        } catch (error) { report(error) }
      })

      const showText = async (title: string, text: string) => {
        const width = widthOf()
        const lines = text.split("\n").map((row) => clip(row, width))
        const heading = clip(title, width)
        if (lines.length <= PAGE) {
          await alert({ title: heading, message: lines.join("\n") })
          return
        }
        let page = 0
        while (page >= 0 && page * PAGE < lines.length) {
          const slice = lines.slice(page * PAGE, page * PAGE + PAGE)
          const more = (page + 1) * PAGE < lines.length
          const choice = await select({
            title: heading,
            placeholder: HINT,
            options: [
              ...slice.map((line, index) => ({ title: line || " ", value: `line:${page}:${index}` })),
              ...(more ? [{ title: "More", value: "more" }] : []),
              ...(page > 0 ? [{ title: "Back", value: "back" }] : []),
            ],
            actions: refreshActions(),
          })
          if (epochChanged()) return
          if (choice === "more") page++
          else if (choice === "back") page--
          else return
        }
      }

      const epochChanged = () => epoch !== marks.at(-1)
      const screen = async (title: string, load: () => Promise<Row>, render: (data: Row) => Promise<string | undefined>) => {
        depth++
        marks.push(epoch)
        watchPoll()
        try {
          while (true) {
            marks[marks.length - 1] = epoch
            let data: Row
            try { data = await load() } catch (error) {
              report(error)
              await alert({ title, message: String(error) })
              return
            }
            if (epochChanged()) continue
            if (typeof data.error === "string") {
              await alert({ title, message: `${str(data.message) || data.error}\n${str(data.next)}`.trim() })
              return
            }
            const next = await render(data)
            if (epochChanged()) continue
            if (next === "refresh") continue
            return
          }
        } finally {
          marks.pop()
          depth--
          if (depth === 0) stopPoll()
        }
      }

      const formsFor = async (id: string) => {
        try {
          const result = await context.client.form.list(loc) as { data?: { title?: string; sessionID?: string; id?: string }[] } | { title?: string; sessionID?: string; id?: string }[]
          const list = Array.isArray(result) ? result : result?.data
          return list?.find((form) => form.title?.startsWith(`Approve ${id}:`))
        } catch (error) {
          report(error)
          return undefined
        }
      }

      const offerReply = async (id: string) => {
        const form = await formsFor(id)
        if (!form?.id || !form.sessionID) {
          await alert({ title: id, message: approveCommand(id) })
          return
        }
        const action = await select({
          title: id,
          placeholder: "esc back",
          options: [{ title: "Approve", value: "approve" }, { title: "Reject", value: "reject" }],
        })
        if (epochChanged() || (action !== "approve" && action !== "reject")) return
        try {
          await context.client.session.form.reply({ sessionID: form.sessionID, formID: form.id, answer: { approve: action === "approve" } }, loc)
        } catch (error) {
          report(error)
          await alert({ title: id, message: approveCommand(id) })
        }
      }

      const showRecord = async (id: string) => {
        await screen(id, () => board.view({ view: "record", id }, loc), async (data) => {
          const record = row(data.record)
          if (!record) {
            await alert({ title: id, message: "not found" })
            return
          }
          await showText(id, renderViews({ record }, widthOf()))
          if (epochChanged()) return "refresh"
          if (str(record.phase) === "awaiting_approval") await offerReply(id)
          return
        })
      }

      const pick = async (title: string, options: { title: string; value: string; description?: string }[], current?: string) => {
        if (!options.length) {
          await alert({ title, message: "(none)" })
          return
        }
        const choice = await select({ title, placeholder: HINT, options, current, actions: refreshActions() })
        if (epochChanged()) return "refresh"
        return choice
      }

      const showNeeds = () => screen("Needs me", () => board.view({ view: "needs" }, loc), async (data) => {
        const items = rows(row(data.needs)?.items)
        const choice = await pick("Needs me", items.map((item) => ({
          title: clip(`${idOf(item)}  ${str(item.kind)}  ${str(item.ageSeconds)}s  ${str(item.title)}`, widthOf()),
          value: idOf(item),
          description: clip(`${str(item.decision)}  ${str(item.summary)}`, widthOf()),
        })), items[0] ? idOf(items[0]) : undefined)
        if (choice === "refresh" || choice === undefined) return choice
        const item = items.find((entry) => idOf(entry) === choice)
        if (!item) return "refresh"
        const detail = [
          `id: ${idOf(item)}`,
          `title: ${str(item.title)}`,
          `kind: ${str(item.kind)}`,
          `sinceUtc: ${str(item.sinceUtc)}`,
          `ageSeconds: ${str(item.ageSeconds)}`,
          `decision: ${str(item.decision)}`,
          `summary: ${str(item.summary)}`,
          `evidence: ${JSON.stringify(item.evidence ?? null)}`,
          `submitter: ${str(row(item.submitter)?.role)} ${str(row(item.submitter)?.family)}`.trim(),
          `reply: ${str(item.reply)}`,
          approveCommand(idOf(item)),
        ].join("\n")
        await showText("Needs me", detail)
        if (epochChanged()) return "refresh"
        const record = await board.view({ view: "record", id: idOf(item) }, loc)
        if (epochChanged()) return "refresh"
        if (str(row(record.record)?.phase) === "awaiting_approval") await offerReply(idOf(item))
        return "refresh"
      })

      const showBoard = () => screen("Board", () => board.view({ view: "board" }, loc), async (data) => {
        const boardView = row(data.board)
        const columns = rows(boardView?.columns)
        const choice = await pick("Board", columns.map((column) => ({
          title: clip(`${COLUMN_LABELS[str(column.id)] ?? str(column.id)}  ${str(column.id)}`, widthOf()),
          value: str(column.id),
          description: `${rows(column.cards).length}`,
        })))
        if (!choice || choice === "refresh") return choice
        const column = columns.find((entry) => str(entry.id) === choice)
        const cards = rows(column?.cards)
        const card = await pick(COLUMN_LABELS[choice] ?? choice, cards.map((entry) => ({
          title: clip(`${idOf(entry)}  ${str(entry.step)}  ${str(entry.role) || "-"}  ${str(entry.title)}`, widthOf()),
          value: idOf(entry),
          description: clip([entry.blocked ? `blocked: ${str(entry.blocked)}` : "", entry.openDependsOn ? `openDependsOn: ${JSON.stringify(entry.openDependsOn)}` : ""].filter(Boolean).join("  "), widthOf()),
        })))
        if (card === "refresh") return "refresh"
        if (card) await showRecord(card)
        return "refresh"
      })

      const showAgents = () => screen("Agents", () => board.view({ view: "agents" }, loc), async (data) => {
        const roles = rows(row(data.agents)?.roles)
        const choice = await pick("Agents", roles.map((role) => ({
          title: clip(`${str(role.role)}  ${str(row(role.state)?.kind)}  ${str(row(role.state)?.detail)}`, widthOf()),
          value: str(role.role),
          description: clip(`class: ${str(role.class)}  family: ${str(role.family)}  model: ${str(role.model)}  lastExit: ${str(row(role.lastExit)?.outcome) || "none"}`, widthOf()),
        })))
        if (!choice || choice === "refresh") return choice
        const role = roles.find((entry) => str(entry.role) === choice)
        if (role) await showText("Agents", renderViews({ agents: { roles: [role] } }, widthOf()))
        return "refresh"
      })

      const showFailures = () => screen("Failures", () => board.view({ view: "failures" }, loc), async (data) => {
        const failures = row(data.failures)
        const events = rows(failures?.events)
        const records = rows(failures?.records)
        const choice = await pick("Failures", [
          ...events.map((event, index) => ({
            title: clip(`${str(event.role)}  ${str(event.causeKind)}  ${str(event.message)}`, widthOf()),
            value: `event:${index}`,
            description: clip(`ts: ${str(event.ts)}  record: ${str(event.record) || "-"}`, widthOf()),
          })),
          ...records.map((record) => ({
            title: clip(`record ${idOf(record)}  ${str(record.reason)}`, widthOf()),
            value: idOf(record),
            description: clip("title: " + str(record.title), widthOf()),
          })),
        ])
        if (!choice || choice === "refresh") return choice
        if (choice.startsWith("event:")) {
          const event = events[Number(choice.slice(6))]
          if (event) await showText("Failures", `${str(event.ts)}  ${str(event.role)}  ${str(event.causeKind)}  ${str(event.record) || "-"}  ${str(event.message)}`)
          const recordId = event ? str(event.record) : ""
          if (recordId) await showRecord(recordId)
        } else await showRecord(choice)
        return "refresh"
      })

      const showRoadmap = () => screen("Roadmap", () => board.view({ view: "roadmap" }, loc), async (data) => {
        const roadmap = row(data.roadmap)
        const flat: Row[] = []
        const walk = (nodes: Row[]) => { for (const node of nodes) { flat.push(node); walk(rows(node.children)) } }
        walk(rows(roadmap?.nodes))
        const choice = await pick("Roadmap", [
          ...flat.map((node) => ({
            title: clip(`${idOf(node)}  ${str(node.percent)}%  ${str(node.title)}`, widthOf()),
            value: idOf(node),
            description: clip(`kind: ${str(node.kind)}  date: ${str(node.date)}`, widthOf()),
          })),
          ...rows(roadmap?.risks).map((risk) => ({ title: clip(`risk ${idOf(risk)}  ${str(risk.title)}`, widthOf()), value: idOf(risk) })),
          ...rows(roadmap?.ideas).map((idea) => ({ title: clip(`idea ${idOf(idea)}  ${str(idea.title)}`, widthOf()), value: idOf(idea) })),
        ])
        if (!choice || choice === "refresh") return choice
        await showRecord(choice)
        return "refresh"
      })

      const showRelease = () => screen("Release", () => board.view({ view: "release" }, loc), async (data) => {
        const releases = rows(row(data.release)?.releases)
        const choice = await pick("Release", releases.map((item) => ({
          title: clip(`${idOf(item)}  ${str(item.status)}  ${str(item.title)}`, widthOf()),
          value: idOf(item),
          description: clip(`phase: ${str(item.phase)}  blockers: ${rows(item.blockers).length}`, widthOf()),
        })))
        if (!choice || choice === "refresh") return choice
        const item = releases.find((entry) => idOf(entry) === choice)
        if (item) await showText("Release", renderViews({ release: { releases: [item] } }, widthOf()))
        if (choice) await showRecord(choice)
        return "refresh"
      })

      const showActivity = () => screen("Activity", () => board.view({ view: "activity" }, loc), async (data) => {
        const events = rows(row(data.activity)?.events)
        const choice = await pick("Activity", events.map((event, index) => ({
          title: clip(`${str(event.ts)}  ${str(event.actor)}  ${str(event.verb)}  ${str(event.record) || "-"}  ${str(event.detail)}`, widthOf()),
          value: String(index),
          description: str(event.record) ? clip(`record: ${str(event.record)}`, widthOf()) : undefined,
        })))
        if (choice === "refresh" || choice === undefined) return choice
        const event = events[Number(choice)]
        const recordId = event ? str(event.record) : ""
        if (recordId) await showRecord(recordId)
        return "refresh"
      })

      const openView = (name: string) => {
        if (name === "needs") return showNeeds()
        if (name === "board") return showBoard()
        if (name === "agents") return showAgents()
        if (name === "failures") return showFailures()
        if (name === "roadmap") return showRoadmap()
        if (name === "release") return showRelease()
        if (name === "activity") return showActivity()
        return showRecord(name)
      }

      const openMenu = async () => {
        depth++
        marks.push(epoch)
        watchPoll()
        try {
          while (true) {
            marks[marks.length - 1] = epoch
            const choice = await select({
              title: counter.text || "OpenBoard",
              placeholder: HINT,
              current: "needs",
              options: VIEWS.map(([value, title]) => ({ title, value })),
              actions: refreshActions(),
            })
            if (!choice) {
              if (epochChanged()) continue
              return
            }
            await openView(choice)
          }
        } catch (error) { report(error) }
        finally {
          marks.pop()
          depth--
          if (depth === 0) stopPoll()
        }
      }

      context.keymap.layer(() => ({
        commands: [
          { id: "openboard.board", title: "OpenBoard: Board", slash: { name: "board" }, palette: true, run: () => openMenu() },
          { id: "openboard.needs-you", title: "OpenBoard: Needs you", slash: { name: "needs-you" }, palette: true, run: () => showNeeds().catch((error) => report(error)) },
        ],
      }))
      void refreshCounter()
    } catch (error) { report(error) }
    return () => {
      try { stop?.() } catch (error) { report(error) }
      try { unslot?.() } catch (error) { report(error) }
      if (timer) clearTimeout(timer)
      stopPoll()
    }
  },
} satisfies Plugin.Definition

async function loadPaint(): Promise<Paint | null> {
  for (const spec of [HOST_JSX, "@opentui/solid/jsx-runtime"]) {
    try {
      const mod = await import(spec) as { jsx?: Paint }
      if (typeof mod.jsx === "function") return mod.jsx
    } catch { /* this host did not expose that runtime */ }
  }
  return null
}
