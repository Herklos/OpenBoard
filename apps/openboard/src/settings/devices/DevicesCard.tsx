import { useState } from "react"
import { Text, View } from "react-native"
import { Button, ErrorState, Pill, SettingsSection, SkeletonList, Switch } from "../../components/ui"
import { useTheme } from "../../theme"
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
  const { theme } = useTheme()
  const c = theme.colors, g = theme.space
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
  const muted = { color: c.ink2, fontSize: theme.typography.meta.fontSize }

  return (
    <div data-testid="settings-devices">
      <SettingsSection
        title="Devices"
        description={data.access.mode === "manage" ? "On this board only · not in the repo" : undefined}
      >
        {data.access.mode === "manage" ? (
          <View style={{ alignItems: "flex-start" }}>
            <Button size="sm" testID="pair-device-btn" onPress={() => setPairOpen(true)}>Pair a device</Button>
          </View>
        ) : null}

        {data.error ? <ErrorState message={data.error} onRetry={data.refresh} /> : null}
        {statusMsg ? <Text accessibilityLiveRegion="polite" style={muted}>{statusMsg}</Text> : null}

        {data.loading ? <SkeletonList rows={2} /> : null}

        {!data.loading && data.access.mode === "remote" ? (
          <View testID="devices-remote-note" style={{ gap: g[2] }}>
            <Text style={muted}>{data.access.reason}</Text>
            {!data.canDisconnect ? null : data.disconnected ? (
              <Text style={muted}>Disconnected. Pair again to reconnect this device.</Text>
            ) : confirmDisconnect ? (
              <View style={{ flexDirection: "row", gap: g[2], flexWrap: "wrap", alignItems: "center" }}>
                <Text style={muted}>Revoke this device&apos;s access?</Text>
                <Button size="sm" disabled={data.disconnecting} testID="device-self-revoke-confirm" onPress={() => { void handleDisconnect() }}>
                  {data.disconnecting ? "Disconnecting…" : "Confirm disconnect"}
                </Button>
                <Button size="sm" variant="secondary" disabled={data.disconnecting} onPress={() => setConfirmDisconnect(false)}>Cancel</Button>
              </View>
            ) : (
              <View style={{ alignItems: "flex-start" }}>
                <Button size="sm" variant="secondary" testID="device-self-revoke-btn" onPress={() => setConfirmDisconnect(true)}>Disconnect this device</Button>
              </View>
            )}
          </View>
        ) : null}

        {!data.loading && data.access.mode === "unavailable" ? (
          <Text testID="devices-unavailable-note" style={muted}>{data.access.reason}</Text>
        ) : null}

        {!data.loading && data.access.mode === "manage" ? (
          <View style={{ gap: g[3] }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: g[3], flexWrap: "wrap" }}>
              <View style={{ flex: 1, minWidth: 180, gap: 2 }}>
                <Text style={{ color: c.ink, fontSize: theme.typography.body.fontSize, fontWeight: "600" }}>Allow decisions over plain HTTP</Text>
                <Text style={muted}>
                  {httpDecisionsOn
                    ? "Paired devices over plain HTTP can approve, decline, and answer."
                    : "Off: paired devices over plain HTTP are read-only."}
                </Text>
              </View>
              {writeMode ? (
                <Switch
                  checked={httpDecisionsOn}
                  disabled={saving}
                  accessibilityLabel="Allow decisions over plain HTTP"
                  testID="devices-http-decisions-toggle"
                  onChange={(next) => onSave("remote.allow_http_decisions", next, next ? "Plain HTTP decisions turned on" : "Plain HTTP decisions turned off")}
                />
              ) : (
                <Pill tone="neutral">{httpDecisionsOn ? "On" : "Off"}</Pill>
              )}
            </View>

            <View testID="devices-list" style={{ gap: g[2] }}>
              <Text style={{ color: c.ink, fontSize: theme.typography.row.fontSize, fontWeight: "600" }}>
                {`Paired devices (${data.active.length})`}
              </Text>
              {data.active.length === 0 ? (
                <Text style={muted}>No paired devices yet.</Text>
              ) : (
                data.active.map((device) => {
                  const confirming = confirmRevokeId === device.id
                  const busy = data.revokingId === device.id
                  return (
                    <View
                      key={device.id}
                      testID={`device-row-${device.id}`}
                      style={{
                        flexDirection: "row",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: g[2],
                        flexWrap: "wrap",
                        paddingTop: g[2],
                        borderTopWidth: 1,
                        borderTopColor: c.border,
                      }}
                    >
                      <View style={{ minWidth: 0, flex: 1, gap: 2 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: g[2], flexWrap: "wrap" }}>
                          <Text style={{ color: c.ink, fontWeight: "600", flexShrink: 1 }}>{device.name}</Text>
                          <Pill tone="neutral">{accessLabel(device.access)}</Pill>
                        </View>
                        <Text style={muted}>
                          {[
                            device.platform,
                            device.origin || null,
                            `Paired ${formatDeviceDate(device.created_at)}`,
                            `Last seen ${formatDeviceDate(device.last_seen_at)}`,
                          ].filter(Boolean).join(" · ")}
                        </Text>
                      </View>
                      <View style={{ flexDirection: "row", gap: g[2], alignItems: "center", flexShrink: 0 }}>
                        {confirming ? (
                          <>
                            <Button size="sm" variant="danger" disabled={busy} testID={`device-revoke-confirm-${device.id}`} onPress={() => { void handleRevoke(device.id, device.name) }}>
                              {busy ? "Revoking…" : "Confirm revoke"}
                            </Button>
                            <Button size="sm" variant="secondary" disabled={busy} onPress={() => setConfirmRevokeId(null)}>Cancel</Button>
                          </>
                        ) : (
                          <Button size="sm" variant="ghost" disabled={busy} testID={`device-revoke-${device.id}`} onPress={() => setConfirmRevokeId(device.id)}>Revoke</Button>
                        )}
                      </View>
                    </View>
                  )
                })
              )}
            </View>

            {data.ended.length > 0 ? (
              <details data-testid="devices-ended-list">
                <summary style={{ cursor: "pointer", color: c.ink2, fontSize: theme.typography.meta.fontSize }}>Ended ({data.ended.length})</summary>
                <div style={{ display: "grid", gap: 6, marginTop: 6 }}>
                  {data.ended.map((device) => (
                    <div key={device.id} style={{ color: c.ink2, fontSize: theme.typography.meta.fontSize, overflowWrap: "anywhere" }}>
                      <strong>{device.name}</strong> ({device.platform}) · {accessLabel(device.access)} ·{" "}
                      {device.status === "expired" || device.expired_at
                        ? `Expired ${formatDeviceDate(device.expired_at)}`
                        : `Revoked ${formatDeviceDate(device.revoked_at)}`}
                    </div>
                  ))}
                </div>
              </details>
            ) : null}
          </View>
        ) : null}
      </SettingsSection>

      <PairDeviceDialog open={pairOpen} onClose={() => setPairOpen(false)} onChanged={data.refresh} />
    </div>
  )
}
