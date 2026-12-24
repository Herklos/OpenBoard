import { useEffect, useRef, useState } from "react"
import { Platform } from "react-native"
import { useInstances } from "../../instances/context"
import { subscribeBoardLive } from "../../instances/recovery"
import { actionErrorMessage } from "../../board/card-model"
import { useShellMeta } from "./shell-meta"
import { Dialog } from "../ui"
import {
  LIMIT_TEXT, chatTurnState, composerState, confirmBody, elapsed, limitNotice, proposalCopy, replying, showSuggestions, targetLine, tickTurn, turnPending,
  type ChatCard, type ChatTurnMessage, type TurnPhase,
} from "./orchestrator-model"

type ChatPayload = {
  messages?: ChatTurnMessage[]
  suggestions?: { title: string; action: string; fields?: Record<string, unknown> }[]
  proposals?: ChatCard[]
  write?: boolean
}

export function Orchestrator({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { client, token, active } = useInstances()
  const { write } = useShellMeta()
  const [chat, setChat] = useState<ChatPayload>({})
  const [draft, setDraft] = useState("")
  const [sent, setSent] = useState("")
  const [error, setError] = useState("")
  const [sending, setSending] = useState(false)
  const [acting, setActing] = useState(false)
  const [now, setNow] = useState(Date.now)
  const [cancelledAfter, setCancelledAfter] = useState<number | null>(null)
  const [waitSince, setWaitSince] = useState<number | null>(null)
  const [notSentText, setNotSentText] = useState("")
  const [cancelKind, setCancelKind] = useState<"manual" | "timeout" | null>(null)
  const cancelPending = cancelKind !== null
  const [cancelFailed, setCancelFailed] = useState(false)
  const loadRef = useRef<() => Promise<ChatPayload | null>>(() => Promise.resolve(null))
  const logRef = useRef<HTMLDivElement>(null)
  const reqSeq = useRef(0)
  const postInFlight = useRef(false)
  const sendGen = useRef(0)
  const timedOutCancel = useRef(false)

  useEffect(() => {
    if (!open || !token) return
    let stop = false
    const load = (): Promise<ChatPayload | null> => {
      const seq = ++reqSeq.current
      return fetch(`${active.baseUrl}/api/chat`, { headers: { Authorization: `Bearer ${token}` } })
        .then((res) => res.ok ? res.json() : null)
        .then((body) => {
          if (stop || !body || seq !== reqSeq.current) return null
          if (postInFlight.current && seq < sendGen.current) return null
          const next = body as ChatPayload
          setChat(next)
          if (!postInFlight.current) setSending(false)
          return next
        })
        .catch(() => null)
    }
    loadRef.current = load
    void load()
    const off = subscribeBoardLive(() => { if (!stop) void load() })
    return () => { stop = true; off(); loadRef.current = () => Promise.resolve(null) }
  }, [open, token, active.baseUrl])

  const messages = chat.messages ?? []
  const serverTurn = chatTurnState(messages)
  const isReplying = replying(messages)

  const since = waitSince ?? serverTurn.since ?? now
  let turn: TurnPhase = { is: "idle" }
  const ticked = isReplying ? tickTurn({ is: "waiting", since: Number.isFinite(since) ? since : now }, now) : null
  const overdue = !!ticked && ticked.is === "failed" && /10 minutes/.test(ticked.reason)
  if (sending) turn = { is: "sending" }
  else if (notSentText) turn = { is: "not_sent" }
  else if (cancelledAfter !== null && isReplying) turn = { is: "cancelled", after: cancelledAfter }
  else if (cancelKind && isReplying) turn = { is: "cancelling", since: Number.isFinite(since) ? since : now, reason: cancelKind === "timeout" ? "No reply after 10 minutes" : "Cancelling…" }
  else if (ticked) {
    turn = overdue && !cancelFailed
      ? { is: "cancelling", since: Number.isFinite(since) ? since : now, reason: ticked.reason }
      : ticked
  }
  else if (serverTurn.status === "failed") turn = { is: "failed", reason: serverTurn.error ?? "The primary turn failed.", details: "" }

  useEffect(() => {
    if (isReplying) setWaitSince((prev) => prev ?? serverTurn.since ?? Date.now())
    else {
      setWaitSince(null)
      setCancelFailed(false)
      if (!postInFlight.current) { setSending(false); setCancelledAfter(null) }
    }
  }, [isReplying, serverTurn.since])

  useEffect(() => {
    if (!open) return
    const ms = turn.is === "waiting" || turn.is === "slow" || turn.is === "cancelling" ? 1000 : 60_000
    const id = window.setInterval(() => setNow(Date.now()), ms)
    return () => window.clearInterval(id)
  }, [open, turn.is])

  useEffect(() => {
    const node = logRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [open, messages.length, chat.proposals?.length, turn.is, error])

  const pendingId = [...messages].reverse().find((m) => m.role === "user")?.id
  const originBase = active.baseUrl
  const originToken = token
  const cancelInbox = (id: string, base = originBase, tok = originToken) => fetch(`${base}/api/inbox/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${tok}` },
  })
  useEffect(() => {
    if (!isReplying) { timedOutCancel.current = false; setCancelKind(null) }
    if (!open || !token || !pendingId || !isReplying || !overdue || timedOutCancel.current || cancelPending || cancelFailed) return
    if (turn.is !== "cancelling") return
    timedOutCancel.current = true
    setCancelKind("timeout")
    void cancelInbox(pendingId).then((res) => {
      if (!res.ok) {
        setError(`Could not cancel (${res.status})`)
        setCancelKind(null)
        setCancelFailed(true)
        loadRef.current()
        return
      }
      setCancelKind(null)
      loadRef.current()
    }).catch(() => {
      setError("Could not cancel")
      setCancelKind(null)
      setCancelFailed(true)
      loadRef.current()
    })
  }, [open, token, originBase, pendingId, turn.is, isReplying, overdue, cancelPending, cancelFailed])

  if (!open || Platform.OS !== "web") return null
  const proposals = chat.proposals ?? []
  const suggestions = chat.suggestions ?? []
  const canWrite = chat.write !== false && write
  const limited = limitNotice(turnPending(messages, proposals).length)
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)
  const composer = composerState({ draft, turn, health: "ready", canWrite, mac, showKeys: true })
  const healthState = turn.is === "sending" || turn.is === "waiting" || turn.is === "cancelling" ? "busy" : turn.is === "slow" ? "slow" : turn.is === "failed" || turn.is === "not_sent" ? "failed" : "ready"
  const lastUserText = notSentText || serverTurn.lastUserText || ""

  const ask = (text: string) => { setDraft(text); setSent(""); setError("") }

  const sendText = (raw: string, clearDraft: boolean, force = false) => {
    const text = raw.trim()
    if (!text || !canWrite || !force && composer.locked) return
    setSending(true); setError(""); setSent(""); setNotSentText(""); setCancelledAfter(null); setCancelKind(null); setCancelFailed(false)
    postInFlight.current = true
    sendGen.current = reqSeq.current + 1
    void fetch(`${active.baseUrl}/api/chat`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    }).then((res) => {
      postInFlight.current = false
      setSending(false)
      if (!res.ok) { setError(`Could not send (${res.status})`); setNotSentText(text); return }
      if (clearDraft) setDraft("")
      setSent("Sent")
      void client.getSnapshot().catch(() => {})
      loadRef.current()
    }).catch(() => { postInFlight.current = false; setError("Could not send"); setNotSentText(text); setSending(false) })
  }

  const send = () => sendText(draft, true)
  const retry = () => {
    if (!lastUserText) return
    void (async () => {
      if (pendingId && token && (isReplying || cancelPending)) {
        setCancelKind("manual")
        try {
          const res = await cancelInbox(pendingId)
          if (!res.ok) {
            setError(`Could not cancel (${res.status})`)
            setCancelKind(null)
            setCancelFailed(true)
            const fresh = await loadRef.current()
            if (!fresh || replying(fresh.messages ?? [])) return
          } else {
            setCancelKind(null)
            void loadRef.current()
          }
        } catch {
          setError("Could not cancel")
          setCancelKind(null)
          setCancelFailed(true)
          const fresh = await loadRef.current()
          if (!fresh || replying(fresh.messages ?? [])) return
        }
      }
      sendText(lastUserText, false, true)
    })()
  }
  const cancelWait = () => {
    const elapsedMs = turn.is === "waiting" || turn.is === "slow" || turn.is === "cancelling" ? now - turn.since : 0
    if (!pendingId || !token || cancelPending) return
    setCancelKind("manual")
    void cancelInbox(pendingId).then((res) => {
      if (!res.ok) { setError(`Could not cancel (${res.status})`); setCancelKind(null); setCancelFailed(true); loadRef.current(); return }
      setCancelledAfter(Math.max(0, elapsedMs))
      setSending(false)
      setCancelKind(null)
      setError("")
      loadRef.current()
    }).catch(() => { setError("Could not cancel"); setCancelKind(null); setCancelFailed(true); loadRef.current() })
  }

  const act = (proposal: ChatCard, reject: boolean) => {
    if (acting) return
    setActing(true); setError(""); setSent("")
    const body = reject ? { action: "proposal_reject", proposalId: proposal.id, via: "web" } : confirmBody(proposal)
    void client.postAction(body).then((result) => {
      const failed = actionErrorMessage(result)
      if (failed) { setError(failed); return }
      setSent(reject ? "Rejected" : "Sent")
      loadRef.current()
    }).catch((reason) => setError(reason instanceof Error ? reason.message : "Action failed"))
      .finally(() => setActing(false))
  }

  const healthColor = healthState === "busy" ? "var(--accent)" : healthState === "slow" ? "var(--warn)" : healthState === "failed" ? "var(--danger)" : "var(--ok)"
  return (
    <Dialog open={open} onClose={onClose} title="Orchestrator" className="drawer" testID="orchestrator" focusSelector="textarea">
      <div data-orchestrator className="orch" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, height: "100%" }}>
        <div className="drawer-head" data-orchestrator>
          <div className="drawer-idrow">
            <div className="drawer-idrow orch-title-row">
              <span className="orch-health-dot" data-state={healthState} aria-hidden="true" style={{ background: healthColor }} />
              <h2 className="drawer-title">Orchestrator</h2>
            </div>
            <button type="button" className="btn btn-ghost btn-icon" aria-label="Close" onClick={onClose}>Close</button>
          </div>
          <p className="meta">Proposes changes. Nothing changes until you confirm.</p>
        </div>
        <div ref={logRef} className="drawer-body" role="log" aria-live="polite" tabIndex={0} aria-label="Conversation">
          {showSuggestions(messages) ? (
            <div className="orch-empty">
              <h3>Ask about the board or ask for a change</h3>
              <p>It reads every domain and proposes changes. Nothing is written until you confirm a card. At most 6 proposals per message, and each one expires after 24 hours.</p>
              {suggestions.length ? <p className="meta">Suggested</p> : <p>No suggestions right now. Type a question below.</p>}
              {suggestions.map((item) => (
                <button type="button" className="suggest" key={item.title} onClick={() => ask(item.title)}>
                  <b>{item.title}</b><span>{item.action}</span>
                </button>
              ))}
            </div>
          ) : null}
          {messages.map((m, idx) => {
            if (m.role === "system") {
              const isLast = idx === messages.length - 1
              return (
                <div key={`${m.at}${idx}`} className="callout callout-danger orch-failed" role="alert">
                  <p>{m.text}</p>
                  {isLast && canWrite && lastUserText ? (
                    <div className="actions orch-card-actions">
                      <button type="button" className="btn btn-secondary btn-sm" onClick={retry}>Retry</button>
                    </div>
                  ) : null}
                </div>
              )
            }
            return <p key={`${m.at}${idx}`} className={m.role === "user" ? "bubble bubble-user" : "bubble bubble-assistant"}>{m.text}</p>
          })}
          {turn.is === "waiting" ? (
            <div className="pending orch-waiting">
              <span className="typing-dots" aria-hidden="true"><i /><i /><i /></span>
              <span>Writing a reply…</span>
              <span className="meta orch-elapsed">{elapsed(now - turn.since)}</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={cancelWait}>Cancel</button>
            </div>
          ) : null}
          {turn.is === "slow" ? (
            <div className="callout callout-warn orch-slow" role="status">
              <p>Still waiting for a reply ({elapsed(now - turn.since)}). You can cancel and try again.</p>
              <div className="actions orch-card-actions">
                <button type="button" className="btn btn-secondary btn-sm" onClick={cancelWait}>Cancel</button>
              </div>
            </div>
          ) : null}
          {(turn.is === "cancelling" || turn.is === "failed" && messages.at(-1)?.role !== "system") ? (
            <div className="callout callout-danger orch-failed" role="alert">
              <p>{turn.reason}</p>
              {canWrite && lastUserText && turn.is === "failed" ? (
                <div className="actions orch-card-actions">
                  <button type="button" className="btn btn-secondary btn-sm" onClick={retry}>Retry</button>
                </div>
              ) : null}
            </div>
          ) : null}
          {turn.is === "not_sent" ? (
            <div className="callout callout-danger orch-failed" role="alert">
              <p>{error || "Could not send your message."}</p>
              {canWrite && lastUserText ? (
                <div className="actions orch-card-actions">
                  <button type="button" className="btn btn-secondary btn-sm" onClick={retry}>Retry</button>
                </div>
              ) : null}
            </div>
          ) : null}
          {turn.is === "cancelled" ? (
            <div className="meta orch-cancelled">
              <span>Cancelled after {elapsed(turn.after)}.</span>
              {canWrite && lastUserText ? <button type="button" className="btn btn-ghost btn-sm" onClick={retry}>Retry</button> : null}
            </div>
          ) : null}
          {limited ? <div className="callout callout-warn orch-limit" role="status">{LIMIT_TEXT}</div> : null}
          {proposals.map((proposal, index) => {
            const face = proposalCopy(proposal, now)
            return (
              <article className="proposal" key={proposal.id}>
                <header>
                  <span>Proposal {index + 1}</span>
                  <span className="pill">{face.pill}</span>
                  <span className="meta proposal-target">{targetLine(proposal)}</span>
                </header>
                <h3>{proposal.title}</h3>
                <ul>{proposal.steps.map((step) => <li key={step}>{step}</li>)}</ul>
                {face.detail ? <p>{face.detail.replace(/ Ask again$/, "")}</p> : null}
                {face.askAgain ? <button type="button" onClick={() => ask(proposal.title)}>Ask again</button> : null}
                {canWrite && (face.confirm || face.reject) ? (
                  <div className="actions">
                    {face.reject ? <button type="button" disabled={acting} onClick={() => act(proposal, true)}>Reject</button> : null}
                    {face.confirm ? <button type="button" disabled={acting} onClick={() => act(proposal, false)}>Confirm</button> : null}
                  </div>
                ) : null}
              </article>
            )
          })}
        </div>
        <div className="drawer-foot orch-foot">
          <span className="vh" role="status" aria-live="polite">{sent}</span>
          {error && turn.is !== "not_sent" ? <p role="alert" className="hot">{error}</p> : null}
          <div className="orch-field" data-locked={composer.locked ? "true" : undefined}>
            <textarea
              rows={1}
              aria-label="Message"
              placeholder="Ask about the board or request a change…"
              maxLength={2000}
              disabled={composer.locked}
              value={draft}
              onChange={(e) => { setDraft(e.target.value); setSent(""); setError("") }}
              onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); send() } }}
            />
            <button type="button" className="btn btn-accent btn-sm orch-send" disabled={!composer.canSend} onClick={send}>Send</button>
          </div>
          <div className="meta orch-meta-row" style={{ width: "100%" }}>
            <p className="orch-hint">{composer.hint}</p>
            {composer.counter ? <span className="orch-counter" style={{ marginLeft: "auto" }}>{composer.counter}</span> : null}
          </div>
        </div>
      </div>
    </Dialog>
  )
}

