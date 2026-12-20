import { useEffect, useRef, useState } from "react"
import { Platform } from "react-native"
import { useInstances } from "../../instances/context"
import { subscribeBoardLive } from "../../instances/recovery"
import { actionErrorMessage } from "../../board/card-model"
import { useShellMeta } from "./shell-meta"
import { Dialog } from "../ui"
import {
  LIMIT_TEXT, confirmBody, limitNotice, proposalCopy, replying, showSuggestions, targetLine, turnPending,
  type ChatCard, type ChatTurnMessage,
} from "./orchestrator-model"

type ChatPayload = {
  messages?: ChatTurnMessage[]
  suggestions?: { title: string; action: string; fields?: Record<string, unknown> }[]
  proposals?: ChatCard[]
  write?: boolean
}

const wrap = { whiteSpace: "pre-wrap" as const }
const shell = { display: "flex" as const, flexDirection: "column" as const, flex: 1, minHeight: 0, overflow: "hidden" as const }
const body = { ...wrap, maxHeight: 360, overflow: "auto" as const }
const compose = { display: "flex" as const, alignItems: "flex-end" as const, gap: 8 }

export function Orchestrator({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { client, token } = useInstances()
  const { write } = useShellMeta()
  const [chat, setChat] = useState<ChatPayload>({})
  const [draft, setDraft] = useState("")
  const [sent, setSent] = useState("")
  const [error, setError] = useState("")
  const [sending, setSending] = useState(false)
  const [acting, setActing] = useState(false)
  const [now] = useState(Date.now)
  const loadRef = useRef<() => void>(() => {})
  const reqSeq = useRef(0)
  const postInFlight = useRef(false)
  const sendGen = useRef(0)
  useEffect(() => {
    if (!open || !token) return
    let stop = false
    const load = () => {
      const seq = ++reqSeq.current
      void fetch("/api/chat", { headers: { Authorization: `Bearer ${token}` } })
        .then((res) => res.ok ? res.json() : null)
        .then((body) => {
          if (stop || !body || seq !== reqSeq.current) return
          if (postInFlight.current && seq < sendGen.current) return
          setChat(body as ChatPayload)
          if (!postInFlight.current && !replying((body as ChatPayload).messages ?? [])) setSending(false)
        })
        .catch(() => {})
    }
    loadRef.current = load
    load()
    const off = subscribeBoardLive(() => { if (!stop) load() })
    return () => { stop = true; off(); loadRef.current = () => {} }
  }, [open, token])
  const messages = chat.messages ?? []
  const isReplying = replying(messages)
  useEffect(() => {
    if (postInFlight.current) return
    if (!replying(chat.messages ?? [])) setSending(false)
  }, [chat.messages])
  if (!open || Platform.OS !== "web") return null
  const proposals = chat.proposals ?? []
  const suggestions = chat.suggestions ?? []
  const canWrite = chat.write !== false && write
  const limited = limitNotice(turnPending(messages, proposals).length)
  const blocked = sending || isReplying
  const off = !canWrite || blocked
  const ask = (text: string) => { setDraft(text); setSent("") }
  const send = () => {
    const text = draft.trim()
    if (!text || !canWrite || blocked) return
    setSending(true); setError(""); setSent("")
    postInFlight.current = true
    sendGen.current = reqSeq.current + 1
    void fetch("/api/chat", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    }).then((res) => {
      postInFlight.current = false
      if (!res.ok) { setError(`Could not send (${res.status})`); setSending(false); return }
      setDraft(""); setSent("Sent")
      void client.getSnapshot().catch(() => {})
      loadRef.current()
    }).catch(() => { postInFlight.current = false; setError("Could not send"); setSending(false) })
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
  return (
    <Dialog open={open} onClose={onClose} title="Orchestrator" className="drawer" testID="orchestrator" focusSelector="textarea">
      <div data-orchestrator style={shell}>
        <div className="drawer-head" data-orchestrator>
          <div className="drawer-idrow">
            <h2 className="drawer-title">Orchestrator</h2>
            <button type="button" className="btn btn-ghost btn-icon" aria-label="Close" onClick={onClose}>Close</button>
          </div>
          <p className="meta">Proposes changes. Nothing changes until you confirm.</p>
        </div>
        <div className="drawer-body" role="log" aria-live="polite" tabIndex={0} aria-label="Conversation" style={body}>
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
          {messages.map((m) => (
            <p key={`${m.at}${m.text}`} className={m.role === "user" ? "bubble bubble-user" : "bubble bubble-assistant"} style={wrap}>{m.text}</p>
          ))}
          {isReplying ? <p className="bubble bubble-assistant typing">Writing a reply…</p> : null}
          {limited ? <div className="callout callout-warn" role="status">{LIMIT_TEXT}</div> : null}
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
          {error ? <p role="alert">{error}</p> : null}
          <p role="status">{sent}</p>
          <div className="orch-compose" style={compose}>
            <textarea rows={2} aria-label="Message" maxLength={2000} disabled={off} value={draft} onChange={(e) => { setDraft(e.target.value); setSent(""); setError("") }} onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); send() } }} style={{ flex: 1 }} />
            <button type="button" disabled={off || !draft.trim()} onClick={send}>Send</button>
          </div>
          <p className="meta orch-hint" style={{ textAlign: "left" }}>⌘Enter to send · ⌘J opens this panel anywhere</p>
        </div>
      </div>
    </Dialog>
  )
}
