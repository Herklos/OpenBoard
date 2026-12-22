import { useState } from "react"
import { ApiError, createApiClient } from "@openboard/api"
import { Dialog } from "../components/ui"
import { useTheme } from "../theme"
import { useInstances } from "./context"
import { CODE_LENGTH, PAIR_ERROR, formatCode, parsePairLink, showFingerprint, type PairError, type PairLink, type PairStep } from "./pairing"
import { tagForName } from "./store"

function mapPairError(error: unknown): PairError {
  if (error instanceof ApiError) {
    const msg = error.message.toLowerCase()
    if (error.status === 429 || msg.includes("rate_limited")) return "locked"
    if (msg.includes("expired")) return "expired"
    if (msg.includes("used")) return "used"
    if (msg.includes("tls_required") || msg.includes("host")) return "host_not_allowed"
    if (error.status === 400 || error.status === 401 || error.status === 404) return "invalid"
  }
  return "unreachable"
}

function baseUrlFor(host: string): { baseUrl: string; https: boolean } {
  const clean = host.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "")
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(clean)
  return { baseUrl: `${local ? "http" : "https"}://${clean}`, https: !local }
}

export function AddInstanceDialog() {
  const { theme } = useTheme()
  const { colors, space } = theme
  const { addOpen, setAddOpen, addInstance } = useInstances()
  const [linkInput, setLinkInput] = useState("")
  const [hostInput, setHostInput] = useState("")
  const [codeInput, setCodeInput] = useState("")
  const [step, setStep] = useState<PairStep>({ at: "enter" })

  const reset = () => {
    setStep({ at: "enter" })
    setLinkInput("")
    setHostInput("")
    setCodeInput("")
  }
  const close = () => { reset(); setAddOpen(false) }

  const onCheck = async () => {
    let link: PairLink | null = null
    if (linkInput.trim()) {
      link = parsePairLink(linkInput)
      if (!link) { setStep({ at: "enter", error: "not_a_link" }); return }
    } else {
      const host = hostInput.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "")
      const code = formatCode(codeInput).replace("-", "")
      if (!host || code.length !== CODE_LENGTH) { setStep({ at: "enter", error: "invalid" }); return }
      link = { host, code, fingerprint: "" }
    }
    setStep({ at: "checking", link })
    const { baseUrl, https } = baseUrlFor(link.host)
    try {
      const info = await createApiClient({ baseUrl }).getInstance()
      const remoteFp = (info.fingerprint || "").replace(/[^0-9a-f]/gi, "").toUpperCase()
      if (link.fingerprint && remoteFp && !remoteFp.startsWith(link.fingerprint.slice(0, 16))) {
        setStep({ at: "enter", error: "fingerprint_mismatch" })
        return
      }
      setStep({
        at: "fingerprint",
        link: { ...link, fingerprint: remoteFp || link.fingerprint },
        board: info.name || link.host,
        https,
        scope: info.capabilities?.decide ? "decide" : "read",
        version: info.version,
      })
    } catch (error) {
      setStep({ at: "enter", error: mapPairError(error) })
    }
  }

  const onPair = async () => {
    if (step.at !== "fingerprint") return
    const { link, board, https, scope, version } = step
    setStep({ at: "pairing", link, board })
    const { baseUrl } = baseUrlFor(link.host)
    try {
      const origin = typeof window !== "undefined" ? window.location.origin : undefined
      const result = await createApiClient({ baseUrl }).pairExchange({
        code: link.code,
        device_name: "OpenBoard Web",
        platform: "web",
        ...(origin ? { origin } : {}),
      })
      const name = result.instance?.name || board
      addInstance({
        id: result.instance?.id || link.host,
        name,
        tag: tagForName(name),
        kind: "remote",
        baseUrl,
        host: link.host,
        https,
        scope: result.device?.access === "read" ? "read" : scope,
        allowHttpDecisions: false,
        version: version || "",
        fingerprint: result.instance?.fingerprint || link.fingerprint,
        misses: 0,
      }, result.token)
      setStep({ at: "paired", board: name })
    } catch (error) {
      setStep({ at: "enter", error: mapPairError(error) })
    }
  }

  const err = step.at === "enter" && step.error ? PAIR_ERROR[step.error] : null

  return (
    <Dialog open={addOpen} onClose={close} title="Add instance" testID="add-instance-dialog">
      {step.at === "enter" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: space[3] }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13, color: colors.ink2 }}>
            Paste pairing link
            <input
              type="text"
              data-testid="pair-link-input"
              placeholder="openboard://pair?h=…&c=…&fp=…"
              value={linkInput}
              onChange={(e) => setLinkInput(e.target.value)}
              style={{ padding: "8px 10px", borderRadius: 8, border: `1px solid ${colors.border}`, background: colors.surface2, color: colors.ink }}
            />
          </label>
          <div style={{ fontSize: 12, color: colors.ink3, textAlign: "center" }}>or enter host and 8-character code</div>
          <div style={{ display: "flex", gap: space[2] }}>
            <input
              type="text"
              data-testid="pair-host-input"
              placeholder="mac.tail.ts.net:3000"
              value={hostInput}
              onChange={(e) => setHostInput(e.target.value)}
              style={{ flex: 1, padding: "8px 10px", borderRadius: 8, border: `1px solid ${colors.border}`, background: colors.surface2, color: colors.ink }}
            />
            <input
              type="text"
              data-testid="pair-code-input"
              placeholder="7KQM-4F2X"
              value={codeInput}
              onChange={(e) => setCodeInput(formatCode(e.target.value))}
              style={{ width: 130, padding: "8px 10px", borderRadius: 8, border: `1px solid ${colors.border}`, background: colors.surface2, color: colors.ink, fontFamily: "monospace" }}
            />
          </div>
          {err ? <p role="alert" data-testid="pair-error" style={{ margin: 0, color: colors.danger, fontSize: 13 }}>{err.copy}</p> : null}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: space[2] }}>
            <button type="button" className="btn btn-ghost" onClick={close}>Cancel</button>
            <button type="button" className="btn btn-primary" data-testid="pair-continue" onClick={() => { void onCheck() }}>Continue</button>
          </div>
        </div>
      ) : null}
      {step.at === "checking" || step.at === "pairing" ? (
        <p style={{ margin: 0, color: colors.ink2 }}>{step.at === "checking" ? `Checking ${step.link.host}…` : `Pairing with ${step.board}…`}</p>
      ) : null}
      {step.at === "fingerprint" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: space[3] }}>
          <p style={{ margin: 0, color: colors.ink }}>Confirm fingerprint for <strong>{step.board}</strong> ({step.link.host}):</p>
          <p data-testid="pair-fingerprint" style={{ margin: 0, fontFamily: "monospace", fontSize: 16, fontWeight: 700, letterSpacing: 1, color: colors.accent }}>
            {showFingerprint(step.link.fingerprint) || "Unavailable"}
          </p>
          {!step.https ? <p style={{ margin: 0, fontSize: 12, color: colors.warn }}>Plain HTTP connection: decisions will be read-only unless enabled on the board.</p> : null}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: space[2] }}>
            <button type="button" className="btn btn-ghost" onClick={() => setStep({ at: "enter" })}>Back</button>
            <button type="button" className="btn btn-primary" data-testid="pair-confirm" onClick={() => { void onPair() }}>Confirm & pair</button>
          </div>
        </div>
      ) : null}
      {step.at === "paired" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: space[3] }}>
          <p data-testid="pair-success" style={{ margin: 0, color: colors.ok }}>Paired with <strong>{step.board}</strong>.</p>
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button type="button" className="btn btn-primary" onClick={close}>Done</button>
          </div>
        </div>
      ) : null}
    </Dialog>
  )
}
