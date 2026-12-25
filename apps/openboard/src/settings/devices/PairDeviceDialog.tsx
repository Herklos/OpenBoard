import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { DeviceAccess, PairStartResult } from "@openboard/api"
import { Dialog } from "../../components/ui"
import { useInstances } from "../../instances/context"
import { formatCountdown, formatFingerprint, pairErrorMessage } from "./model"
import { encodeQr, qrToSvgPath } from "./qr"

type PairDeviceDialogProps = {
  open: boolean
  onClose: () => void
  onChanged: () => void
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch { /* fallback */ }
  try {
    const area = document.createElement("textarea")
    area.value = text
    area.setAttribute("readonly", "")
    area.style.cssText = "position:fixed;opacity:0"
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand("copy")
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

export function PairDeviceDialog({ open, onClose, onChanged }: PairDeviceDialogProps) {
  const { client } = useInstances()
  const [scope, setScope] = useState<DeviceAccess>("read")
  const [address, setAddress] = useState("")
  const [needAddress, setNeedAddress] = useState(false)
  const [session, setSession] = useState<PairStartResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [copied, setCopied] = useState<"" | "code" | "link">("")
  const [nowMs, setNowMs] = useState(() => Date.now())
  const liveSessionIdRef = useRef<string | null>(null)
  const reqIdRef = useRef(0)

  const startSession = useCallback(async (nextScope: DeviceAccess, nextAddress: string) => {
    const reqId = ++reqIdRef.current
    const prevId = liveSessionIdRef.current
    if (prevId) {
      liveSessionIdRef.current = null
      void client.postPairCancel({ session_id: prevId }).catch(() => {})
    }
    setLoading(true)
    setError("")
    setCopied("")
    setSession(null)
    try {
      const trimmed = nextAddress.trim()
      const res = await client.postPairStart(trimmed ? { access: nextScope, address: trimmed } : { access: nextScope })
      if (reqId !== reqIdRef.current) {
        void client.postPairCancel({ session_id: res.session_id }).catch(() => {})
        return
      }
      liveSessionIdRef.current = res.session_id
      setSession(res)
      setNeedAddress(false)
      setNowMs(Date.now())
    } catch (reason) {
      if (reqId !== reqIdRef.current) return
      if ((reason instanceof Error ? reason.message : "").includes("address_required")) setNeedAddress(true)
      setSession(null)
      setError(pairErrorMessage(reason))
    } finally {
      if (reqId === reqIdRef.current) setLoading(false)
    }
  }, [client])

  useEffect(() => {
    if (!open) return
    void startSession("read", "")
    setScope("read")
    setAddress("")
    return () => {
      reqIdRef.current++
      const activeId = liveSessionIdRef.current
      liveSessionIdRef.current = null
      if (activeId) void client.postPairCancel({ session_id: activeId }).catch(() => {})
      setSession(null)
      setError("")
      setCopied("")
      setNeedAddress(false)
    }
  }, [open, client, startSession])

  useEffect(() => {
    if (!open || !session) return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [open, session])

  const countdown = useMemo(() => (session ? formatCountdown(session.expires_at, nowMs) : null), [session, nowMs])
  const qr = useMemo(() => {
    if (!session) return null
    try {
      const matrix = encodeQr(session.link)
      return { viewSize: matrix.size + 8, path: qrToSvgPath(matrix, 4) }
    } catch {
      return null
    }
  }, [session])

  const handleClose = () => {
    const activeId = liveSessionIdRef.current
    liveSessionIdRef.current = null
    if (activeId) void client.postPairCancel({ session_id: activeId }).catch(() => {})
    onChanged()
    onClose()
  }

  const pickScope = (next: DeviceAccess) => {
    setScope(next)
    void startSession(next, address)
  }

  const handleCopy = async (kind: "code" | "link", text: string) => {
    if (await copyText(text)) {
      setCopied(kind)
      window.setTimeout(() => setCopied((cur) => (cur === kind ? "" : cur)), 2000)
    }
  }

  return (
    <Dialog open={open} onClose={handleClose} title="Pair a device" testID="pair-device-dialog">
      <div className="pair-grid">
        <p className="meta">Scan with the OpenBoard app, or copy the pairing code or link.</p>
        <div className="field">
          <span className="label" id="pair-scope-label">Access</span>
          <div role="group" aria-labelledby="pair-scope-label" className="pair-scopes">
            <button type="button" aria-pressed={scope === "read"} className={scope === "read" ? "pill pill-accent" : "pill pill-neutral"} disabled={loading} onClick={() => pickScope("read")} data-testid="pair-scope-read">Read only</button>
            <button type="button" aria-pressed={scope === "decide"} className={scope === "decide" ? "pill pill-accent" : "pill pill-neutral"} disabled={loading} onClick={() => pickScope("decide")} data-testid="pair-scope-decide">Read and decide</button>
          </div>
          <p className="meta">{scope === "decide" ? "Can read, approve, decline, and answer questions. Cannot change settings or create cards." : "Can read boards and activity only. Cannot approve, decline, or change settings."}</p>
        </div>
        {needAddress ? (
          <div className="field">
            <label htmlFor="pair-address-input" className="label">Board address</label>
            <div className="pair-address-row">
              <input id="pair-address-input" type="text" value={address} placeholder="mac-mini.tailnet.ts.net" onChange={(e) => setAddress(e.currentTarget.value)} />
              <button type="button" className="btn btn-accent" disabled={loading || !address.trim()} onClick={() => { void startSession(scope, address) }}>Generate code</button>
            </div>
          </div>
        ) : null}
        {error ? <p role="alert" style={{ margin: 0 }}>{error}</p> : null}
        {loading ? <p className="meta" role="status">Generating pairing code…</p> : null}
        {!session && error && !needAddress && !loading ? (
          <button type="button" className="btn btn-ghost" onClick={() => { void startSession(scope, address) }} data-testid="pair-regenerate">New code</button>
        ) : null}
        {session ? (
          <div className="pair-session" data-testid="pair-session-active">
            <div className="pair-hero">
              {qr ? (
                <div className="pair-qr">
                  <svg role="img" aria-label="Pairing QR code" viewBox={`0 0 ${qr.viewSize} ${qr.viewSize}`} width="132" height="132">
                    <rect width={qr.viewSize} height={qr.viewSize} fill="#ffffff" />
                    <path d={qr.path} fill="#111111" />
                  </svg>
                </div>
              ) : null}
              <div className="pair-code-col">
                <p data-testid="pair-code-value" className="pair-code">{session.code}</p>
                <p className="meta" data-testid="pair-countdown" role="status">{countdown?.expired ? "Code expired." : `Expires in ${countdown?.label ?? "2:00"} · works once`}</p>
                <p className="meta">Fingerprint: <code data-testid="pair-fingerprint">{formatFingerprint(session.fingerprint)}</code></p>
              </div>
            </div>
            <div className="field">
              <label className="label" htmlFor="pair-link-field">Pairing link</label>
              <div className="pair-link-row">
                <input id="pair-link-field" data-testid="pair-link-value" type="text" readOnly value={session.link} />
                <button type="button" className="btn btn-secondary" disabled={countdown?.expired} onClick={() => { void handleCopy("link", session.link) }} data-testid="pair-copy-link">{copied === "link" ? "Copied" : "Copy"}</button>
              </div>
            </div>
            <div className="dialog-actions pair-foot">
              <button type="button" className="btn btn-secondary" disabled={countdown?.expired} onClick={() => { void handleCopy("code", session.code) }} data-testid="pair-copy-code">{copied === "code" ? "Code copied" : "Copy code"}</button>
              <button type="button" className="btn btn-ghost" disabled={loading} onClick={() => { void startSession(scope, address) }} data-testid="pair-regenerate">New code</button>
            </div>
          </div>
        ) : null}
      </div>
    </Dialog>
  )
}
