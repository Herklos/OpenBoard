import { useEffect, useId, useRef, useState } from "preact/hooks"
import { go } from "../data.ts"
import { loadFallback, resumeRole, saveFallback, type FallbackSnapshot } from "./api.ts"
import { buildSwitchList, chainWithPrevious, effectiveRoleModel, familyPill, focusCycleItem, providerOf, resumeKeepsSettings, shortModel, switchArrowClaimsKey, switchGroups, switchLoadAlert, switchNowLine, switchSheetStopsKey, switchShownModel, triedMeta, untilClock, type SwitchRow } from "./model.ts"

export type SwitchRequest = {
  role: string
  until?: string
  cause?: string
  model?: string
  tried?: { model: string; at: string }[]
}

type Props = { request: SwitchRequest; onClose: () => void; onDone: (text: string, queued?: boolean) => void }

export function SwitchPopover({ request, onClose, onDone }: Props) {
  const titleId = useId()
  const nowId = useId()
  const listId = useId()
  const inputId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [filter, setFilter] = useState("")
  const [selected, setSelected] = useState("")
  const [scope, setScope] = useState<"until" | "save">("until")
  const [all, setAll] = useState(false)
  const [snap, setSnap] = useState<FallbackSnapshot | null>(null)
  const [err, setErr] = useState("")
  const [stale, setStale] = useState(false)
  const [busy, setBusy] = useState(false)
  const [mobile, setMobile] = useState(false)
  const role = snap?.roles.find((row) => row.name === request.role)
  const current = snap ? switchShownModel(request.role, snap.roles, snap.overrides, request.model) : request.model || ""
  const chain = role?.effectiveProviders ?? role?.providers ?? snap?.providers ?? []
  const fallbacks = chain
  const paused = snap?.paused ?? []
  const authFailed = paused.filter((row) => row.cause === "auth").map((row) => row.provider)
  const other = role?.independentOf
  const otherModel = other && snap ? effectiveRoleModel(other, snap.roles, snap.overrides) : ""
  const listed = buildSwitchList({
    role: request.role,
    current,
    fallbacks,
    catalog: [...(snap?.catalog ?? []), ...(request.model ? [request.model] : [])],
    paused: paused.filter((row) => row.cause !== "auth"),
    authFailed,
    ...(other && otherModel ? { independentOf: { role: other, model: otherModel } } : {}),
    families: snap?.familyRules,
    filter,
  })
  const grouped = switchGroups(listed.rows, all, Boolean(filter.trim()))
  const hidden = grouped.hidden
  const currentPause = paused.find((row) => row.cause !== "auth" && row.provider.toLowerCase() === providerOf(current).toLowerCase())
  const currentRow: SwitchRow | null = current && currentPause && !listed.rows.some((row) => row.model === current)
    ? { model: current, disabled: true, section: "other", reason: `${providerOf(current)} paused until ${untilClock(currentPause.until) || currentPause.until}` }
    : null
  const rows: SwitchRow[] = [
    ...grouped.fallbacks,
    ...grouped.others,
    ...grouped.blocked,
    ...(currentRow ? [currentRow] : []),
  ]
  const enabled = [
    ...(listed.custom && !listed.custom.disabled ? [listed.custom.model] : []),
    ...rows.filter((row) => !row.disabled).map((row) => row.model),
  ]
  const picked = enabled.includes(selected) ? selected : enabled[0] ?? ""

  useEffect(() => {
    const media = window.matchMedia("(max-width: 479px)")
    const apply = () => setMobile(media.matches)
    apply()
    media.addEventListener("change", apply)
    return () => media.removeEventListener("change", apply)
  }, [])
  useEffect(() => {
    let live = true
    void loadFallback().then((next) => { if (live) setSnap(next) }).catch(() => { if (live) setErr(switchLoadAlert(true)) })
    return () => { live = false }
  }, [])
  useEffect(() => { inputRef.current?.focus() }, [snap, err])
  useEffect(() => {
    const onPointer = (event: MouseEvent) => {
      const node = event.target
      if (!(node instanceof Node)) return
      if (dialogRef.current?.contains(node)) return
      if ((node as Element).closest?.("[data-switch-trigger]")) return
      onClose()
    }
    document.addEventListener("mousedown", onPointer)
    return () => document.removeEventListener("mousedown", onPointer)
  }, [onClose])

  const move = (delta: number) => {
    if (!enabled.length) return
    const index = Math.max(0, enabled.indexOf(picked))
    const next = (index + delta + enabled.length) % enabled.length
    setSelected(enabled[next] ?? "")
  }
  const cycle = (event: KeyboardEvent) => {
    if (event.key !== "Tab") return
    const root = dialogRef.current
    if (!root) return
    const items = [...root.querySelectorAll<HTMLElement>("input, button, [href], select, textarea")].filter((node) => focusCycleItem(node))
    if (!items.length) return
    const first = items[0]!
    const last = items.at(-1)!
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
  }
  const submit = () => {
    if (!picked || busy) return
    setBusy(true)
    setErr("")
    const until = untilClock(request.until)
    const finish = (text: string, queued?: boolean) => { setBusy(false); onDone(text, queued) }
    const fail = (reason: string, code?: string) => {
      setBusy(false)
      if (code === "settings_stale") { setStale(true); setErr("Config changed. Reload"); return }
      if (code === "independence" || /different family/.test(reason)) { setErr(reason.endsWith(".") ? reason : `${reason}.`); return }
      setErr(`Couldn't resume ${request.role}: ${reason}.`)
    }
    if (scope === "until") {
      void resumeRole(request.role, picked, request.until).then((result) => {
        if (!result.ok) return fail(result.reason, result.code)
        if (result.queued) return finish("", true)
        finish(until ? `Resumed on ${shortModel(picked)} until ${until}.` : `${request.role} now uses ${shortModel(picked)}.`)
      })
      return
    }
    if (!snap) { setBusy(false); return }
    const snapNow = snap
    const prevModel = role?.model ?? ""
    const previous = prevModel || current
    const base = role?.effectiveProviders ?? role?.providers ?? snap.providers
    const nextChain = chainWithPrevious(previous, base, picked)
    const prevProviders = role?.providers ?? null
    void (async () => {
      let saved: FallbackSnapshot
      try {
        saved = await saveFallback(snapNow, [
          { key: `models.${request.role}`, value: picked },
          { key: `roles.${request.role}.providers`, value: nextChain },
        ])
        setSnap(saved)
      } catch (error) {
        const reason = error as Error & { code?: string }
        return fail(reason.message, reason.code)
      }
      const result = await resumeRole(request.role, picked)
      if (!result.ok) {
        if (resumeKeepsSettings(result.code)) {
          setBusy(false)
          setErr("Saved. Resume is still pending.")
          return
        }
        try {
          setSnap(await saveFallback(saved, [
            { key: `models.${request.role}`, value: prevModel },
            { key: `roles.${request.role}.providers`, value: prevProviders },
          ]))
        } catch (error) {
          const reason = error as Error & { code?: string }
          return fail(reason.message, reason.code)
        }
        return fail(result.reason, result.code)
      }
      if (result.queued) return finish("", true)
      finish(`${request.role} now uses ${shortModel(picked)}.`)
    })()
  }
  const onKey = (event: KeyboardEvent) => {
    if (switchSheetStopsKey(event.key)) event.stopPropagation()
    if (event.key === "Escape") { event.preventDefault(); onClose(); return }
    if (switchArrowClaimsKey(event.key, event.target === inputRef.current)) {
      event.preventDefault()
      move(event.key === "ArrowDown" ? 1 : -1)
      return
    }
    const tag = (event.target as HTMLElement).tagName
    if (event.key === "Enter" && tag !== "BUTTON" && tag !== "A") { event.preventDefault(); submit() }
    cycle(event)
  }
  const activeId = picked ? `${listId}-${picked.replace(/[^a-z0-9]+/gi, "-")}` : ""
  useEffect(() => { document.getElementById?.(activeId)?.scrollIntoView?.({ block: "nearest" }) }, [activeId])
  const now = switchNowLine(request.cause)
  const untilLabel = untilClock(request.until)
  const option = (model: string, disabled: boolean, reason: string | undefined, index: number, warn = false) => {
    const id = `${listId}-${model.replace(/[^a-z0-9]+/gi, "-")}`
    const tried = (request.tried ?? []).find((row) => row.model === model)
    const meta = reason || (tried && !disabled ? triedMeta(tried.at) : "")
    return (
      <div
        role="option"
        id={id}
        key={model}
        class="sw-opt"
        aria-selected={picked === model ? "true" : "false"}
        aria-disabled={disabled ? "true" : undefined}
        aria-describedby={meta ? `${id}-w` : undefined}
        onClick={() => { if (!disabled) setSelected(model) }}
      >
        <span class="sw-mark" aria-hidden="true" />
        <span class="sw-id"><span class="p">{providerOf(model)}/</span>{shortModel(model)}</span>
        {index > 0 ? <span class="sw-n" aria-hidden="true">{index}</span> : <span class="pill pill-neutral">{familyPill(model, snap?.familyRules)}</span>}
        {meta ? <span class={warn ? "sw-why warn" : "sw-why"} id={`${id}-w`}>{meta}</span> : null}
      </div>
    )
  }
  let fallbackIndex = 0
  return (
    <>
      <div class="sw-back" onClick={onClose} />
      <div
        class="sw-pop"
        id="switch-model-pop"
        data-switch-model
        data-switch-pop
        role="dialog"
        aria-modal={mobile ? "true" : "false"}
        aria-labelledby={titleId}
        aria-describedby={nowId}
        ref={dialogRef}
        onKeyDown={onKey}
      >
        <span class="sw-handle" aria-hidden="true" />
        <div class="sw-head">
          <h3 id={titleId}>Switch {request.role}</h3>
          <p class="sw-now" id={nowId}>Now <code>{current || "unknown"}</code> · {now}</p>
        </div>
        <div class="sw-filter">
          <label class="vh" for={inputId}>Filter models</label>
          <input
            ref={inputRef}
            class="sw-input"
            id={inputId}
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={listId}
            aria-activedescendant={activeId || undefined}
            autocomplete="off"
            spellcheck={false}
            placeholder="Filter, or type provider/model"
            value={filter}
            onInput={(event) => { setFilter((event.currentTarget as HTMLInputElement).value); setAll(false) }}
          />
        </div>
        <div class="sw-list" tabindex={0}>
          <div role="listbox" id={listId} aria-label="Models">
            {listed.custom ? <div role="group" aria-label="Typed model">{option(listed.custom.model, listed.custom.disabled === true, listed.custom.reason, 0, listed.custom.disabled !== true)}</div> : null}
            {grouped.fallbacks.length ? (
              <div role="group" aria-label="Fallbacks">
                <div class="sw-group">Fallbacks</div>
                {grouped.fallbacks.map((row) => option(row.model, row.disabled, row.reason, ++fallbackIndex))}
              </div>
            ) : !filter.trim() && !fallbacks.length ? <div class="sw-group">No fallbacks for {request.role} <a class="sw-setup" href={`#/settings?focus=fallbacks&role=${encodeURIComponent(request.role)}`} onClick={(event) => { event.preventDefault(); onClose(); go(`#/settings?focus=fallbacks&role=${encodeURIComponent(request.role)}`) }}>Set up ›</a></div> : null}
            {grouped.others.length ? (
              <div role="group" aria-label="Other models">
                <div class="sw-group">Other models</div>
                {grouped.others.map((row) => option(row.model, row.disabled, row.reason, 0))}
              </div>
            ) : null}
            {grouped.blocked.length || currentRow ? (
              <div role="group" aria-label="Unavailable">
                <div class="sw-group">Unavailable</div>
                {grouped.blocked.map((row) => option(row.model, true, row.reason, 0))}
                {currentRow ? option(currentRow.model, true, currentRow.reason, 0) : null}
              </div>
            ) : null}
            {!listed.custom && !rows.length ? <div class="sw-none">No match.</div> : null}
          </div>
          {hidden > 0 ? <button type="button" class="linkish sw-more" onClick={() => { setAll(true); inputRef.current?.focus() }}>Show all {grouped.otherCount} other models</button> : null}
        </div>
        <fieldset class="sw-scope">
          <legend class="vh">How long</legend>
          <label><input type="radio" name={`${listId}-scope`} value="until" checked={scope === "until"} onChange={() => setScope("until")} /><span>{untilLabel ? `Until ${untilLabel}` : "Until I change it"}</span>{current ? <small>Then back to {shortModel(current)}.</small> : null}</label>
          <label><input type="radio" name={`${listId}-scope`} value="save" checked={scope === "save"} onChange={() => setScope("save")} /><span>Make default</span><small>{current ? `Sets ${request.role}'s model. ${shortModel(current)} becomes its first fallback.` : `Sets ${request.role}'s model.`}</small></label>
        </fieldset>
        {err ? <p class="sw-err" role="alert">{err} {stale || !snap ? <button type="button" class="linkish" onClick={() => { setErr(""); setStale(false); void loadFallback().then(setSnap).catch(() => setErr(switchLoadAlert(true))) }}>Reload</button> : <button type="button" class="linkish" onClick={submit}>Try again</button>}</p> : null}
        <div class="sw-foot">
          <button type="button" class="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="button" class="btn btn-accent" data-switch-submit disabled={!picked || busy} onClick={submit}>{busy ? "Resuming…" : picked ? `Resume ${request.role} on ${picked}` : "Pick a model"}</button>
        </div>
      </div>
    </>
  )
}
