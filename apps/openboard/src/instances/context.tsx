import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react"
import { ApiError } from "@openboard/api"
import { bootWebSession, subscribeSessionToken, type WebBoot } from "../auth/hash-boot"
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
    if (!boot.token) return
    const ctrl = new AbortController()
    let live = true
    const apply = (status: InstanceStatus, error?: string) => {
      if (!live) return
      setActive((prev) => ({ ...prev, status, ...(error ? { error } : { error: undefined }) }))
    }
    client
      .getHealth({ signal: ctrl.signal })
      .then(() => client.getSnapshot({ signal: ctrl.signal }))
      .then(() => apply("connected"))
      .catch((error: unknown) => {
        if (!live) return
        if (error instanceof ApiError && error.kind === "aborted") return
        apply(mapStatusFromError(error), error instanceof Error ? error.message : undefined)
      })
    return () => {
      live = false
      ctrl.abort()
    }
  }, [client, boot.token])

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
