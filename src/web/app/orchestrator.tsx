import { useEffect, useState } from "preact/hooks"
import { Check, ChevronDown, ChevronRight, Clock, X } from "lucide-preact"
import { agents, getJson, openId, panel, postAction, revision, writeMode } from "./data.ts"
import { Drawer } from "./ui/drawer.tsx"
import { Button } from "./ui/button.tsx"
import { AH, BT, Btn, Div, Spn } from "./log/dom.tsx"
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
      <Div class="drawer-head" data-orchestrator>
        <Div class="drawer-idrow">
          <h2 class="drawer-title">Orchestrator</h2>
          {model ? <Spn class="pill pill-neutral">{model}</Spn> : null}
          <Button label="Close (Esc)" icon={X} iconOnly onClick={onClose} />
        </Div>
        <p class="meta">Proposes changes. Nothing changes until you confirm.</p>
      </Div>
      <Div class="drawer-body" role="log" aria-live="polite" tabIndex={0} aria-label="Conversation">
        {showSuggestions(messages) ? (
          <Div class="orch-empty">
            <h3>Ask about the board or ask for a change</h3>
            <p>It reads every domain and proposes changes. Nothing is written until you confirm a card. At most 6 proposals per message, and each one expires after 24 hours.</p>
            {(chat.suggestions ?? []).length ? <p class="meta">Suggested</p> : <p>No suggestions right now. Type a question below.</p>}
            {(chat.suggestions ?? []).map((item) => (
              <Btn {...BT} class="suggest" key={item.title} onClick={() => { setDraft(item.title); setSent("") }}>
                <b>{item.title}</b>
                <Spn>{item.action}</Spn>
              </Btn>
            ))}
          </Div>
        ) : null}
        {messages.map((message) => (
          <p key={`${message.at}${message.text}`} class={message.role === "user" ? "bubble bubble-user" : "bubble bubble-assistant"}>{message.text}</p>
        ))}
        {waiting ? (
          <p class="bubble bubble-assistant typing">
            <Spn class="typing-dots" {...AH}><i /><i /><i /></Spn>
            Writing a reply…
          </p>
        ) : null}
        {limited ? <Div class="callout callout-warn" role="status">{LIMIT_TEXT}</Div> : null}
        {proposals.map((proposal, index) => {
          const face = proposalCopy(proposal, now)
          const collapsed = limited && pending.some((item) => item.id === proposal.id) && pending.findIndex((item) => item.id === proposal.id) > 0 && openExtra !== index
          if (collapsed) {
            return (
              <Btn {...BT} class="proposal-row" key={proposal.id} aria-expanded="false" onClick={() => setOpenExtra(index)}>
                <Spn>{index + 1}</Spn>
                <b>{proposal.title}</b>
                <Spn class="pill pill-warn">Pending</Spn>
                <ChevronRight size={16} {...AH} />
              </Btn>
            )
          }
          return (
            <article class="proposal" key={proposal.id}>
              <header>
                <Spn>Proposal {index + 1}</Spn>
                <Spn class={`pill ${face.pill === "Confirmed" ? "pill-ok" : face.pill === "Refused" ? "pill-danger" : face.pill === "Queued" ? "pill-info" : face.pill === "Pending" || face.pill === "Expired" ? "pill-warn" : "pill-neutral"}`}>
                  {face.pill === "Pending" || face.pill === "Expired" ? <Clock size={12} {...AH} /> : face.pill === "Confirmed" ? <Check size={12} {...AH} /> : face.pill === "Rejected" ? <X size={12} {...AH} /> : null}
                  {face.pill}
                </Spn>
                <Spn class="meta proposal-target">{targetLine(proposal)}</Spn>
                {limited && pending.findIndex((item) => item.id === proposal.id) > 0 ? <Btn {...BT} aria-label="Collapse" onClick={() => setOpenExtra(0)}><ChevronDown size={16} {...AH} /></Btn> : null}
              </header>
              <h3>{proposal.title}</h3>
              <p class="changes">Exactly what changes</p>
              <ul>{proposal.steps.map((step) => <li key={step}>{step}</li>)}</ul>
              {face.detail ? <p>{face.detail.replace(/ Open .+$/, "").replace(" Ask again", "")}</p> : null}
              {proposal.appliedId && face.pill === "Confirmed" ? <Btn {...BT} onClick={() => { openId.value = proposal.appliedId!; panel.value = "" }}>Open {proposal.appliedId}</Btn> : null}
              {face.askAgain ? <Btn {...BT} onClick={() => { setDraft(proposal.title); setSent("") }}>Ask again</Btn> : null}
              {proposal.state === "Pending" || proposal.state === "expired" || (canWrite && (face.confirm || face.reject)) ? (
                <Div class="proposal-foot">
                  {proposal.state === "Pending" || proposal.state === "expired" ? <p class="expiry"><Clock size={14} {...AH} /> {proposal.state === "expired" ? "Expired" : expiresLabel(proposal.expiresAt, now)}</p> : null}
                  {canWrite && (face.confirm || face.reject) ? (
                    <Div class="actions">
                      {face.reject ? <Button label="Reject" onClick={() => act(proposal, true)} /> : null}
                      {face.confirm ? <Button label="Confirm" icon={Check} variant="accent" onClick={() => act(proposal, false)} /> : null}
                    </Div>
                  ) : null}
                </Div>
              ) : null}
            </article>
          )
        })}
      </Div>
      <Div class="drawer-foot orch-foot">
        {offline ? <Div class="callout callout-danger" role="alert"><Spn>{OFFLINE_TEXT}</Spn> <Button label="Retry" onClick={() => { setOffline(false); if (draft.trim()) send(); else load() }} /></Div> : null}
        <p role="status">{sent}</p>
        {!canWrite ? <p class="meta">{READ_ONLY_REASON}</p> : null}
        <Div class="orch-compose">
          <textarea rows={2} aria-label="Message" maxLength={2000} disabled={!canWrite || waiting} title={!canWrite ? READ_ONLY_REASON : undefined} value={draft} onInput={(event) => { setDraft(event.currentTarget.value); setSent("") }} onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); send() } }} />
          <Button label="Send" variant={offline ? undefined : "accent"} disabled={!canWrite || waiting || !draft.trim()} onClick={send} />
        </Div>
        <p class="meta orch-hint">⌘Enter to send · ⌘J opens this panel anywhere</p>
      </Div>
    </Drawer>
  )
}
