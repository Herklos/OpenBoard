import { useEffect, useState } from "preact/hooks"
import { Check, ChevronDown, ChevronRight, Clock, X } from "lucide-preact"
import { agents, cancelQueued, getJson, openId, panel, postAction, revision, writeMode } from "./data.ts"
import { Drawer } from "./ui/drawer.tsx"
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

export function Orchestrator({ onClose }: { onClose: () => void }) {
  const [chat, setChat] = useState<ChatPayload>({})
  const [draft, setDraft] = useState("")
  const [offline, setOffline] = useState(false)
  const [sent, setSent] = useState("")
  const [sending, setSending] = useState(false)
  const [openExtra, setOpenExtra] = useState(0)
  const [now, setNow] = useState(Date.now())
  const load = () => {
    getJson("/api/chat").then((body) => {
      setChat(body as ChatPayload); setOffline(false); setSending(false)
    }).catch(() => setOffline(true))
  }
  useEffect(() => { load() }, [revision.value])
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(id)
  }, [])
  const raw = chat.messages ?? []
  const proposals = chat.proposals ?? []
  const canWrite = chat.write !== false && writeMode.value
  const user = [...raw].reverse().find((m) => m.role === "user")
  const timedOut = !!user && replying(raw) && now - Date.parse(user.at) >= 600_000
  const messages = timedOut ? [...raw, { role: "system" as const, text: "No reply after 10 minutes", at: user.at }] : raw
  const waiting = sending || !timedOut && replying(raw)
  const pending = turnPending(raw, proposals)
  const limited = limitNotice(pending.length)
  const model = agents.value.roles?.find((r) => r.role === "primary")?.model
  const modelName = model?.includes("/") ? model.slice(model.lastIndexOf("/") + 1) : ""
  const locked = !canWrite || waiting || offline
  const hint = !canWrite ? "" : offline ? "Offline" : waiting ? "Wait…" : "⌘Enter to send · ⌘J to close"
  const post = (text: string, clear: boolean) => {
    if (!text || !canWrite || waiting) return
    setSending(true); setOffline(false)
    void getJson("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) }).then(() => {
      setOffline(false); setSending(false); if (clear) setDraft(""); setSent("Sent"); load()
    }).catch(() => { setOffline(true); setSent(""); setSending(false) })
  }
  const send = () => post(draft.trim(), true)
  const retry = () => { if (timedOut && user?.id) cancelQueued(user.id); post(user?.text?.trim() ?? "", false) }
  const cancelWait = () => { if (user?.id) cancelQueued(user.id) }
  const act = (proposal: ChatCard, reject: boolean) => {
    void postAction(reject ? { action: "proposal_reject", proposalId: proposal.id, via: "web" } : confirmBody(proposal)).then((res) => {
      if (res.status >= 400) { setSent(""); return }
      setSent(reject ? "Rejected" : "Sent"); load()
    })
  }
  return (
    <Drawer title="Orchestrator" focusSelector="textarea" onClose={onClose}>
      <div class="drawer-head" data-orchestrator>
        <div class="drawer-idrow">
          <h2 class="drawer-title">Orchestrator</h2>
          {modelName ? <span class="pill pill-neutral">{modelName}</span> : null}
          <Button label="Close (Esc)" icon={X} iconOnly onClick={onClose} />
        </div>
        <p class="meta">Proposes changes. Nothing changes until you confirm.</p>
      </div>
      <div class="drawer-body" role="log" aria-live="polite" tabIndex={0} aria-label="Conversation">
        {showSuggestions(messages) ? (
          <div class="orch-empty">
            <h3>Ask about the board or ask for a change</h3>
            <p>It reads every domain and proposes changes. Nothing is written until you confirm a card. At most 6 proposals per message, and each one expires after 24 hours.</p>
            {(chat.suggestions ?? []).length ? <p class="meta">Suggested</p> : <p>No suggestions right now. Type a question below.</p>}
            {(chat.suggestions ?? []).map((item) => (
              <button type="button" class="suggest" key={item.title} onClick={() => { setDraft(item.title); setSent("") }}>
                <b>{item.title}</b><span>{item.action}</span>
              </button>
            ))}
          </div>
        ) : null}
        {messages.map((message, idx) => message.role === "system" ? (
          <div key={`${message.at}${idx}`} class="callout callout-danger" role="alert">
            <p>{message.text}</p>
            {idx === messages.length - 1 && canWrite && user?.text ? <div class="actions"><Button label="Retry" onClick={retry} /></div> : null}
          </div>
        ) : (
          <p key={`${message.at}${idx}`} class={message.role === "user" ? "bubble bubble-user" : "bubble bubble-assistant"}>{message.text}</p>
        ))}
        {waiting ? (
          <p class="bubble bubble-assistant typing">
            <span class="typing-dots" aria-hidden><i /><i /><i /></span>Writing…
            <Button label="Cancel" onClick={cancelWait} />
          </p>
        ) : null}
        {limited ? <div class="callout callout-warn" role="status">{LIMIT_TEXT}</div> : null}
        {proposals.map((proposal, index) => {
          const face = proposalCopy(proposal, now)
          const collapsed = limited && pending.some((item) => item.id === proposal.id) && pending.findIndex((item) => item.id === proposal.id) > 0 && openExtra !== index
          if (collapsed) {
            return (
              <button type="button" class="proposal-row" key={proposal.id} aria-expanded="false" onClick={() => setOpenExtra(index)}>
                <span>{index + 1}</span><b>{proposal.title}</b><span class="pill pill-warn">Pending</span>
                <ChevronRight size={16} aria-hidden />
              </button>
            )
          }
          return (
            <article class="proposal" key={proposal.id}>
              <header>
                <span>Proposal {index + 1}</span>
                <span class={`pill ${face.pill === "Confirmed" ? "pill-ok" : face.pill === "Refused" ? "pill-danger" : face.pill === "Queued" ? "pill-info" : face.pill === "Pending" || face.pill === "Expired" ? "pill-warn" : "pill-neutral"}`}>
                  {face.pill === "Pending" || face.pill === "Expired" ? <Clock size={12} aria-hidden /> : face.pill === "Confirmed" ? <Check size={12} aria-hidden /> : face.pill === "Rejected" ? <X size={12} aria-hidden /> : null}
                  {face.pill}
                </span>
                <span class="meta proposal-target">{targetLine(proposal)}</span>
                {limited && pending.findIndex((item) => item.id === proposal.id) > 0 ? <button type="button" aria-label="Collapse" onClick={() => setOpenExtra(0)}><ChevronDown size={16} aria-hidden /></button> : null}
              </header>
              <h3>{proposal.title}</h3>
              <p class="changes">Exactly what changes</p>
              <ul>{proposal.steps.map((step) => <li key={step}>{step}</li>)}</ul>
              {face.detail ? <p>{face.detail.replace(/ Open .+$/, "").replace(" Ask again", "")}</p> : null}
              {proposal.appliedId && face.pill === "Confirmed" ? <button type="button" onClick={() => { openId.value = proposal.appliedId!; panel.value = "" }}>Open {proposal.appliedId}</button> : null}
              {face.askAgain ? <button type="button" onClick={() => { setDraft(proposal.title); setSent("") }}>Ask again</button> : null}
              {proposal.state === "Pending" || proposal.state === "expired" || (canWrite && (face.confirm || face.reject)) ? (
                <div class="proposal-foot">
                  {proposal.state === "Pending" || proposal.state === "expired" ? <p class="expiry"><Clock size={14} aria-hidden /> {proposal.state === "expired" ? "Expired" : expiresLabel(proposal.expiresAt, now)}</p> : null}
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
      <div class="drawer-foot orch-foot">
        {offline ? <div class="callout callout-danger" role="alert"><span>{OFFLINE_TEXT}</span> <Button label="Retry" onClick={() => { if (draft.trim()) post(draft.trim(), true); else { setOffline(false); load() } }} /></div> : null}
        <span class="vh" role="status" aria-live="polite">{sent}</span>
        {!canWrite ? <p class="meta">{READ_ONLY_REASON}</p> : null}
        <div class="orch-field">
          <textarea aria-label="Message" maxLength={2000} disabled={locked} value={draft} onInput={(event) => { setDraft(event.currentTarget.value); setSent("") }} onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); send() } }} />
          <Button label="Send" variant="accent" disabled={locked || !draft.trim()} onClick={send} />
        </div>
        <p class="meta orch-hint">{hint}</p>
      </div>
    </Drawer>
  )
}
