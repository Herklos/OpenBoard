import { useState } from "react"
import { accessLabel, formatDeviceDate } from "./model"
import { PairDeviceDialog } from "./PairDeviceDialog"
import { useDevicesData } from "./use-devices-data"

type DevicesCardProps = {
  writeMode: boolean
  saving: boolean
  settingsVersion?: string
  onSave: (key: string, value: unknown, okMsg?: string) => void
}

export function DevicesCard({ writeMode, saving, settingsVersion, onSave }: DevicesCardProps) {
  const data = useDevicesData(settingsVersion)
  const [pairOpen, setPairOpen] = useState(false)
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const [statusMsg, setStatusMsg] = useState("")

  const handleRevoke = async (id: string, name: string) => {
    const ok = await data.revokeDevice(id)
    if (ok) {
      setConfirmRevokeId(null)
      setStatusMsg(`Revoked ${name}.`)
    }
  }

  const handleDisconnect = async () => {
    const ok = await data.disconnectSelf()
    if (ok) {
      setConfirmDisconnect(false)
      setStatusMsg("This device has been disconnected from the board.")
    }
  }

  const httpDecisionsOn = data.instance?.capabilities.http_decisions === true

  return (
    <div className="card" data-testid="settings-devices">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
        <div>
          <h2 style={{ margin: 0 }}>Devices</h2>
          {data.access.mode === "manage" ? <p className="meta" style={{ margin: "2px 0 0" }}>On this board only · not in the repo</p> : null}
        </div>
        {data.access.mode === "manage" ? (
          <button
            type="button"
            className="btn btn-accent"
            onClick={() => setPairOpen(true)}
            data-testid="pair-device-btn"
          >
            Pair a device
          </button>
        ) : null}
      </div>

      {data.error ? <p role="alert">{data.error}</p> : null}
      {statusMsg ? <p className="meta" role="status">{statusMsg}</p> : null}

      {data.loading ? <p className="meta">Loading devices…</p> : null}

      {!data.loading && data.access.mode === "remote" ? (
        <div style={{ display: "grid", gap: "8px" }} data-testid="devices-remote-note">
          <p className="meta">{data.access.reason}</p>
          {!data.canDisconnect ? null : data.disconnected ? (
            <p className="meta" role="status">Disconnected. Pair again to reconnect this device.</p>
          ) : confirmDisconnect ? (
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
              <span className="meta">Revoke this device&apos;s access?</span>
              <button
                type="button"
                className="btn btn-accent"
                disabled={data.disconnecting}
                onClick={() => { void handleDisconnect() }}
                data-testid="device-self-revoke-confirm"
              >
                {data.disconnecting ? "Disconnecting…" : "Confirm disconnect"}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={data.disconnecting}
                onClick={() => setConfirmDisconnect(false)}
              >
                Cancel
              </button>
            </div>
          ) : (
            <div>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setConfirmDisconnect(true)}
                data-testid="device-self-revoke-btn"
              >
                Disconnect this device
              </button>
            </div>
          )}
        </div>
      ) : null}

      {!data.loading && data.access.mode === "unavailable" ? (
        <p className="meta" data-testid="devices-unavailable-note">{data.access.reason}</p>
      ) : null}

      {!data.loading && data.access.mode === "manage" ? (
        <div style={{ display: "grid", gap: "12px" }}>
          <div className="field" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <div>
              <span className="label">Allow decisions over plain HTTP</span>
              <p className="meta" style={{ margin: "2px 0 0" }}>
                {httpDecisionsOn
                  ? "Paired devices over plain HTTP can approve, decline, and answer."
                  : "Off: paired devices over plain HTTP are read-only."}
              </p>
            </div>
            {writeMode ? (
              <button
                type="button"
                aria-pressed={httpDecisionsOn}
                className={httpDecisionsOn ? "pill pill-accent" : "pill pill-neutral"}
                disabled={saving}
                onClick={() => onSave("remote.allow_http_decisions", !httpDecisionsOn, httpDecisionsOn ? "Plain HTTP decisions turned off" : "Plain HTTP decisions turned on")}
                data-testid="devices-http-decisions-toggle"
              >
                {httpDecisionsOn ? "On" : "Off"}
              </button>
            ) : (
              <span className="pill pill-neutral">{httpDecisionsOn ? "On" : "Off"}</span>
            )}
          </div>

          <div data-testid="devices-list" style={{ display: "grid", gap: "8px" }}>
            <h3 style={{ margin: "4px 0 0", fontSize: "14px" }}>Paired devices ({data.active.length})</h3>
            {data.active.length === 0 ? (
              <p className="meta">No paired devices yet.</p>
            ) : (
              data.active.map((device) => {
                const confirming = confirmRevokeId === device.id
                const busy = data.revokingId === device.id
                return (
                  <div
                    key={device.id}
                    data-testid={`device-row-${device.id}`}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: "8px",
                      flexWrap: "wrap",
                      padding: "8px 0",
                      borderTop: "1px solid var(--line, rgba(128,128,128,0.2))",
                    }}
                  >
                    <div style={{ minWidth: 0, flex: "1 1 180px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                        <strong style={{ overflowWrap: "anywhere" }}>{device.name}</strong>
                        <span className="pill pill-neutral">{accessLabel(device.access)}</span>
                      </div>
                      <p className="meta" style={{ margin: "2px 0 0", overflowWrap: "anywhere" }}>
                        {device.platform}
                        {device.origin ? ` · ${device.origin}` : ""}
                        {` · Paired ${formatDeviceDate(device.created_at)}`}
                        {` · Last seen ${formatDeviceDate(device.last_seen_at)}`}
                      </p>
                    </div>
                    <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
                      {confirming ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-accent"
                            disabled={busy}
                            onClick={() => { void handleRevoke(device.id, device.name) }}
                            data-testid={`device-revoke-confirm-${device.id}`}
                          >
                            {busy ? "Revoking…" : "Confirm revoke"}
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            disabled={busy}
                            onClick={() => setConfirmRevokeId(null)}
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          disabled={busy}
                          onClick={() => setConfirmRevokeId(device.id)}
                          data-testid={`device-revoke-${device.id}`}
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  </div>
                )
              })
            )}
          </div>

          {data.ended.length > 0 ? (
            <details data-testid="devices-ended-list">
              <summary className="meta" style={{ cursor: "pointer" }}>Ended ({data.ended.length})</summary>
              <div style={{ display: "grid", gap: "6px", marginTop: "6px" }}>
                {data.ended.map((device) => (
                  <div key={device.id} className="meta" style={{ overflowWrap: "anywhere" }}>
                    <strong>{device.name}</strong> ({device.platform}) · {accessLabel(device.access)} ·{" "}
                    {device.status === "expired" || device.expired_at
                      ? `Expired ${formatDeviceDate(device.expired_at)}`
                      : `Revoked ${formatDeviceDate(device.revoked_at)}`}
                  </div>
                ))}
              </div>
            </details>
          ) : null}
        </div>
      ) : null}

      <PairDeviceDialog
        open={pairOpen}
        onClose={() => setPairOpen(false)}
        onChanged={data.refresh}
      />
    </div>
  )
}
