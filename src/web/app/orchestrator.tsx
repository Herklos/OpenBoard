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
  const [hold, setHold] = useState<"send" | "cancel" | "">("")
  const [openExtra, setOpenExtra] = useState(0)
  const [now, setNow] = useState(Date.now())
  const load = () => getJson("/api/chat").then((body) => {
    const next = body as ChatPayload
    setChat(next); setOffline(false); return next
  }, () => (setOffline(true), null))
  const cancel = async (id: string) => {
    setHold("cancel")
    try { await cancelQueued(id); await load(); setHold(""); return true }
    catch { setSent("Failed"); const next = await load(); setHold(""); return !!next && !replying(next.messages ?? []) }
  }
  useEffect(() => { void load() }, [revision.value])
  const raw = chat.messages ?? [], proposals = chat.proposals ?? []
  const canWrite = chat.write !== false && writeMode.value
  const user = raw.findLast((m) => m.role === "user")
  const timedOut = !!user && replying(raw) && now - Date.parse(user.at) >= 600_000
  const waiting = !!hold || replying(raw), pending = turnPending(raw, proposals), limited = limitNotice(pending.length)
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), waiting ? 1000 : 60_000); return () => clearInterval(id) }, [waiting])
  useEffect(() => { if (timedOut && user?.id && hold !== "cancel") void cancel(user.id) }, [timedOut, user?.id])
  const messages = timedOut && hold !== "cancel" ? [...raw, { role: "system" as const, text: "No reply after 10 minutes", at: user!.at }] : raw
  const model = agents.value.roles?.find((r) => r.role === "primary")?.model
  const modelName = model?.includes("/") ? model.slice(model.lastIndexOf("/") + 1) : ""
  const locked = !canWrite || waiting || offline
  const hint = !canWrite ? "" : offline ? "Offline" : waiting ? "Wait…" : "⌘Enter to send · ⌘J to close"
  const post = (text: string, clear: boolean, force = false) => {
    if (!text || !canWrite || !force && waiting) return
    setHold("send"); setOffline(false)
    void getJson("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) }).then(() => {
      setOffline(false); setHold(""); if (clear) setDraft(""); setSent("Sent"); void load()
    }).catch(() => { setOffline(true); setSent(""); setHold("") })
  }
  const send = () => post(draft.trim(), true)
  const retry = () => {
    const text = user?.text?.trim() ?? ""
    if (!text || !canWrite) return
    void (async () => { if (user?.id && replying(raw) && !await cancel(user.id)) return; post(text, false, true) })()
  }
  const cancelWait = () => { if (user?.id && hold !== "cancel") void cancel(user.id) }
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
          <p key={`${message.at}${idx}`} class={`bubble bubble-${message.role}`}>{message.text}</p>
        ))}
        {waiting && (!timedOut || hold === "cancel") ? (
          <p class="bubble bubble-assistant typing">
            <span class="typing-dots" aria-hidden><i /><i /><i /></span>{hold === "cancel" ? "Cancelling…" : "Writing…"}
            {hold === "cancel" ? null : <Button label="Cancel" onClick={cancelWait} />}
          </p>
        ) : null}
        {limited ? <div class="callout callout-warn" role="status">{LIMIT_TEXT}</div> : null}
        {proposals.map((proposal, index) => {
          const face = proposalCopy(proposal, now)
          const rank = pending.findIndex((item) => item.id === proposal.id)
          if (limited && rank > 0 && openExtra !== index) {
            return (
              <button type="button" class="proposal-row" key={proposal.id} aria-expanded="false" onClick={() => setOpenExtra(index)}>
                <span>{index + 1}</span><b>{proposal.title}</b><span class="pill pill-warn">Pending</span>
                <ChevronRight size={16} aria-hidden />
              </button>
            )
          }
          const live = proposal.state === "Pending" || proposal.state === "expired"
          return (
            <article class="proposal" key={proposal.id}>
              <header>
                <span>Proposal {index + 1}</span>
                <span class={`pill pill-${face.pill === "Confirmed" ? "ok" : face.pill === "Refused" ? "danger" : face.pill === "Queued" ? "info" : face.pill === "Pending" || face.pill === "Expired" ? "warn" : "neutral"}`}>{face.pill}</span>
                <span class="meta proposal-target">{targetLine(proposal)}</span>
                {limited && rank > 0 ? <button type="button" aria-label="Collapse" onClick={() => setOpenExtra(0)}><ChevronDown size={16} aria-hidden /></button> : null}
              </header>
              <h3>{proposal.title}</h3>
              <p class="changes">Exactly what changes</p>
              <ul>{proposal.steps.map((step) => <li key={step}>{step}</li>)}</ul>
              {face.detail ? <p>{face.detail.replace(/ Open .+$/, "").replace(" Ask again", "")}</p> : null}
              {proposal.appliedId && face.pill === "Confirmed" ? <button type="button" onClick={() => { openId.value = proposal.appliedId!; panel.value = "" }}>Open {proposal.appliedId}</button> : null}
              {face.askAgain ? <button type="button" onClick={() => { setDraft(proposal.title); setSent("") }}>Ask again</button> : null}
              {live || canWrite && (face.confirm || face.reject) ? (
                <div class="proposal-foot">
                  {live ? <p class="expiry"><Clock size={14} aria-hidden /> {proposal.state === "expired" ? "Expired" : expiresLabel(proposal.expiresAt, now)}</p> : null}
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
