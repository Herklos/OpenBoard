export const PRESS_MS = 150
export const SPIN_MIN_MS = 400
export const DONE_HOLD_MS = 700
export const EXIT_MS = 200
export const UNDO_MS = 6000

export const OPTIMISTIC = new Set(["dismiss", "snooze", "tag"])

export type Phase = "idle" | "pressed" | "pending" | "done" | "error" | "conflict" | "exit" | "left"

export type ActionResult = { status: number; outcome?: string; code?: string; sentence?: string }

export type ActionInput = {
  cardId: string
  action: string
  label: string
  baseVersion?: number
  left: number
  optimistic?: "dismiss" | "snooze" | "tag"
  payload?: Record<string, unknown>
  send?: Post
  onPhase?: (handle: ActionHandle) => void
}

export type ActionHandle = {
  phase: Phase
  label: string
  error: string
  live: string
  liveTone: "polite" | "assertive" | ""
  locked: boolean
  ignored: boolean
  clickId: string
  slot: string
  spinner: "spin" | "static"
  undo: () => boolean
  input: ActionInput
}

export function verbLabels(label: string): { idle: string; pending: string; done: string } {
  const known: Record<string, [string, string]> = {
    Approve: ["Approving...", "Approved"],
    "Send back": ["Sending back...", "Sent back"],
    Reject: ["Rejecting...", "Rejected"],
    Save: ["Saving...", "Saved"],
    Retry: ["Retrying…", "Retried"],
    "Retry approval": ["Approving…", "Approved"],
    "Retry rejection": ["Rejecting…", "Rejected"],
    Accept: ["Accepting...", "Accepted"],
    Dismiss: ["Dismissing...", "Dismissed"],
    Answer: ["Answering...", "Answered"],
    Requeue: ["Requeueing...", "Requeued"],
  }
  const pair = known[label] ?? [`${label}…`, label]
  return { idle: label, pending: pair[0], done: pair[1] }
}

export function slotWidth(labels: { idle: string; pending: string; done: string }): string {
  return `${Math.max(labels.idle.length, labels.pending.length, labels.done.length)}ch`
}

export function resultLine(verb: string, id: string, left: number): string {
  return `${verb} ${id}. ${left} left.`
}

export function nextFocusId(ids: string[], leaving: string, heading: string): string {
  const index = ids.indexOf(leaving)
  return ids[index + 1] ?? ids[index - 1] ?? heading
}

export function remainingAfter(index: number, total: number): number {
  if (index < 0) return Math.max(0, total - 1)
  return Math.max(0, total - index - 1)
}

export function approveBody(payload: Record<string, unknown>, baseVersion: number | undefined, clickId: string): Record<string, unknown> {
  return { ...payload, clickId, ...(baseVersion !== undefined ? { baseVersion } : {}) }
}

export function rowShortcut(actionId: string, choose: boolean, filled: boolean): "approve" | "reject" | "answer" | undefined {
  if (actionId === "approve") return "approve"
  if (actionId === "reject") return "reject"
  if (choose && filled) return "answer"
  return undefined
}

export function undoSurface(optimistic: boolean, offscreen: boolean, fromKey: boolean): "inline" | "toast" | "none" {
  if (optimistic) return offscreen ? "toast" : "inline"
  if (fromKey && offscreen) return "toast"
  return "none"
}

export function focusAfterLeave(card: HTMLElement): void {
  const rows = [...document.querySelectorAll<HTMLElement>("[data-row]")]
  const ids = rows.map((row) => row.dataset.id || row.id || "")
  const leaving = card.dataset.id || card.id || ""
  const heading = card.closest("[data-list]")?.querySelector("h2") ?? document.querySelector("[data-needs-title], h1")
  const target = nextFocusId(ids, leaving, "")
  const next = rows.find((row) => (row.dataset.id || row.id) === target && row !== card)
  if (next) { next.focus(); return }
  if (heading instanceof HTMLElement) {
    if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1
    heading.focus()
  }
}

type Post = (body: Record<string, unknown>) => Promise<ActionResult>

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

function reducedNow(flag: boolean | (() => boolean) | undefined): boolean {
  return typeof flag === "function" ? flag() : Boolean(flag)
}

export function createActionRunner(post: Post, opts?: { uuid?: () => string; reduced?: boolean | (() => boolean); onUpdate?: (handle: ActionHandle) => void; onRefresh?: () => void }) {
  const inflight = new Set<string>()
  const conflicted = new Set<string>()
  const latest = new Map<string, ActionHandle>()
  const uuid = () => opts?.uuid?.() ?? crypto.randomUUID()
  const touch = (handle: ActionHandle) => {
    handle.input.onPhase?.(handle)
    opts?.onUpdate?.(handle)
    if (handle.phase === "left") opts?.onRefresh?.()
  }

  const blank = (input: ActionInput, ignored: boolean): ActionHandle => ({
    phase: "idle",
    label: input.label,
    error: "",
    live: "",
    liveTone: "",
    locked: false,
    ignored,
    clickId: "",
    slot: slotWidth(verbLabels(input.label)),
    spinner: reducedNow(opts?.reduced) ? "static" : "spin",
    undo: () => false,
    input,
  })

  async function settle(handle: ActionHandle, input: ActionInput, labels: ReturnType<typeof verbLabels>) {
    handle.phase = "done"
    handle.label = labels.done
    handle.live = resultLine(labels.done, input.cardId, input.left)
    handle.liveTone = "polite"
    touch(handle)
    await sleep(DONE_HOLD_MS)
    if (reducedNow(opts?.reduced)) {
      handle.phase = "left"
      touch(handle)
      return
    }
    handle.phase = "exit"
    touch(handle)
    await sleep(EXIT_MS)
    handle.phase = "left"
    touch(handle)
  }

  function begin(input: ActionInput, reuse?: string): ActionHandle {
    const key = `${input.cardId}|${input.action}`
    if (conflicted.has(input.cardId) || inflight.has(key)) {
      const skipped = blank(input, true)
      skipped.phase = conflicted.has(input.cardId) ? "conflict" : "pressed"
      skipped.locked = conflicted.has(input.cardId)
      return skipped
    }
    const handle = blank(input, false)
    const given = typeof input.payload?.clickId === "string" ? input.payload.clickId : ""
    handle.clickId = reuse || given || uuid()
    handle.phase = "pressed"
    inflight.add(key)
    latest.set(key, handle)
    const labels = verbLabels(input.label)
    handle.slot = slotWidth(labels)
    const payload = input.payload ?? {}
    const action = typeof payload.action === "string" && payload.action ? payload.action : input.action
    const body: Record<string, unknown> = { ...payload, action, id: input.cardId, clickId: handle.clickId }
    if (input.baseVersion !== undefined) body.baseVersion = input.baseVersion
    const deliver = input.send ?? post
    if (input.optimistic && OPTIMISTIC.has(input.optimistic)) {
      handle.phase = "done"
      handle.label = labels.done
      handle.live = resultLine(labels.done, input.cardId, input.left)
      handle.liveTone = "polite"
      const until = Date.now() + UNDO_MS
      let used = false
      const timer = setTimeout(() => {
        void deliver(body).finally(() => {
          inflight.delete(key)
          opts?.onRefresh?.()
        })
      }, UNDO_MS)
      handle.undo = () => {
        if (used || Date.now() >= until) return false
        used = true
        clearTimeout(timer)
        inflight.delete(key)
        void post({ action: "undone", id: input.cardId, of: handle.clickId, clickId: uuid() })
        handle.phase = "idle"
        handle.label = labels.idle
        touch(handle)
        return true
      }
      touch(handle)
      return handle
    }
    touch(handle)
    void (async () => {
      let pendingAt = 0
      const timer = setTimeout(() => {
        if (handle.phase !== "pressed") return
        handle.phase = "pending"
        handle.label = labels.pending
        pendingAt = Date.now()
        touch(handle)
      }, PRESS_MS)
      let result: ActionResult
      try { result = await deliver(body) } catch { result = { status: 0, outcome: "OpenBoard isn't answering." } }
      clearTimeout(timer)
      inflight.delete(key)
      if (result.status === 409 || result.code === "card_changed") {
        handle.phase = "conflict"
        handle.locked = true
        handle.label = labels.idle
        handle.error = result.sentence || result.outcome || "This card changed."
        handle.live = handle.error
        handle.liveTone = "assertive"
        conflicted.add(input.cardId)
        touch(handle)
        return
      }
      if (result.status !== 202 && result.status !== 200) {
        handle.phase = "error"
        handle.label = labels.idle
        handle.error = `Couldn't ${input.label.toLowerCase()} ${input.cardId}: ${result.outcome ?? "Something went wrong."} Nothing changed.`
        handle.live = handle.error
        handle.liveTone = "assertive"
        touch(handle)
        return
      }
      if (handle.phase === "pending") {
        const left = SPIN_MIN_MS - (Date.now() - pendingAt)
        if (left > 0) await sleep(left)
      }
      await settle(handle, input, labels)
    })()
    return handle
  }

  return {
    start: begin,
    retry(handle: ActionHandle) {
      return begin(handle.input, handle.clickId)
    },
    release(cardId: string) { conflicted.delete(cardId) },
    locked(cardId: string) { return conflicted.has(cardId) },
    view(cardId: string, action: string) { return latest.get(`${cardId}|${action}`) },
    issues(cardId: string) { return [...latest.values()].filter((row) => row.input.cardId === cardId && row.error) },
  }
}

export type BulkRow = { id: string; baseVersion?: number }
export type BulkStep = { ok: boolean; sentence?: string }

export function whenDone(start: (input: ActionInput) => ActionHandle, input: ActionInput): Promise<{ ok: boolean; sentence?: string }> {
  return new Promise((resolve) => {
    let open = true
    const finish = (ok: boolean, sentence?: string) => { if (!open) return; open = false; resolve(sentence ? { ok, sentence } : { ok }) }
    const handle = start({ ...input, onPhase(next) {
      if (next.phase === "done" || next.phase === "exit" || next.phase === "left") finish(true)
      else if (next.phase === "error" || next.phase === "conflict") finish(false, next.error)
    } })
    if (handle.ignored || handle.phase === "error" || handle.phase === "conflict") finish(false, handle.error || `${input.cardId} changed and was not approved`)
  })
}

export async function bulkLine(
  rows: BulkRow[],
  step: (row: BulkRow) => Promise<BulkStep>,
  hooks: { onStep: (text: string) => void; stopAfter: () => boolean },
): Promise<{ bar: string; failed: string[]; toast: string; live: string }> {
  const failed: string[] = []
  const notes: string[] = []
  let approved = 0
  let bar = ""
  let marked = ""
  for (let index = 0; index < rows.length; index++) {
    if (hooks.stopAfter()) break
    const row = rows[index]!
    bar = `Approving ${index + 1} of ${rows.length}...`
    if (bar.startsWith("Approving 2")) marked = bar
    hooks.onStep(bar)
    const result = await step(row)
    if (result.ok) approved++
    else {
      failed.push(row.id)
      if (result.sentence) notes.push(result.sentence)
    }
  }
  const toast = notes.length ? `${approved} approved · ${notes.join(" · ")}` : `${approved} approved`
  const live = failed.length ? `${approved} approved. ${failed.length} not approved: ${failed[0]} changed.` : `${approved} approved.`
  return { bar: marked || bar, failed, toast, live }
}
