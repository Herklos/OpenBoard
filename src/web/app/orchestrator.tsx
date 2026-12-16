import { useEffect, useState } from "preact/hooks"
import { Check, ChevronDown, ChevronRight, Clock, X } from "lucide-preact"
import { agents, getJson, openId, panel, postAction, revision, writeMode } from "./data.ts"
import { Drawer, noteDrawerOpener } from "./ui/drawer.tsx"
import { Button } from "./ui/button.tsx"
import {
  LIMIT_TEXT, OFFLINE_TEXT, READ_ONLY_REASON, confirmBody, expiresLabel, limitNotice, proposalCopy, replying, showSuggestions, targetLine, turnPending,
  type ChatCard, type ChatTurnMessage,
} from "./orchestrator-model.ts"

type ChatPayload = {
  messages?: ChatTurnMessage[]
  suggestions?: { title: string; action: string; fields?: Record<string, unknown> }[]
  proposals?: ChatCard[]
  write?: boolean
}

function primaryModel(): string {
  const model = agents.value.roles?.find((role) => role.role === "primary")?.model
  if (!model || !model.includes("/")) return ""
  const slash = model.lastIndexOf("/")
  return model.slice(slash + 1)
}

export function AskBar() {
  return (
    <button type="button" class="ask-bar" onClick={(event) => { noteDrawerOpener(event.currentTarget); panel.value = "orchestrator" }}>
      <span>Ask the orchestrator…</span>
      <kbd>⌘J</kbd>
    </button>
  )
}

export function Orchestrator({ onClose }: { onClose: () => void }) {
  const [chat, setChat] = useState<ChatPayload>({})
  const [draft, setDraft] = useState("")
  const [offline, setOffline] = useState(false)
  const [sent, setSent] = useState("")
  const [openExtra, setOpenExtra] = useState(0)
  const [now, setNow] = useState(Date.now())
  const load = () => {
    getJson("/api/chat").then((body) => {
      setChat(body as ChatPayload)
      setOffline(false)
    }).catch(() => setOffline(true))
  }
  useEffect(() => { load() }, [revision.value])
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(id)
  }, [])
  const messages = chat.messages ?? []
  const proposals = chat.proposals ?? []
  const canWrite = chat.write !== false && writeMode.value
  const waiting = replying(messages)
  const pending = turnPending(messages, proposals)
  const limited = limitNotice(pending.length)
  const model = primaryModel()
  const send = () => {
    const text = draft.trim()
    if (!text || !canWrite || waiting) return
    void getJson("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) }).then(() => {
      setOffline(false)
      setDraft("")
      setSent("Sent")
      load()
    }).catch(() => { setOffline(true); setSent("") })
  }
  const act = (proposal: ChatCard, reject: boolean) => {
    const body = reject ? { action: "proposal_reject", proposalId: proposal.id, via: "web" } : confirmBody(proposal)
    void postAction(body).then((res) => {
      if (res.status >= 400) { setSent(""); return }
      setSent(reject ? "Rejected" : "Sent")
      load()
    })
  }
  return (
    <Drawer title="Orchestrator" focusSelector="textarea" onClose={onClose}>
      <header class="drawer-head" data-orchestrator>
        <div class="drawer-idrow">
          <h2 class="drawer-title">Orchestrator</h2>
          {model ? <span class="pill pill-neutral">{model}</span> : null}
          <Button label="Close (Esc)" icon={X} iconOnly onClick={onClose} />
        </div>
        <p class="meta">Proposes changes. Nothing changes until you confirm.</p>
      </header>
      <div class="drawer-body" role="log" aria-live="polite" tabIndex={0} aria-label="Conversation">
        {showSuggestions(messages) ? (
          <div class="orch-empty">
            <h3>Ask about the board or ask for a change</h3>
            <p>It reads every domain and proposes changes. Nothing is written until you confirm a card. At most 6 proposals per message, and each one expires after 24 hours.</p>
            {(chat.suggestions ?? []).length ? <p class="meta">Suggested</p> : <p>No suggestions right now. Type a question below.</p>}
            {(chat.suggestions ?? []).map((item) => (
              <button type="button" class="suggest" key={item.title} onClick={() => { setDraft(item.title); setSent("") }}>
                <b>{item.title}</b>
                <span>{item.action}</span>
              </button>
            ))}
          </div>
        ) : null}
        {messages.map((message) => (
          <p key={`${message.at}${message.text}`} class={message.role === "user" ? "bubble bubble-user" : "bubble bubble-assistant"}>{message.text}</p>
        ))}
        {waiting ? (
          <p class="bubble bubble-assistant typing">
            <span class="typing-dots" aria-hidden="true"><i /><i /><i /></span>
            Writing a reply…
          </p>
        ) : null}
        {limited ? <div class="callout callout-warn" role="status">{LIMIT_TEXT}</div> : null}
        {proposals.map((proposal, index) => {
          const face = proposalCopy(proposal, now)
          const collapsed = limited && pending.some((item) => item.id === proposal.id) && pending.findIndex((item) => item.id === proposal.id) > 0 && openExtra !== index
          if (collapsed) {
            return (
              <button type="button" class="proposal-row" key={proposal.id} aria-expanded="false" onClick={() => setOpenExtra(index)}>
                <span>{index + 1}</span>
                <b>{proposal.title}</b>
                <span class="pill pill-warn">Pending</span>
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            )
          }
          return (
            <article class="proposal" key={proposal.id}>
              <header>
                <span>Proposal {index + 1}</span>
                <span class={`pill ${face.pill === "Confirmed" ? "pill-ok" : face.pill === "Refused" ? "pill-danger" : face.pill === "Queued" ? "pill-info" : face.pill === "Pending" || face.pill === "Expired" ? "pill-warn" : "pill-neutral"}`}>
                  {face.pill === "Pending" || face.pill === "Expired" ? <Clock size={12} aria-hidden="true" /> : face.pill === "Confirmed" ? <Check size={12} aria-hidden="true" /> : face.pill === "Rejected" ? <X size={12} aria-hidden="true" /> : null}
                  {face.pill}
                </span>
                <span class="meta proposal-target">{targetLine(proposal)}</span>
                {limited && pending.findIndex((item) => item.id === proposal.id) > 0 ? <button type="button" aria-label="Collapse" onClick={() => setOpenExtra(0)}><ChevronDown size={16} aria-hidden="true" /></button> : null}
              </header>
              <h3>{proposal.title}</h3>
              <p class="changes">Exactly what changes</p>
              <ul>{proposal.steps.map((step) => <li key={step}>{step}</li>)}</ul>
              {face.detail ? <p>{face.detail.replace(/ Open .+$/, "").replace(" Ask again", "")}</p> : null}
              {proposal.appliedId && face.pill === "Confirmed" ? <button type="button" onClick={() => { openId.value = proposal.appliedId!; panel.value = "" }}>Open {proposal.appliedId}</button> : null}
              {face.askAgain ? <button type="button" onClick={() => { setDraft(proposal.title); setSent("") }}>Ask again</button> : null}
              {proposal.state === "Pending" || proposal.state === "expired" || (canWrite && (face.confirm || face.reject)) ? (
                <div class="proposal-foot">
                  {proposal.state === "Pending" || proposal.state === "expired" ? <p class="expiry"><Clock size={14} aria-hidden="true" /> {proposal.state === "expired" ? "Expired" : expiresLabel(proposal.expiresAt, now)}</p> : null}
                  {canWrite && (face.confirm || face.reject) ? (
                    <div class="actions">
                      {face.reject ? <Button label="Reject" onClick={() => act(proposal, true)} /> : null}
                      {face.confirm ? <Button label="Confirm" icon={Check} variant="accent" onClick={() => act(proposal, false)} /> : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </article>
          )
        })}
      </div>
      <footer class="drawer-foot orch-foot">
        {offline ? <div class="callout callout-danger" role="alert"><span>{OFFLINE_TEXT}</span> <Button label="Retry" onClick={() => { setOffline(false); if (draft.trim()) send(); else load() }} /></div> : null}
        <p role="status">{sent}</p>
        {!canWrite ? <p class="meta">{READ_ONLY_REASON}</p> : null}
        <div class="orch-compose">
          <textarea rows={2} aria-label="Message" maxLength={2000} disabled={!canWrite || waiting} title={!canWrite ? READ_ONLY_REASON : undefined} value={draft} onInput={(event) => { setDraft(event.currentTarget.value); setSent("") }} onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); send() } }} />
          <Button label="Send" variant={offline ? undefined : "accent"} disabled={!canWrite || waiting || !draft.trim()} onClick={send} />
        </div>
        <p class="meta orch-hint">⌘Enter to send · ⌘J opens this panel anywhere</p>
      </footer>
    </Drawer>
  )
}
