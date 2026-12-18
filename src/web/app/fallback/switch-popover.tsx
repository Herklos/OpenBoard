import { useEffect, useId, useRef, useState } from "preact/hooks"
import { go } from "../data.ts"
import { loadFallback, resumeRole, saveFallback, type FallbackSnapshot } from "./api.ts"
import { buildSwitchList, chainWithPrevious, collapsedOtherModels, effectiveRoleModel, familyPill, providerOf, shortModel, switchArrowClaimsKey, switchLoadAlert, switchShownModel, triedMeta, untilClock, type SwitchRow } from "./model.ts"

export type SwitchRequest = {
  role: string
  until?: string
  cause?: string
  model?: string
  tried?: { model: string; at: string }[]
}

type Props = { request: SwitchRequest; onClose: () => void; onDone: (text: string, queued?: boolean) => void }

function clockOf(iso: string | undefined): string {
  return untilClock(iso) || ""
}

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
  const own = role?.providers
  const fallbacks = own ?? snap?.providers ?? []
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
  const others = listed.rows.filter((row) => row.section === "other")
  const shownOthers = collapsedOtherModels(others, all, Boolean(filter.trim()))
  const hidden = others.length - shownOthers.length
  const currentPause = paused.find((row) => row.cause !== "auth" && row.provider.toLowerCase() === providerOf(current).toLowerCase())
  const currentRow: SwitchRow | null = current && currentPause && !listed.rows.some((row) => row.model === current)
    ? { model: current, disabled: true, section: "other", reason: `${providerOf(current)} paused until ${untilClock(currentPause.until) || currentPause.until}` }
    : null
  const rows: SwitchRow[] = [
    ...listed.rows.filter((row) => row.section === "fallback"),
    ...shownOthers,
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
    const items = [...root.querySelectorAll<HTMLElement>("input, button, [href], select, textarea")].filter((node) => !node.hasAttribute("disabled"))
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
    const until = clockOf(request.until)
    const finish = (text: string, queued?: boolean) => { setBusy(false); onDone(text, queued) }
    const fail = (reason: string, code?: string) => {
      setBusy(false)
      if (code === "settings_stale") { setStale(true); setErr("Config changed since you opened this. Reload"); return }
      if (code === "independence" || /different family/.test(reason)) { setErr(reason.endsWith(".") ? reason : `${reason}.`); return }
      setErr(`Couldn't resume ${request.role}: ${reason}.`)
    }
    if (scope === "until") {
      void resumeRole(request.role, picked).then((result) => {
        if (!result.ok) return fail(result.reason, result.code)
        if (result.queued) return finish("", true)
        finish(until ? `Resumed on ${shortModel(picked)} until ${until}.` : `${request.role} now uses ${shortModel(picked)}.`)
      })
      return
    }
    if (!snap) { setBusy(false); return }
    const previous = current
    const base = own ?? snap.providers
    const nextChain = chainWithPrevious(previous, base, picked)
    const snapNow = snap
    const prevModel = role?.model ?? ""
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
    if (event.key === "Escape") { event.preventDefault(); onClose(); return }
    if (switchArrowClaimsKey(event.key, event.target === inputRef.current)) {
      event.preventDefault()
      move(event.key === "ArrowDown" ? 1 : -1)
      return
    }
    if (event.key === "Enter" && (event.target as HTMLElement).tagName !== "BUTTON") { event.preventDefault(); submit() }
    cycle(event)
  }
  const activeId = picked ? `${listId}-${picked.replace(/[^a-z0-9]+/gi, "-")}` : ""
  const providerCause = request.cause === "quota" || request.cause === "auth" || request.cause === "provider_error" || request.cause === "model_unavailable"
  const now = providerCause ? `stopped on ${request.cause}` : `stopped on ${request.cause || "idle"}, which doesn't switch models by itself`
  const untilLabel = clockOf(request.until)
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
        role="dialog"
        aria-modal={mobile ? "true" : "false"}
        aria-labelledby={titleId}
        aria-describedby={nowId}
        ref={dialogRef}
        onKeyDown={onKey}
      >
        <span class="sw-handle" aria-hidden="true" />
        <div class="sw-head">
          <h3 id={titleId}>Resume {request.role} on another model</h3>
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
        <div class="sw-list">
          <div role="listbox" id={listId} aria-label="Models">
            {listed.custom ? <div role="group" aria-label="Typed model">{option(listed.custom.model, listed.custom.disabled === true, listed.custom.reason, 0, listed.custom.disabled !== true)}</div> : null}
            {fallbacks.length ? (rows.some((row) => row.section === "fallback") ? (
              <div role="group" aria-label={`${request.role}'s fallbacks · ${own ? "own chain" : "default chain"}`}>
                <div class="sw-group">{request.role}'s fallbacks <span>· {own ? "own chain" : "default chain"}</span></div>
                {rows.filter((row) => row.section === "fallback").map((row) => option(row.model, row.disabled, row.reason, ++fallbackIndex))}
              </div>
            ) : null) : !filter.trim() ? <div class="sw-group">No fallbacks for {request.role} <a href={`#/settings?focus=fallbacks&role=${encodeURIComponent(request.role)}`} onClick={(event) => { event.preventDefault(); onClose(); go(`#/settings?focus=fallbacks&role=${encodeURIComponent(request.role)}`) }}>Set up ›</a></div> : null}
            {shownOthers.length || currentRow ? (
              <div role="group" aria-label="Other models · from opencode">
                <div class="sw-group">Other models <span>· from opencode</span></div>
                {shownOthers.map((row) => option(row.model, row.disabled, row.reason, 0))}
                {currentRow ? option(currentRow.model, true, currentRow.reason, 0) : null}
              </div>
            ) : null}
            {!listed.custom && !rows.length ? <div class="sw-none">No model matches “{filter}”. Type a full <code>provider/model</code> to use one opencode didn't list.</div> : null}
          </div>
          {hidden > 0 ? <button type="button" class="linkish sw-more" onClick={() => setAll(true)}>Show all {others.length} other models</button> : null}
        </div>
        <fieldset class="sw-scope">
          <legend class="vh">How long</legend>
          <label><input type="radio" name={`${listId}-scope`} value="until" checked={scope === "until"} onChange={() => setScope("until")} /><span>{untilLabel ? `Until ${untilLabel}` : "Until I change it"}</span><small>Then back to {shortModel(current) || "the current model"}.</small></label>
          <label><input type="radio" name={`${listId}-scope`} value="save" checked={scope === "save"} onChange={() => setScope("save")} /><span>Make default</span><small>Sets {request.role}'s model. {shortModel(current) || "The current model"} becomes its first fallback.</small></label>
        </fieldset>
        {err ? <p class="sw-err" role="alert">{err} {stale || !snap ? <button type="button" class="linkish" onClick={() => { setErr(""); setStale(false); void loadFallback().then(setSnap).catch(() => setErr(switchLoadAlert(true))) }}>Reload</button> : <button type="button" class="linkish" onClick={submit}>Try again</button>}</p> : null}
        <div class="sw-foot">
          <span class="sw-keys"><kbd>↑↓</kbd> pick <kbd>↵</kbd> resume</span>
          <button type="button" class="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="button" class="btn btn-accent" data-switch-submit disabled={!picked || busy} onClick={submit}>{busy ? "Resuming…" : picked ? <>Resume <span className="sr-only">{request.role} </span>on <span className="sr-only">{providerOf(picked)}/</span>{shortModel(picked)}</> : "Pick a model"}</button>
        </div>
      </div>
    </>
  )
}
