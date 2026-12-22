import { useCallback, useEffect, useRef, useState } from "react"
import { ApiError, type InstanceInfo, type PairedDevice } from "@openboard/api"
import { useInstances } from "../../instances/context"
import { aborted, errMsg } from "../../instances/recovery"
import { canManageDevices, splitDevices, type DevicesAccessMode } from "./model"

export type DevicesData = {
  access: DevicesAccessMode
  instance: InstanceInfo | null
  active: PairedDevice[]
  ended: PairedDevice[]
  loading: boolean
  error: string | null
  revokingId: string | null
  canDisconnect: boolean
  disconnecting: boolean
  disconnected: boolean
  refresh: () => void
  revokeDevice: (id: string) => Promise<boolean>
  disconnectSelf: () => Promise<boolean>
}

export function useDevicesData(settingsVersion?: string): DevicesData {
  const { active: instanceRef, client, token, booted } = useInstances()
  const isDeviceToken = token.startsWith("obd_")
  const [instance, setInstance] = useState<InstanceInfo | null>(null)
  const [devices, setDevices] = useState<PairedDevice[]>([])
  const [remoteBlocked, setRemoteBlocked] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [disconnecting, setDisconnecting] = useState(false)
  const [disconnected, setDisconnected] = useState(false)
  const loadRef = useRef<(() => Promise<void>) | null>(null)

  const refresh = useCallback(() => { void loadRef.current?.() }, [])

  useEffect(() => {
    if (!booted) return
    let live = true
    let reqId = 0
    let inFlight: AbortController | null = null

    const load = async () => {
      const id = ++reqId
      inFlight?.abort()
      const ctrl = new AbortController()
      inFlight = ctrl
      try {
        const info = await client.getInstance({ signal: ctrl.signal })
        if (!live || id !== reqId) return
        setInstance(info)
        const access = canManageDevices({ kind: instanceRef.kind, baseUrl: instanceRef.baseUrl, instance: info, isDeviceToken })
        if (access.mode !== "manage") {
          setDevices([])
          setRemoteBlocked(false)
          setError(null)
          setLoading(false)
          return
        }
        try {
          const list = await client.getDevices({ signal: ctrl.signal })
          if (!live || id !== reqId) return
          setDevices(list.devices)
          setRemoteBlocked(false)
          setError(null)
        } catch (reason) {
          if (!live || id !== reqId || aborted(reason)) return
          if (reason instanceof ApiError && (reason.kind === "forbidden" || reason.kind === "scope" || reason.kind === "unauthorized")) {
            setRemoteBlocked(true)
            setDevices([])
            setError(null)
          } else {
            setError(errMsg(reason))
          }
        }
        setLoading(false)
      } catch (reason) {
        if (!live || id !== reqId || aborted(reason)) return
        setError(errMsg(reason))
        setLoading(false)
      }
    }

    loadRef.current = load
    void load()
    return () => {
      live = false
      loadRef.current = null
      inFlight?.abort()
    }
  }, [client, booted, instanceRef.kind, instanceRef.baseUrl, isDeviceToken, settingsVersion])

  const revokeDevice = useCallback(async (id: string) => {
    setRevokingId(id)
    setError(null)
    try {
      const res = await client.postRevokeDevice(id)
      setDevices((prev) => prev.map((d) => (d.id === id ? res.device : d)))
      await loadRef.current?.()
      return true
    } catch (reason) {
      setError(errMsg(reason))
      return false
    } finally {
      setRevokingId(null)
    }
  }, [client])

  const disconnectSelf = useCallback(async () => {
    setDisconnecting(true)
    setError(null)
    try {
      await client.postRevokeSelf()
      setDisconnected(true)
      return true
    } catch (reason) {
      setError(errMsg(reason))
      return false
    } finally {
      setDisconnecting(false)
    }
  }, [client])

  const baseAccess = canManageDevices({ kind: instanceRef.kind, baseUrl: instanceRef.baseUrl, instance, isDeviceToken })
  const access: DevicesAccessMode = remoteBlocked
    ? { mode: "remote", reason: "Devices can only be managed from a browser on this board's computer (localhost)." }
    : baseAccess
  const { active, ended } = splitDevices(devices)

  return {
    access,
    instance,
    active,
    ended,
    loading,
    error,
    revokingId,
    canDisconnect: isDeviceToken,
    disconnecting,
    disconnected,
    refresh,
    revokeDevice,
    disconnectSelf,
  }
}
