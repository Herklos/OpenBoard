import { useEffect, useRef, useState } from "preact/hooks"
import { Check, ChevronDown, ChevronRight, Clock, X } from "lucide-preact"
import { agents, getJson, openId, panel, postAction, revision, writeMode } from "./data.ts"
import { Drawer } from "./ui/drawer.tsx"
import { Button } from "./ui/button.tsx"
import {
  LIMIT_TEXT, OFFLINE_TEXT, READ_ONLY_REASON, chatTurnState, composerState, confirmBody, elapsed, expiresLabel, limitNotice, proposalCopy, replying, showSuggestions, targetLine, tickTurn, turnPending,
  type ChatCard, type ChatTurnMessage, type TurnPhase,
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
  const [sending, setSending] = useState(false)
  const [waitSince, setWaitSince] = useState<number | null>(null)
  const [cancelledAfter, setCancelledAfter] = useState<number | null>(null)
  const [openExtra, setOpenExtra] = useState(0)
  const [now, setNow] = useState(Date.now())
  const logRef = useRef<HTMLDivElement>(null)
  const load = () => {
    getJson("/api/chat").then((body) => {
      setChat(body as ChatPayload)
      setOffline(false)
      if (!replying((body as ChatPayload).messages ?? [])) setSending(false)
    }).catch(() => setOffline(true))
  }
  useEffect(() => { load() }, [revision.value])
  const messages = chat.messages ?? []
  const proposals = chat.proposals ?? []
  const canWrite = chat.write !== false && writeMode.value
  const isReplying = replying(messages)
  const serverTurn = chatTurnState(messages)
  let turn: TurnPhase = { is: "idle" }
  if (sending) turn = { is: "sending" }
  else if (cancelledAfter !== null && isReplying) turn = { is: "cancelled", after: cancelledAfter }
  else if (isReplying) turn = tickTurn({ is: "waiting", since: waitSince ?? now }, now)
  else if (serverTurn.status === "failed") turn = { is: "failed", reason: serverTurn.error ?? "The primary turn failed.", details: "" }
  useEffect(() => {
    if (isReplying) setWaitSince((prev) => prev ?? Date.now())
    else { setWaitSince(null); setSending(false); setCancelledAfter(null) }
  }, [isReplying])
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), turn.is === "waiting" || turn.is === "slow" ? 1000 : 60_000)
    return () => clearInterval(id)
  }, [turn.is])
  useEffect(() => {
    const node = logRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [messages.length, proposals.length, turn.is])
  const pending = turnPending(messages, proposals)
  const limited = limitNotice(pending.length)
  const model = primaryModel()
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)
  const composer = composerState({ draft, turn, health: offline ? "offline" : "ready", canWrite, mac, showKeys: true })
  const healthState = offline ? "offline" : turn.is === "sending" || turn.is === "waiting" ? "busy" : turn.is === "slow" ? "slow" : turn.is === "failed" ? "failed" : "ready"
  const lastUserText = serverTurn.lastUserText ?? ""
  const sendText = (raw: string, clearDraft: boolean) => {
    const text = raw.trim()
    if (!text || !canWrite || composer.locked) return
    setSending(true); setCancelledAfter(null)
    void getJson("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) }).then(() => {
      setOffline(false)
      if (clearDraft) setDraft("")
      setSent("Sent")
      load()
    }).catch(() => { setOffline(true); setSent(""); setSending(false) })
  }
  const send = () => sendText(draft, true)
  const retry = () => { if (lastUserText) sendText(lastUserText, false) }
  const cancelWait = () => {
    const since = turn.is === "waiting" || turn.is === "slow" ? turn.since : now
    setCancelledAfter(Math.max(0, now - since))
    setSending(false)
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
      <div class="orch">
        <div class="drawer-head orch-head" data-orchestrator>
          <div class="drawer-idrow">
            <div class="orch-title-row">
              <span class="orch-health-dot" data-state={healthState} aria-hidden="true" />
              <h2 class="drawer-title">Orchestrator</h2>
            </div>
            {model ? <span class="pill pill-neutral">{model}</span> : null}
            <Button label="Close (Esc)" icon={X} iconOnly onClick={onClose} />
          </div>
          <p class="meta">Proposes changes. Nothing changes until you confirm.</p>
        </div>
        <div ref={logRef} class="drawer-body orch-log" role="log" aria-live="polite" tabIndex={0} aria-label="Conversation">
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
          {messages.map((message, idx) => {
            if (message.role === "system") {
              const isLast = idx === messages.length - 1
              return (
                <div key={`${message.at}${idx}`} class="orch-failed" role="alert">
                  <p>{message.text}</p>
                  {isLast && canWrite && lastUserText ? (
                    <div class="orch-card-actions">
                      <Button label="Retry" onClick={retry} />
                    </div>
                  ) : null}
                </div>
              )
            }
            return <p key={`${message.at}${idx}`} class={message.role === "user" ? "bubble bubble-user" : "bubble bubble-assistant"}>{message.text}</p>
          })}
          {turn.is === "waiting" ? (
            <div class="orch-waiting">
              <span class="typing-dots" aria-hidden="true"><i /><i /><i /></span>
              <span>Writing a reply…</span>
              <span class="orch-elapsed">{elapsed(now - turn.since)}</span>
              <Button label="Cancel" onClick={cancelWait} />
            </div>
          ) : null}
          {turn.is === "slow" ? (
            <div class="orch-slow" role="status">
              <p>Still waiting for a reply ({elapsed(now - turn.since)}). You can cancel and try again.</p>
              <div class="orch-card-actions">
                <Button label="Cancel" onClick={cancelWait} />
              </div>
            </div>
          ) : null}
          {turn.is === "failed" && messages.at(-1)?.role !== "system" ? (
            <div class="orch-failed" role="alert">
              <p>{turn.reason}</p>
              {canWrite && lastUserText ? <div class="orch-card-actions"><Button label="Retry" onClick={retry} /></div> : null}
            </div>
          ) : null}
          {turn.is === "cancelled" ? (
            <div class="orch-cancelled">
              <span>Cancelled after {elapsed(turn.after)}.</span>
              {canWrite && lastUserText ? <Button label="Retry" onClick={retry} /> : null}
            </div>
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
        <div class="drawer-foot orch-foot">
          {offline ? <div class="callout callout-danger" role="alert"><span>{OFFLINE_TEXT}</span> <Button label="Retry" onClick={() => { setOffline(false); if (draft.trim()) send(); else load() }} /></div> : null}
          <span class="vh" role="status" aria-live="polite">{sent}</span>
          {!canWrite ? <p class="meta">{READ_ONLY_REASON}</p> : null}
          <div class="orch-field" data-locked={composer.locked ? "true" : undefined}>
            <textarea rows={1} aria-label="Message" placeholder="Ask about the board or request a change…" maxLength={2000} disabled={composer.locked} title={!canWrite ? READ_ONLY_REASON : undefined} value={draft} onInput={(event) => { setDraft(event.currentTarget.value); setSent("") }} onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); send() } }} />
            <button type="button" class="orch-send" disabled={!composer.canSend} onClick={send}>Send</button>
          </div>
          <div class="orch-meta-row">
            <p class="meta orch-hint">{composer.hint}</p>
            {composer.counter ? <span class="orch-counter">{composer.counter}</span> : null}
          </div>
        </div>
      </div>
    </Drawer>
  )
}
