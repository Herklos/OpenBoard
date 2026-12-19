import { h, type ComponentType } from "preact"
import { useEffect, useState } from "preact/hooks"
import { panel, postAction, refresh, viewErrorPath, viewErrorStatus } from "./data.ts"
import { Button } from "./ui/button.tsx"
import { Card } from "./ui/card.tsx"
import { Pill } from "./ui/pill.tsx"
import { STATE_TEXT } from "../text.ts"
import { actionCopy, emptyState, expiredLink, offlineBanner, restartStrip, statusPill, usageBanner, viewError } from "./states.ts"
import { AH, Div, Spn } from "./log/dom.tsx"

export function loadScreen(
  loader: () => Promise<{ default: ComponentType<any> }>,
  mode: "page" | "quiet" = "page",
): ComponentType<any> {
  let cached: ComponentType<any> | undefined
  let inflight: Promise<void> | undefined
  return function Loaded(props: any) {
    const [, setTick] = useState(0)
    const [attempt, setAttempt] = useState(0)
    const [failed, setFailed] = useState(false)
    useEffect(() => {
      if (cached) return
      let stop = false
      const finish = () => { if (!stop) setTick((n) => n + 1) }
      if (!inflight) {
        inflight = loader().then((mod) => { cached = mod.default }).catch(() => {
          inflight = undefined
          if (!stop) setFailed(true)
        }).then(finish)
      } else void inflight.then(finish)
      return () => { stop = true }
    }, [attempt])
    if (cached) { const View = cached; return h(View, props) }
    if (failed) {
      return h(ViewError, {
        status: viewErrorStatus.value,
        path: viewErrorPath.value,
        onRetry: () => { setFailed(false); setAttempt((n) => n + 1) },
      })
    }
    if (mode === "quiet") return null
    return h(Skeleton, null)
  }
}

export function EmptyState({ kind }: { kind: "needs" | "board" | "activity" }) {
  const copy = emptyState(kind)
  return (
    <Card>
      <Div class="empty-state" data-empty={kind}>
        <h2>{copy.title}</h2>
        <p>{copy.body}</p>
        {copy.action ? <Button label={copy.action} variant="accent" onClick={() => { panel.value = "new" }} /> : null}
      </Div>
    </Card>
  )
}

export function Skeleton() {
  return (
    <Div class="skeleton" data-skeleton {...AH}>
      <Spn /><Spn /><Spn />
    </Div>
  )
}

export function ViewError({ status, path, onRetry }: { status: number; path: string; onRetry?: () => void }) {
  const copy = viewError(status, path)
  return (
    <Card>
      <Div class="empty-state" data-view-error role="alert">
        <h2>{copy.title}</h2>
        <p>{copy.body}</p>
        <Button label={copy.action} onClick={() => { if (onRetry) onRetry(); else void refresh() }} />
      </Div>
    </Card>
  )
}

export function OfflineBanner({ seconds }: { seconds: number }) {
  const copy = offlineBanner(seconds)
  return (
    <p class="banner banner-danger" data-offline role="alert">
      <strong>{copy.title}</strong>
      <Spn>{copy.body}</Spn>
      <Button label={copy.action} onClick={() => { void refresh() }} />
    </p>
  )
}

export function RestartStrip() {
  return <p class="banner banner-info" data-restart role="status"><strong>{restartStrip.title}</strong> {restartStrip.body}</p>
}

export function StoppedBanner() {
  const copy = STATE_TEXT["journal stopped"]
  return (
    <p class="banner banner-warn" data-no-server role="status">
      <strong>No board server</strong>
      <Spn>{copy.text}</Spn>
      <code>{copy.command}</code>
    </p>
  )
}

export function ExpiredLink() {
  return (
    <main class="screen">
      <Card>
        <Div class="empty-state" data-expired>
          <h1>{expiredLink.title}</h1>
          <p>{expiredLink.body}</p>
          <code>{expiredLink.command}</code>
        </Div>
      </Card>
    </main>
  )
}

export function UsageStop({ stop }: { stop: { key?: string; used?: number; limit?: number } }) {
  const copy = usageBanner(stop)
  const resume = () => { void postAction({ action: "runner_resume", role: "usage" }) }
  return (
    <p class="banner banner-warn" data-usage-stop role="status">
      <strong>{copy.title}</strong>
      <Spn title={stop.key !== "cost" && typeof stop.used === "number" ? String(Math.trunc(stop.used)) : undefined}>{copy.body}</Spn>
      <Button label={copy.action} variant="accent" onClick={resume} />
    </p>
  )
}

export function PendingAction({ action, state, onCancel }: { action: string; state: "queued" | "stalled"; onCancel?: () => void }) {
  const copy = actionCopy(action, state)
  return (
    <p class="pending" data-action-state={state}>
      <Pill kind={state === "stalled" ? "failed" : "queued"} />
      <Spn>{copy.label}</Spn>
      <Spn>{copy.detail}</Spn>
      {state === "queued" && onCancel ? <Button label="Cancel" onClick={onCancel} /> : null}
    </p>
  )
}

const PILLS = ([
  [1, 1, 1, 0, 0, 2],
  [1, 1, 1, 0, 0, 0],
  [1, 1, 0, 0, 0, 0],
  [1, 1, 0, 1, 0, 0],
  [1, 1, 1, 0, 2, 0],
  [1, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0],
] as const).map(([connected, journalLive, runnerOn, usage, rejected, running]) => statusPill({
  connected: !!connected, journalLive: !!journalLive, runnerOn: !!runnerOn, usage: !!usage, rejected, running,
}))

export function StatesSheet() {
  return (
    <Div data-states>
      <h1 data-screen-name>States</h1>
      <EmptyState kind="needs" />
      <EmptyState kind="board" />
      <EmptyState kind="activity" />
      <Skeleton />
      <ViewError status={500} path="/api/views/board" />
      <OfflineBanner seconds={4} />
      <RestartStrip />
      <StoppedBanner />
      <ExpiredLink />
      <UsageStop stop={{ key: "cost", used: 5.02, limit: 5 }} />
      <p class="banner banner-danger" data-rejected role="alert">2 inbox files were rejected</p>
      <PendingAction action="approve" state="queued" />
      <PendingAction action="approve" state="stalled" />
      <ul data-status-pills>
        {PILLS.map((row) => <li key={row.kind} data-status-kind={row.kind}>{row.text}</li>)}
      </ul>
      <p data-commit="committing">Committing…</p>
      <p data-commit="committed">Committed</p>
      <p data-commit="failed">Commit failed</p>
    </Div>
  )
}
