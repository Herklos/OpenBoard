import { useState } from "react"
import { createApiClient } from "@openboard/api"
import { Dialog } from "../components/ui"
import { useTheme } from "../theme"
import { useInstances } from "./context"
import { executePairFlow } from "./pair-flow"
import {
  CODE_LENGTH,
  PAIR_ERROR,
  baseUrlForHost,
  formatCode,
  isValidPairHost,
  parsePairLink,
  showFingerprint,
  type PairLink,
  type PairStep,
} from "./pairing"
import { tagForName } from "./store"

export function AddInstanceDialog() {
  const { theme } = useTheme()
  const { colors, space } = theme
  const { addOpen, setAddOpen, addInstance } = useInstances()
  const [linkInput, setLinkInput] = useState("")
  const [hostInput, setHostInput] = useState("")
  const [codeInput, setCodeInput] = useState("")
  const [step, setStep] = useState<PairStep>({ at: "enter" })

  const revokePending = () => {
    if (step.at === "fingerprint" && step.pendingToken) {
      const { baseUrl } = baseUrlForHost(step.link.host)
      void createApiClient({ baseUrl, token: step.pendingToken }).revokeSelf().catch(() => {})
    }
  }
  const reset = () => {
    revokePending()
    setStep({ at: "enter" })
    setLinkInput("")
    setHostInput("")
    setCodeInput("")
  }
  const close = () => { reset(); setAddOpen(false) }

  const onContinue = async () => {
    const browserOrigin = typeof window !== "undefined" ? window.location.origin : undefined
    if (linkInput.trim()) {
      const link = parsePairLink(linkInput)
      if (!link) { setStep({ at: "enter", error: "not_a_link" }); return }
      const { baseUrl, https } = baseUrlForHost(link.host)
      if (browserOrigin && browserOrigin !== baseUrl) {
        setStep({ at: "enter", error: "cross_origin" })
        return
      }
      setStep({ at: "fingerprint", link, board: link.host, https, scope: "decide" })
      return
    }
    const host = hostInput.trim()
    const code = formatCode(codeInput).replace("-", "")
    if (!isValidPairHost(host) || code.length !== CODE_LENGTH) {
      setStep({ at: "enter", error: "invalid" })
      return
    }
    const link: PairLink = { host, code, fingerprint: "" }
    setStep({ at: "pairing", link, board: host })
    const res = await executePairFlow(link, { platform: "web", deviceName: "OpenBoard Web", browserOrigin })
    if (!res.ok) { setStep({ at: "enter", error: res.error }); return }
    setStep({
      at: "fingerprint",
      link: { ...link, fingerprint: res.meta.fingerprint ?? "" },
      board: res.meta.name,
      https: res.meta.https,
      scope: res.meta.scope,
      pendingToken: res.token,
      instanceId: res.meta.id,
    })
  }

  const onConfirm = async () => {
    if (step.at !== "fingerprint") return
    const { link, board, https, scope, pendingToken, instanceId } = step
    if (pendingToken) {
      const { baseUrl } = baseUrlForHost(link.host)
      addInstance({
        id: instanceId || link.host,
        name: board,
        tag: tagForName(board),
        kind: "remote",
        baseUrl,
        host: link.host,
        https,
        scope,
        allowHttpDecisions: false,
        version: "",
        fingerprint: link.fingerprint,
        misses: 0,
      }, pendingToken)
      setStep({ at: "paired", board })
      return
    }
    const browserOrigin = typeof window !== "undefined" ? window.location.origin : undefined
    setStep({ at: "pairing", link, board })
    const res = await executePairFlow(link, { platform: "web", deviceName: "OpenBoard Web", browserOrigin })
    if (!res.ok) { setStep({ at: "enter", error: res.error }); return }
    addInstance(res.meta, res.token)
    setStep({ at: "paired", board: res.meta.name })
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
            <button type="button" className="btn btn-primary" data-testid="pair-continue" onClick={() => { void onContinue() }}>Continue</button>
          </div>
        </div>
      ) : null}
      {step.at === "pairing" ? (
        <p style={{ margin: 0, color: colors.ink2 }}>{`Pairing with ${step.board}…`}</p>
      ) : null}
      {step.at === "fingerprint" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: space[3] }}>
          <p style={{ margin: 0, color: colors.ink }}>Confirm fingerprint for <strong>{step.board}</strong> ({step.link.host}):</p>
          <p data-testid="pair-fingerprint" style={{ margin: 0, fontFamily: "monospace", fontSize: 16, fontWeight: 700, letterSpacing: 1, color: colors.accent }}>
            {showFingerprint(step.link.fingerprint) || "Unavailable"}
          </p>
          {!step.https ? <p style={{ margin: 0, fontSize: 12, color: colors.warn }}>Plain HTTP connection: decisions will be read-only unless enabled on the board.</p> : null}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: space[2] }}>
            <button type="button" className="btn btn-ghost" onClick={() => { revokePending(); setStep({ at: "enter" }) }}>Back</button>
            <button type="button" className="btn btn-primary" data-testid="pair-confirm" onClick={() => { void onConfirm() }}>Confirm & pair</button>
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
