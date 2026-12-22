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
  } catch { /* fallback below */ }
  try {
    const area = document.createElement("textarea")
    area.value = text
    area.setAttribute("readonly", "")
    area.style.position = "fixed"
    area.style.opacity = "0"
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
      const msg = reason instanceof Error ? reason.message : ""
      if (msg.includes("address_required")) setNeedAddress(true)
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

  const countdown = useMemo(
    () => (session ? formatCountdown(session.expires_at, nowMs) : null),
    [session, nowMs],
  )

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
    if (activeId) {
      void client.postPairCancel({ session_id: activeId }).catch(() => {})
    }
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
      <div style={{ display: "grid", gap: "12px", maxWidth: "100%" }}>
        <p className="meta">Scan with the OpenBoard app, or copy the pairing code or link.</p>

        <div className="field">
          <span className="label" id="pair-scope-label">Access</span>
          <div role="group" aria-labelledby="pair-scope-label" style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
            <button
              type="button"
              aria-pressed={scope === "read"}
              className={scope === "read" ? "pill pill-accent" : "pill pill-neutral"}
              disabled={loading}
              onClick={() => pickScope("read")}
              data-testid="pair-scope-read"
            >
              Read only
            </button>
            <button
              type="button"
              aria-pressed={scope === "decide"}
              className={scope === "decide" ? "pill pill-accent" : "pill pill-neutral"}
              disabled={loading}
              onClick={() => pickScope("decide")}
              data-testid="pair-scope-decide"
            >
              Read and decide
            </button>
          </div>
          <p className="meta">
            {scope === "decide"
              ? "Can read, approve, decline, and answer questions. Cannot change settings or create cards."
              : "Can read boards and activity only. Cannot approve, decline, or change settings."}
          </p>
        </div>

        {needAddress ? (
          <div className="field">
            <label htmlFor="pair-address-input" className="label">Board address</label>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <input
                id="pair-address-input"
                type="text"
                value={address}
                placeholder="mac-mini.tailnet.ts.net"
                onChange={(e) => setAddress(e.currentTarget.value)}
                style={{ flex: "1 1 180px", minWidth: 0 }}
              />
              <button
                type="button"
                className="btn btn-accent"
                disabled={loading || !address.trim()}
                onClick={() => { void startSession(scope, address) }}
              >
                Generate code
              </button>
            </div>
          </div>
        ) : null}

        {error ? <p role="alert" style={{ margin: 0 }}>{error}</p> : null}
        {loading ? <p className="meta" role="status">Generating pairing code…</p> : null}
        {!session && error && !needAddress && !loading ? (
          <button type="button" className="btn btn-ghost" onClick={() => { void startSession(scope, address) }} data-testid="pair-regenerate">
            New code
          </button>
        ) : null}

        {session ? (
          <div style={{ display: "grid", gap: "10px", justifyItems: "center" }} data-testid="pair-session-active">
            {qr ? (
              <div style={{ background: "#ffffff", padding: "8px", borderRadius: "8px", lineHeight: 0 }}>
                <svg
                  role="img"
                  aria-label="Pairing QR code"
                  viewBox={`0 0 ${qr.viewSize} ${qr.viewSize}`}
                  width="180"
                  height="180"
                  style={{ display: "block", maxWidth: "100%", height: "auto" }}
                >
                  <rect width={qr.viewSize} height={qr.viewSize} fill="#ffffff" />
                  <path d={qr.path} fill="#111111" />
                </svg>
              </div>
            ) : null}

            <div style={{ textAlign: "center", width: "100%" }}>
              <p
                data-testid="pair-code-value"
                style={{ fontFamily: "monospace", fontSize: "24px", fontWeight: 700, letterSpacing: "0.08em", margin: "4px 0" }}
              >
                {session.code}
              </p>
              <p className="meta" data-testid="pair-countdown" role="status">
                {countdown?.expired ? "Code expired." : `Expires in ${countdown?.label ?? "2:00"} · works once`}
              </p>
              <p className="meta" style={{ margin: "2px 0 0" }}>
                Fingerprint: <code data-testid="pair-fingerprint">{formatFingerprint(session.fingerprint)}</code>
              </p>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", justifyContent: "center" }}>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={countdown?.expired}
                onClick={() => { void handleCopy("code", session.code) }}
                data-testid="pair-copy-code"
              >
                {copied === "code" ? "Code copied" : "Copy code"}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={countdown?.expired}
                onClick={() => { void handleCopy("link", session.link) }}
                data-testid="pair-copy-link"
              >
                {copied === "link" ? "Link copied" : "Copy link"}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={loading}
                onClick={() => { void startSession(scope, address) }}
                data-testid="pair-regenerate"
              >
                New code
              </button>
            </div>

            <details style={{ width: "100%", maxWidth: "100%" }}>
              <summary className="meta" style={{ cursor: "pointer" }}>Pairing link</summary>
              <code
                data-testid="pair-link-value"
                style={{ display: "block", marginTop: "6px", fontSize: "12px", overflowWrap: "anywhere", wordBreak: "break-all" }}
              >
                {session.link}
              </code>
            </details>
          </div>
        ) : null}

        <div className="dialog-actions" style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
          <button type="button" className="btn btn-secondary" onClick={handleClose} data-testid="pair-cancel">
            {session ? "Cancel" : "Close"}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
