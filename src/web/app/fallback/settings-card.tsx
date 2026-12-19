import { useEffect, useRef, useState } from "preact/hooks"
import { hashParams } from "../route.ts"
import { toast } from "../ui/toast.tsx"
import { loadFallback, saveFallback, type FallbackRole, type FallbackSnapshot } from "./api.ts"
import { FallbackChain } from "./chain.tsx"
import { effectiveRoleModel, fallbackYamlPreview, focusChainControl, roleAddFieldId, roleDisclosureId, sameFamilyWarning, shortModel } from "./model.ts"

function focusNamed(name: string, root: ParentNode | null) {
  const node = (root ? focusChainControl(root, name) : null) ?? document.getElementById(name)
  if (node instanceof HTMLElement) node.focus()
}

export function FallbackSettingsCard() {
  const [snap, setSnap] = useState<FallbackSnapshot | null>(null)
  const [open, setOpen] = useState<string>("")
  const [live, setLive] = useState("")
  const [err, setErr] = useState("")
  const [focus, setFocus] = useState("")
  const queueRef = useRef(Promise.resolve())
  const snapRef = useRef<FallbackSnapshot | null>(null)
  const scopes = useRef(new Map<string, HTMLElement>())
  const scopeKey = useRef("")
  const genRef = useRef(0)
  const adopt = (next: FallbackSnapshot) => {
    snapRef.current = next
    setSnap(next)
  }
  useEffect(() => {
    let live = true
    void loadFallback().then((next) => { if (live) adopt(next) }).catch(() => { if (live) setErr("Couldn't load fallback settings.") })
    return () => { live = false }
  }, [])
  useEffect(() => {
    const params = hashParams(location.hash)
    if (params.get("focus") !== "fallbacks") return
    const role = params.get("role") ?? ""
    if (role) setOpen(role)
    const node = document.querySelector("[data-fallback-settings]")
    node?.scrollIntoView({ block: "center" })
  }, [snap])
  useEffect(() => { if (focus) focusNamed(focus, scopes.current.get(scopeKey.current) ?? null) }, [focus, snap])
  if (!snap && !err) return null
  const apply = (nextProviders: string[] | null, role: string | null, list: string[] | null, announce: string, focusTo: string, scope: string, undo?: () => void) => {
    scopeKey.current = scope
    const current = snapRef.current
    if (!current) return
    const previous = current
    const mine = ++genRef.current
    const roles = current.roles.map((row) => row.name === role ? { ...row, providers: list } : row)
    const optimistic: FallbackSnapshot = { ...current, providers: nextProviders ?? current.providers, roles }
    adopt(optimistic)
    setLive("")
    setTimeout(() => setLive(announce), 30)
    setFocus(focusTo)
    const changes = role
      ? [{ key: `roles.${role}.providers`, value: list }]
      : [{ key: "providers", value: nextProviders }]
    const task = queueRef.current.catch(() => undefined).then(() => {
      const latest = snapRef.current ?? optimistic
      return saveFallback(latest, changes)
    })
    queueRef.current = task.then((saved) => {
      const latest = snapRef.current
      adopt(genRef.current === mine || !latest
        ? saved
        : { ...latest, version: saved.version, path: saved.path, versions: saved.versions })
      setErr("")
      if (undo && announce.startsWith("Removed")) toast(announce, undo)
    }).catch((error: Error & { code?: string }) => {
      if (genRef.current === mine) adopt(previous)
      setErr(error.code === "settings_stale" ? "Config changed since you opened this. Reload" : error.message)
    })
  }
  const yamlRoles: Record<string, string[]> = {}
  for (const role of snap?.roles ?? []) if (role.providers) yamlRoles[role.name] = role.providers
  const warn = (role: FallbackRole) => (model: string) => {
    if (!role.independentOf || !snap) return ""
    const otherModel = effectiveRoleModel(role.independentOf, snap.roles, snap.overrides)
    if (!otherModel) return ""
    return sameFamilyWarning(model, role.independentOf, otherModel, snap.familyRules)
  }
  return (
    <section class="card fb" data-fallback-settings aria-labelledby="fallback-heading">
      <div class="vh" aria-live="polite">{live}</div>
      <div class="fb-head"><h2 id="fallback-heading">Fallback models</h2><span class="pill pill-neutral">Applies to the next session</span></div>
      <p class="fb-why">A stop on <code>quota</code>, <code>auth</code>, <code>provider_error</code>, or <code>model_unavailable</code> pauses that provider and retries the next model. Other stops suspend the role.</p>
      {err ? <p class="fb-hint err">{err} {err.includes("Reload") ? <button type="button" class="linkish" onClick={() => { setErr(""); void loadFallback().then((next) => adopt(next)) }}>Reload</button> : null}</p> : null}
      {snap ? (
        <>
          <h3>Default chain <span>· all roles without their own</span></h3>
          <FallbackChain
            label="Default fallback chain"
            models={snap.providers}
            catalog={snap.catalog}
            lead="Each role's own model · from .opencode/agents/<role>.md"
            families={snap.familyRules}
            bind={(el) => { if (el) scopes.current.set("default", el); else scopes.current.delete("default") }}
            onChange={(next, announce, focusTo) => {
              const removed = snap.providers.find((model) => !next.includes(model))
              apply(next, null, null, announce, focusTo, "default", removed ? () => apply(snap.providers, null, null, `Restored ${removed}.`, focusTo, "default") : undefined)
            }}
          />
          <h3>Per-role chains</h3>
          <ul class="fb-roles">
            {snap.roles.map((role) => {
              const expanded = open === role.name
              const summary = role.providers ? `Own chain · ${role.providers.length}` : snap.providers.length ? "Uses default chain" : "Uses default chain (empty)"
              return (
                <li class="fb-role" key={role.name} data-fallback-role={role.name}>
                  <button type="button" id={roleDisclosureId(role.name)} aria-expanded={expanded ? "true" : "false"} aria-controls={`fallback-role-${role.name}`} onClick={() => setOpen(expanded ? "" : role.name)}>
                    <b>{role.name}</b>
                    <span class="m" title={role.model}>{shortModel(role.model) || "no model"}</span>
                    <span class="meta">{summary}</span>
                    <svg class="chev" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
                  </button>
                  {expanded ? (
                    <div class="fb-body" id={`fallback-role-${role.name}`}>
                      {role.independentOf ? (
                        <div class="fb-note">
                          <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5" /><path d="M8 7.2v4M8 4.8v.1" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" /></svg>
                          <p>{role.name} checks {role.independentOf}'s work (<code>independent_of: {role.independentOf}</code>), so it needs a different family than the one that built the card. Fallbacks in the same family are skipped for those cards.</p>
                        </div>
                      ) : null}
                      {role.providers ? (
                        <>
                          <FallbackChain
                            label={`${role.name} fallback chain`}
                            models={role.providers}
                            catalog={snap.catalog}
                            lead={`${shortModel(role.model) || role.name} · ${role.name}'s own model`}
                            warnOf={warn(role)}
                            families={snap.familyRules}
                            fieldId={roleAddFieldId(role.name)}
                            bind={(el) => { if (el) scopes.current.set(role.name, el); else scopes.current.delete(role.name) }}
                            onChange={(next, announce, focusTo) => {
                              const removed = role.providers?.find((model) => !next.includes(model))
                              apply(null, role.name, next, announce, focusTo, role.name, removed ? () => apply(null, role.name, role.providers, `Restored ${removed}.`, focusTo, role.name) : undefined)
                            }}
                          />
                          <div><button type="button" class="linkish" onClick={() => apply(null, role.name, null, `${role.name} uses the default chain.`, roleDisclosureId(role.name), role.name)}>Use default chain</button> <span class="fb-saved">· removes <code>roles.{role.name}.providers</code></span></div>
                        </>
                      ) : (
                        <>
                          <p class="meta">{snap.providers.length ? `Falls back to ${snap.providers.map(shortModel).join(" → ")}.` : "Nothing to fall back to yet."}</p>
                          <div><button type="button" class="btn btn-secondary" onClick={() => apply(null, role.name, snap.providers.slice(), `${role.name} now has its own chain.`, roleAddFieldId(role.name), role.name)}>Use own chain</button> <span class="fb-saved">starts as a copy of the default chain</span></div>
                        </>
                      )}
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
          <details class="fb-yaml"><summary>.board/config.yaml</summary><pre data-fallback-yaml>{fallbackYamlPreview({ providers: snap.providers, roles: yamlRoles })}</pre></details>
        </>
      ) : null}
    </section>
  )
}
