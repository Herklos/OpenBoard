import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react"
import type { ApiClient } from "@openboard/api"
import { loadFallback, resumeRole, saveFallback, type FallbackSnapshot } from "./api"
import {
  buildSwitchList, chainWithPrevious, effectiveRoleModel, familyPill, focusCycleItem, providerOf,
  resumeKeepsSettings, shortModel, switchArrowClaimsKey, switchGroups, switchLoadAlert, switchNowLine,
  switchSheetStopsKey, switchShownModel, triedMeta, untilClock, type SwitchRow,
} from "./model"

export type SwitchRequest = { role: string; until?: string; cause?: string; model?: string; tried?: { model: string; at: string }[] }
type Props = { client: ApiClient; request: SwitchRequest; onClose: () => void; onDone: (text: string, queued?: boolean) => void }

export function SwitchDialog({ client, request, onClose, onDone }: Props) {
  const titleId = useId(), nowId = useId(), listId = useId(), inputId = useId()
  const dialogRef = useRef<HTMLDivElement>(null), inputRef = useRef<HTMLInputElement>(null)
  const [filter, setFilter] = useState(""), [selected, setSelected] = useState(""), [scope, setScope] = useState<"until" | "save">("until")
  const [all, setAll] = useState(false), [snap, setSnap] = useState<FallbackSnapshot | null>(null)
  const [err, setErr] = useState(""), [stale, setStale] = useState(false), [busy, setBusy] = useState(false), [mobile, setMobile] = useState(false)
  const [pendingResume, setPendingResume] = useState("")
  const [pendingRequestId, setPendingRequestId] = useState("")
  const pendingModelRef = useRef("")
  const role = snap?.roles.find((r) => r.name === request.role)
  const current = snap ? switchShownModel(request.role, snap.roles, snap.overrides, request.model) : request.model || ""
  const fallbacks = role?.effectiveProviders ?? role?.providers ?? snap?.providers ?? []
  const paused = snap?.paused ?? []
  const other = role?.independentOf
  const otherModel = other && snap ? effectiveRoleModel(other, snap.roles, snap.overrides) : ""
  const listed = buildSwitchList({
    role: request.role, current, fallbacks, catalog: [...(snap?.catalog ?? []), ...(request.model ? [request.model] : []), ...(pendingResume ? [pendingResume] : [])],
    paused: paused.filter((r) => r.cause !== "auth"),
    authFailed: paused.filter((r) => r.cause === "auth").map((r) => r.provider),
    ...(other && otherModel ? { independentOf: { role: other, model: otherModel } } : {}),
    families: snap?.familyRules, filter,
  })
  const grouped = switchGroups(listed.rows, all, Boolean(filter.trim()))
  const currentPause = paused.find((r) => r.cause !== "auth" && r.provider.toLowerCase() === providerOf(current).toLowerCase())
  const currentRow: SwitchRow | null = current && currentPause && !listed.rows.some((r) => r.model === current)
    ? { model: current, disabled: true, section: "other", reason: `${providerOf(current)} paused until ${untilClock(currentPause.until) || currentPause.until}` }
    : null
  const rows: SwitchRow[] = [...grouped.fallbacks, ...grouped.others, ...grouped.blocked, ...(currentRow ? [currentRow] : [])]
  const enabled = [...(listed.custom && !listed.custom.disabled ? [listed.custom.model] : []), ...rows.filter((r) => !r.disabled).map((r) => r.model)]
  const picked = pendingResume || (enabled.includes(selected) ? selected : enabled[0] ?? "")

  useEffect(() => {
    const media = window.matchMedia("(max-width: 479px)")
    const apply = () => setMobile(media.matches)
    apply(); media.addEventListener("change", apply)
    return () => media.removeEventListener("change", apply)
  }, [])
  useEffect(() => {
    let live = true
    void loadFallback(client).then((n) => { if (live) setSnap(n) }).catch(() => { if (live) setErr(switchLoadAlert(true)) })
    return () => { live = false }
  }, [client])
  useEffect(() => { inputRef.current?.focus() }, [snap, err])
  useEffect(() => {
    const onPointer = (event: MouseEvent) => {
      const node = event.target
      if (!(node instanceof Node) || dialogRef.current?.contains(node) || (node as Element).closest?.("[data-switch-trigger]")) return
      onClose()
    }
    document.addEventListener("mousedown", onPointer)
    return () => document.removeEventListener("mousedown", onPointer)
  }, [onClose])

  const move = (delta: number) => {
    if (!enabled.length) return
    setSelected(enabled[(Math.max(0, enabled.indexOf(picked)) + delta + enabled.length) % enabled.length] ?? "")
  }
  const cycle = (event: ReactKeyboardEvent) => {
    if (event.key !== "Tab" || !dialogRef.current) return
    const items = [...dialogRef.current.querySelectorAll<HTMLElement>("input, button, [href], select, textarea")].filter((n) => focusCycleItem(n))
    if (!items.length) return
    const first = items[0]!, last = items.at(-1)!
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
  }
  const submit = () => {
    const model = pendingResume || picked
    if (!model || busy) return
    setBusy(true); setErr("")
    const until = untilClock(request.until)
    const existing = pendingRequestId && pendingModelRef.current === model ? pendingRequestId : undefined
    if (pendingRequestId && !existing) { setPendingRequestId(""); pendingModelRef.current = "" }
    const uses = (m: string) => `${request.role} now uses ${shortModel(m)}.`
    const finish = (text: string, queued?: boolean) => {
      setBusy(false); setPendingResume(""); setPendingRequestId(""); pendingModelRef.current = ""; onDone(text, queued)
    }
    const fail = (reason: string, code?: string, requestId?: string) => {
      setBusy(false)
      if ((code === "timeout" || code === "pending") && requestId) { setPendingRequestId(requestId); pendingModelRef.current = model }
      else { setPendingRequestId(""); pendingModelRef.current = "" }
      if (code === "settings_stale") { setStale(true); setErr("Config changed. Reload"); return }
      if (code === "independence" || /different family/.test(reason)) { setErr(reason.endsWith(".") ? reason : `${reason}.`); return }
      setErr(`Couldn't resume ${request.role}: ${reason}.`)
    }
    const afterResume = (r: Awaited<ReturnType<typeof resumeRole>>, okText: string) => {
      if (!r.ok) return fail(r.reason, r.code, r.requestId)
      if (r.queued) return finish("", true)
      finish(okText)
    }
    if (scope === "until") {
      void resumeRole(client, request.role, model, request.until, existing).then((r) => {
        afterResume(r, until ? `Resumed on ${shortModel(model)} until ${until}.` : uses(model))
      }).catch((error) => fail((error as Error).message))
      return
    }
    if (pendingResume) {
      void resumeRole(client, request.role, pendingResume, undefined, existing).then((r) => {
        afterResume(r, uses(pendingResume))
      }).catch((error) => fail((error as Error).message))
      return
    }
    if (!snap) { setBusy(false); return }
    const prevModel = role?.model ?? "", previous = prevModel || current
    const base = role?.effectiveProviders ?? role?.providers ?? snap.providers
    const nextChain = chainWithPrevious(previous, base, model), prevProviders = role?.providers ?? null
    void (async () => {
      let saved: FallbackSnapshot
      try {
        saved = await saveFallback(client, snap, [{ key: `models.${request.role}`, value: model }, { key: `roles.${request.role}.providers`, value: nextChain }])
        setSnap(saved)
        setPendingResume(model)
      } catch (error) { return fail((error as Error).message, (error as Error & { code?: string }).code) }
      const result = await resumeRole(client, request.role, model, undefined, existing).catch((error: Error) => {
        fail(error.message)
        return null
      })
      if (!result) return
      if (!result.ok) {
        if (resumeKeepsSettings(result.code)) {
          if (result.requestId) { setPendingRequestId(result.requestId); pendingModelRef.current = model }
          setBusy(false); setErr("Saved. Resume is still pending."); return
        }
        try {
          setSnap(await saveFallback(client, saved, [{ key: `models.${request.role}`, value: prevModel }, { key: `roles.${request.role}.providers`, value: prevProviders }]))
          setPendingResume("")
        }
        catch (error) { return fail((error as Error).message, (error as Error & { code?: string }).code) }
        return fail(result.reason, result.code, result.requestId)
      }
      if (result.queued) return finish("", true)
      finish(uses(model))
    })()
  }
  const onKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (switchSheetStopsKey(event.key)) event.stopPropagation()
    if (event.key === "Escape") { event.preventDefault(); onClose(); return }
    if (switchArrowClaimsKey(event.key, event.target === inputRef.current)) { event.preventDefault(); move(event.key === "ArrowDown" ? 1 : -1); return }
    const tag = (event.target as HTMLElement).tagName
    if (event.key === "Enter" && tag !== "BUTTON" && tag !== "A") { event.preventDefault(); submit() }
    cycle(event)
  }
  const activeId = picked ? `${listId}-${picked.replace(/[^a-z0-9]+/gi, "-")}` : ""
  useEffect(() => { document.getElementById?.(activeId)?.scrollIntoView?.({ block: "nearest" }) }, [activeId])
  const untilLabel = untilClock(request.until)
  const option = (model: string, disabled: boolean, reason: string | undefined, index: number, warn = false) => {
    const id = `${listId}-${model.replace(/[^a-z0-9]+/gi, "-")}`
    const tried = (request.tried ?? []).find((r) => r.model === model)
    const meta = reason || (tried && !disabled ? triedMeta(tried.at) : "")
    return (
      <div role="option" id={id} key={model} className="sw-opt" aria-selected={picked===model?"true":"false"} aria-disabled={disabled?"true":undefined} aria-describedby={meta?`${id}-w`:undefined} onClick={() => { if (!disabled) setSelected(model) }}>
        <span className="sw-id"><span className="p">{providerOf(model)}/</span>{shortModel(model)}</span>
        {index > 0 ? <span className="sw-n" aria-hidden="true">{index}</span> : <span className="pill pill-neutral">{familyPill(model, snap?.familyRules)}</span>}
        {meta ? <span className={warn ? "sw-why warn" : "sw-why"} id={`${id}-w`}>{meta}</span> : null}
      </div>
    )
  }
  let fallbackIndex = 0
  return (
    <>
      <div className="sw-back" onClick={onClose} />
      <div className="sw-pop" id="switch-model-pop" data-switch-model="" role="dialog" aria-modal={mobile ? "true" : "false"} aria-labelledby={titleId} aria-describedby={nowId} ref={dialogRef} onKeyDown={onKey}>
        <div className="sw-head">
          <h3 id={titleId}>Switch {request.role}</h3>
          <p className="sw-now" id={nowId}>Now <code>{current || "unknown"}</code> · {switchNowLine(request.cause)}</p>
        </div>
        <div className="sw-filter">
          <label className="vh" htmlFor={inputId}>Filter models</label>
          <input ref={inputRef} className="sw-input" id={inputId} role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls={listId} aria-activedescendant={activeId || undefined} autoComplete="off" spellCheck={false} placeholder="Filter, or type provider/model" value={filter} onChange={(e) => { setFilter(e.currentTarget.value); setAll(false) }} />
        </div>
        <div className="sw-list" tabIndex={0}>
          <div role="listbox" id={listId} aria-label="Models">
            {listed.custom ? <div role="group" aria-label="Typed model">{option(listed.custom.model, listed.custom.disabled === true, listed.custom.reason, 0, listed.custom.disabled !== true)}</div> : null}
            {grouped.fallbacks.length ? <div role="group" aria-label="Fallbacks"><div className="sw-group">Fallbacks</div>{grouped.fallbacks.map((row) => option(row.model, row.disabled, row.reason, ++fallbackIndex))}</div> : !filter.trim() && !fallbacks.length ? <div className="sw-group">No fallbacks for {request.role} <a className="sw-setup" href={`#/settings?focus=fallbacks&role=${encodeURIComponent(request.role)}`} onClick={(e) => { e.preventDefault(); onClose(); location.hash = `#/settings?focus=fallbacks&role=${encodeURIComponent(request.role)}` }}>Set up ›</a></div> : null}
            {grouped.others.length ? <div role="group" aria-label="Other models"><div className="sw-group">Other models</div>{grouped.others.map((row) => option(row.model, row.disabled, row.reason, 0))}</div> : null}
            {grouped.blocked.length || currentRow ? <div role="group" aria-label="Unavailable"><div className="sw-group">Unavailable</div>{grouped.blocked.map((row) => option(row.model, true, row.reason, 0))}{currentRow ? option(currentRow.model, true, currentRow.reason, 0) : null}</div> : null}
            {!listed.custom && !rows.length ? <div className="sw-none">No match.</div> : null}
          </div>
          {grouped.hidden > 0 ? <button type="button" className="linkish sw-more" onClick={() => { setAll(true); inputRef.current?.focus() }}>Show all {grouped.otherCount} other models</button> : null}
        </div>
        <fieldset className="sw-scope">
          <legend className="vh">How long</legend>
          <label><input type="radio" name={`${listId}-scope`} value="until" checked={scope === "until"} onChange={() => setScope("until")} /><span>{untilLabel ? `Until ${untilLabel}` : "Until I change it"}</span>{current ? <small>Then back to {shortModel(current)}.</small> : null}</label>
          <label><input type="radio" name={`${listId}-scope`} value="save" checked={scope === "save"} onChange={() => setScope("save")} /><span>Make default</span><small>{current ? `Sets ${request.role}'s model. ${shortModel(current)} becomes its first fallback.` : `Sets ${request.role}'s model.`}</small></label>
        </fieldset>
        {err ? <p className="sw-err" role="alert">{err} {stale || !snap ? <button type="button" className="linkish" onClick={() => { setErr(""); setStale(false); void loadFallback(client).then(setSnap).catch(() => setErr(switchLoadAlert(true))) }}>Reload</button> : <button type="button" className="linkish" onClick={submit}>Try again</button>}</p> : null}
        <div className="sw-foot">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-accent" data-switch-submit="" disabled={!picked || busy} onClick={submit}>{busy ? "Resuming…" : picked ? `Resume ${request.role} on ${picked}` : "Pick a model"}</button>
        </div>
      </div>
    </>
  )
}
