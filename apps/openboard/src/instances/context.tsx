import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react"
import { ApiError, subscribeLive } from "@openboard/api"
import { bootWebSession, subscribeSessionToken, type WebBoot } from "../auth/hash-boot"
import { noteRecoveryToken, noteStreamReset, noteShellWrite, publishLive } from "./recovery"
import { createLocalClient, createLocalInstance, mapStatusFromError, type BoardInstance, type InstanceStatus } from "./store"

export type InstancesValue = {
  active: BoardInstance
  status: InstanceStatus
  client: ReturnType<typeof createLocalClient>
  token: string
  booted: boolean
  redirectPath: string | null
}

const InstancesContext = createContext<InstancesValue | null>(null)

const emptyBoot: WebBoot = { token: "", redirectPath: null }

export function InstanceProvider({ children }: { children: ReactNode }) {
  const [boot, setBoot] = useState<WebBoot>(emptyBoot)
  const [booted, setBooted] = useState(false)
  const [active, setActive] = useState<BoardInstance>(() => createLocalInstance(""))
  useLayoutEffect(() => {
    const next = bootWebSession()
    setBoot(next)
    setBooted(true)
    if (!next.token) setActive((prev) => ({ ...prev, status: "expired", error: undefined }))
  }, [])
  const client = useMemo(() => createLocalClient("", boot.token), [boot.token])

  useEffect(() => subscribeSessionToken((token) => {
    setBoot((prev) => prev.token === token ? prev : { ...prev, token })
    setActive((prev) => prev.status === "connected" ? prev : { ...prev, status: "connecting", error: undefined })
  }), [])

  useEffect(() => {
    noteRecoveryToken(boot.token)
    if (!boot.token) return
    const ctrl = new AbortController()
    let live = true
    let authFailed = false
    const apply = (status: InstanceStatus, error?: string) => {
      if (!live) return
      setActive((prev) => ({ ...prev, status, ...(error ? { error } : { error: undefined }) }))
    }
    const stopAuth = (error: unknown) => {
      if (!(error instanceof ApiError)) return false
      return error.status === 401 || error.status === 403 || error.kind === "unauthorized" || error.kind === "forbidden" || error.kind === "expired" || error.kind === "revoked"
    }
    client
      .getHealth({ signal: ctrl.signal })
      .then(() => client.getSnapshot({ signal: ctrl.signal }))
      .then((snapshot) => {
        // Stream auth can abort the probe; never clobber that failure with Connected.
        if (!live || authFailed || ctrl.signal.aborted) return
        noteShellWrite(snapshot.write === true)
        apply("connected")
      })
      .catch((error: unknown) => {
        if (!live || authFailed) return
        if (error instanceof ApiError && error.kind === "aborted") return
        apply(mapStatusFromError(error), error instanceof Error ? error.message : undefined)
      })
    void subscribeLive({
      baseUrl: active.baseUrl,
      token: boot.token,
      signal: ctrl.signal,
      onEvent: (event) => {
        if (event.type === "reset") noteStreamReset()
        publishLive(event)
      },
      onPoll: () => { publishLive({ type: "poll" }) },
      onError: (error) => {
        if (!stopAuth(error)) return
        authFailed = true
        apply(mapStatusFromError(error), error instanceof Error ? error.message : undefined)
        ctrl.abort()
      },
    })
    return () => {
      live = false
      ctrl.abort()
    }
  }, [client, boot.token, active.baseUrl])

  const value = useMemo<InstancesValue>(
    () => ({ active, status: active.status, client, token: boot.token, booted, redirectPath: boot.redirectPath }),
    [active, client, boot.token, booted, boot.redirectPath],
  )
  return <InstancesContext.Provider value={value}>{children}</InstancesContext.Provider>
}

export function useInstances(): InstancesValue {
  const value = useContext(InstancesContext)
  if (!value) throw new Error("useInstances must be used within InstanceProvider")
  return value
}
