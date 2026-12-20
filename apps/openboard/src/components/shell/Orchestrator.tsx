import { useEffect, useState } from "react"
import { Platform } from "react-native"
import { useInstances } from "../../instances/context"
import { useShellMeta } from "./shell-meta"
import { Dialog } from "../ui"
import { confirmBody, proposalCopy, targetLine, type ChatCard, type ChatTurnMessage } from "./orchestrator-model"

type ChatPayload = {
  messages?: ChatTurnMessage[]
  proposals?: ChatCard[]
  write?: boolean
}

export function Orchestrator({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { client, token } = useInstances()
  const { write } = useShellMeta()
  const [chat, setChat] = useState<ChatPayload>({})
  const [draft, setDraft] = useState("")
  const [sent, setSent] = useState("")
  const [now] = useState(Date.now())
  useEffect(() => {
    if (!open || !token) return
    let stop = false
    const load = () => {
      void fetch("/api/chat", { headers: { Authorization: `Bearer ${token}` } })
        .then((res) => res.ok ? res.json() : null)
        .then((body) => { if (!stop && body) setChat(body as ChatPayload) })
        .catch(() => {})
    }
    load()
    const timer = window.setInterval(load, 500)
    const stopTimer = window.setTimeout(() => window.clearInterval(timer), 4000)
    return () => { stop = true; window.clearInterval(timer); window.clearTimeout(stopTimer) }
  }, [open, token])
  if (!open || Platform.OS !== "web") return null
  const messages = chat.messages ?? []
  const proposals = chat.proposals ?? []
  const canWrite = chat.write !== false && write
  const send = () => {
    const text = draft.trim()
    if (!text || !canWrite) return
    void fetch("/api/chat", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    }).then(() => {
      setDraft("")
      setSent("Sent")
      void client.getSnapshot().catch(() => {})
      void fetch("/api/chat", { headers: { Authorization: `Bearer ${token}` } }).then((res) => res.json()).then((body) => setChat(body as ChatPayload))
    }).catch(() => {})
  }
  const act = (proposal: ChatCard, reject: boolean) => {
    const body = reject ? { action: "proposal_reject", proposalId: proposal.id, via: "web" } : confirmBody(proposal)
    void client.postAction(body).then(() => {
      setSent(reject ? "Rejected" : "Sent")
      void fetch("/api/chat", { headers: { Authorization: `Bearer ${token}` } }).then((res) => res.json()).then((body) => setChat(body as ChatPayload))
    })
  }
  return (
    <Dialog open={open} onClose={onClose} title="Orchestrator" className="drawer" testID="orchestrator" focusSelector="textarea">
      <div className="drawer" data-orchestrator>
        <div className="drawer-head" data-orchestrator>
          <div className="drawer-idrow">
            <h2 className="drawer-title">Orchestrator</h2>
          </div>
          <p className="meta">Proposes changes. Nothing changes until you confirm.</p>
        </div>
        <div className="drawer-body" role="log" aria-live="polite" tabIndex={0} aria-label="Conversation" style={{ whiteSpace: "pre-wrap", maxHeight: 360, overflow: "auto" }}>
          {messages.map((message) => (
            <p key={`${message.at}${message.text}`} className={message.role === "user" ? "bubble bubble-user" : "bubble bubble-assistant"} style={{ whiteSpace: "pre-wrap" }}>{message.text}</p>
          ))}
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
                {face.detail ? <p>{face.detail}</p> : null}
                {canWrite && (face.confirm || face.reject) ? (
                  <div className="actions">
                    {face.reject ? <button type="button" onClick={() => act(proposal, true)}>Reject</button> : null}
                    {face.confirm ? <button type="button" onClick={() => act(proposal, false)}>Confirm</button> : null}
                  </div>
                ) : null}
              </article>
            )
          })}
        </div>
        <div className="drawer-foot orch-foot">
          <p role="status">{sent}</p>
          <div className="orch-compose" style={{ display: "flex", alignItems: "flex-end", gap: 8 }}>
            <textarea rows={2} aria-label="Message" maxLength={2000} disabled={!canWrite} value={draft} onChange={(event) => { setDraft(event.target.value); setSent("") }} onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); send() } }} style={{ flex: 1 }} />
            <button type="button" disabled={!canWrite || !draft.trim()} onClick={send}>Send</button>
          </div>
          <p className="meta orch-hint" style={{ textAlign: "left" }}>⌘Enter to send · ⌘J opens this panel anywhere</p>
        </div>
      </div>
    </Dialog>
  )
}
