import { useEffect, useRef, useState } from "react"
import { useInstances } from "../instances/context"
import { loadFallback, saveFallback, type FallbackRole, type FallbackSnapshot } from "./api"
import { FallbackChain } from "./FallbackChain"
import { effectiveRoleModel, fallbackYamlPreview, focusChainControl, roleAddFieldId, roleDisclosureId, sameFamilyWarning, shortModel } from "./model"

function focusNamed(name: string, root: ParentNode | null) {
  const node = (root ? focusChainControl(root, name) : null) ?? document.getElementById(name)
  if (node instanceof HTMLElement) node.focus()
}

export function FallbackSettings() {
  const { client } = useInstances()
  const [snap, setSnap] = useState<FallbackSnapshot | null>(null)
  const [open, setOpen] = useState(""), [live, setLive] = useState(""), [err, setErr] = useState(""), [focus, setFocus] = useState("")
  const queueRef = useRef(Promise.resolve())
  const snapRef = useRef<FallbackSnapshot | null>(null)
  const scopes = useRef(new Map<string, HTMLElement>())
  const scopeKey = useRef(""), genRef = useRef(0)
  const adopt = (next: FallbackSnapshot) => { snapRef.current = next; setSnap(next) }
  useEffect(() => {
    let live = true
    void loadFallback(client).then((n) => { if (live) adopt(n) }).catch(() => { if (live) setErr("Couldn't load fallback settings.") })
    return () => { live = false }
  }, [client])
  useEffect(() => {
    const raw = location.hash.replace(/^#/, "")
    const cut = raw.search(/[?&]/)
    const params = new URLSearchParams(cut < 0 ? "" : raw.slice(cut + 1))
    const search = new URLSearchParams(location.search)
    if ((params.get("focus") || search.get("focus")) !== "fallbacks") return
    const role = params.get("role") || search.get("role") || ""
    if (role) setOpen(role)
    document.querySelector("[data-fallback-settings]")?.scrollIntoView({ block: "center" })
  }, [snap])
  useEffect(() => { if (focus) focusNamed(focus, scopes.current.get(scopeKey.current) ?? null) }, [focus, snap])
  if (!snap && !err) return null
  const apply = (nextProviders: string[] | null, role: string | null, list: string[] | null, announce: string, focusTo: string, scope: string) => {
    scopeKey.current = scope
    const current = snapRef.current
    if (!current) return
    const previous = current, mine = ++genRef.current
    const roles = current.roles.map((row) => row.name === role ? { ...row, providers: list } : row)
    const optimistic: FallbackSnapshot = { ...current, providers: nextProviders ?? current.providers, roles }
    adopt(optimistic); setLive(""); setTimeout(() => setLive(announce), 30); setFocus(focusTo)
    const changes = role ? [{ key: `roles.${role}.providers`, value: list }] : [{ key: "providers", value: nextProviders }]
    const task = queueRef.current.catch(() => undefined).then(() => saveFallback(client, snapRef.current ?? optimistic, changes))
    queueRef.current = task.then((saved) => {
      const latest = snapRef.current
      adopt(genRef.current === mine || !latest ? saved : { ...latest, version: saved.version, path: saved.path, versions: saved.versions })
      setErr("")
    }).catch((error: Error & { code?: string }) => {
      if (genRef.current === mine) adopt(previous)
      setErr(error.code === "settings_stale" ? "Config changed. Reload" : error.message)
    })
  }
  const yamlRoles: Record<string, string[]> = {}
  for (const role of snap?.roles ?? []) if (role.providers) yamlRoles[role.name] = role.providers
  const warn = (role: FallbackRole) => (model: string) => {
    if (!role.independentOf || !snap) return ""
    const otherModel = effectiveRoleModel(role.independentOf, snap.roles, snap.overrides)
    return otherModel ? sameFamilyWarning(model, role.independentOf, otherModel, snap.familyRules) : ""
  }
  return (
    <section className="card fb" data-fallback-settings="" aria-labelledby="fallback-heading">
      <div className="vh" aria-live="polite">{live}</div>
      <div className="fb-head"><h2 id="fallback-heading">Fallback models</h2><span className="pill pill-neutral">Applies to the next session</span></div>
      <p className="fb-why">A stop on <code>quota</code>, <code>auth</code>, <code>provider_error</code>, or <code>model_unavailable</code> pauses that provider and retries the next model. Other stops suspend the role.</p>
      {err ? <p className="fb-hint err">{err} {err.includes("Reload") ? <button type="button" className="linkish" onClick={() => { setErr(""); void loadFallback(client).then(adopt) }}>Reload</button> : null}</p> : null}
      {snap ? (
        <>
          <h3>Default chain <span>· all roles without their own</span></h3>
          <FallbackChain label="Default fallback chain" models={snap.providers} catalog={snap.catalog} lead="Each role's own model · from .opencode/agents/<role>.md" families={snap.familyRules} bind={(el) => { if (el) scopes.current.set("default", el); else scopes.current.delete("default") }} onChange={(next, announce, focusTo) => apply(next, null, null, announce, focusTo, "default")} />
          <h3>Per-role chains</h3>
          <ul className="fb-roles">
            {snap.roles.map((role) => {
              const expanded = open === role.name
              const summary = role.providers ? `Own chain · ${role.providers.length}` : snap.providers.length ? "Uses default chain" : "Uses default chain (empty)"
              return (
                <li className="fb-role" key={role.name} data-fallback-role={role.name}>
                  <button type="button" id={roleDisclosureId(role.name)} aria-expanded={expanded ? "true" : "false"} aria-controls={`fallback-role-${role.name}`} onClick={() => setOpen(expanded ? "" : role.name)}>
                    <b>{role.name}</b>
                    <span className="m" title={role.model}>{shortModel(role.model) || "no model"}</span>
                    <span className="meta">{summary}</span>
                    <span className="chev" aria-hidden="true">{expanded ? "▾" : "▸"}</span>
                  </button>
                  {expanded ? (
                    <div className="fb-body" id={`fallback-role-${role.name}`}>
                      {role.independentOf ? <div className="fb-note"><p>{role.name} checks {role.independentOf}&apos;s work (<code>independent_of: {role.independentOf}</code>), so it needs a different family than the one that built the card. Fallbacks in the same family are skipped for those cards.</p></div> : null}
                      {role.providers ? (
                        <>
                          <FallbackChain label={`${role.name} fallback chain`} models={role.providers} catalog={snap.catalog} lead={`${shortModel(role.model) || role.name} · ${role.name}'s own model`} warnOf={warn(role)} families={snap.familyRules} fieldId={roleAddFieldId(role.name)} bind={(el) => { if (el) scopes.current.set(role.name, el); else scopes.current.delete(role.name) }} onChange={(next, announce, focusTo) => apply(null, role.name, next, announce, focusTo, role.name)} />
                          <div><button type="button" className="linkish" onClick={() => apply(null, role.name, null, `${role.name} uses the default chain.`, roleDisclosureId(role.name), role.name)}>Use default chain</button> <span className="fb-saved">· removes <code>roles.{role.name}.providers</code></span></div>
                        </>
                      ) : (
                        <>
                          <p className="meta">{snap.providers.length ? `Falls back to ${snap.providers.map(shortModel).join(" → ")}.` : "Nothing to fall back to yet."}</p>
                          <div><button type="button" className="btn btn-secondary" onClick={() => apply(null, role.name, snap.providers.slice(), `${role.name} now has its own chain.`, roleAddFieldId(role.name), role.name)}>Use own chain</button> <span className="fb-saved">starts as a copy of the default chain</span></div>
                        </>
                      )}
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
          <details className="fb-yaml"><summary>.board/config.yaml</summary><pre data-fallback-yaml="">{fallbackYamlPreview({ providers: snap.providers, roles: yamlRoles })}</pre></details>
        </>
      ) : null}
    </section>
  )
}
