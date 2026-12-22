import { useCallback, useEffect, useRef, useState } from "react"
import type { FilesPayload } from "@openboard/api"
import { aborted, errMsg } from "../instances/recovery"
import { useInstances } from "../instances/context"

export function useFilesData() {
  const { client, token, booted } = useInstances()
  const [data, setData] = useState<FilesPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const reqIdRef = useRef(0)

  const refresh = useCallback(() => {
    if (!booted || !token) return
    const id = ++reqIdRef.current
    const ctrl = new AbortController()
    setLoading(true)
    client.getFiles({ signal: ctrl.signal }).then((next) => {
      if (id !== reqIdRef.current) return
      setData(next)
      setError(null)
      setLoading(false)
    }).catch((reason: unknown) => {
      if (id !== reqIdRef.current || aborted(reason)) return
      setError(errMsg(reason))
      setLoading(false)
    })
    return () => ctrl.abort()
  }, [booted, token, client])

  useEffect(() => {
    if (!booted) return
    if (!token) { setData(null); setError("This link has expired"); setLoading(false); return }
    return refresh()
  }, [booted, token, refresh])

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusyKey(key)
    setError(null)
    try {
      await fn()
      refresh()
      return true
    } catch (reason: unknown) {
      setError(errMsg(reason))
      return false
    } finally {
      setBusyKey(null)
    }
  }

  return {
    data,
    loading,
    error,
    busyKey,
    refresh,
    archive: (path: string) => run(`arc:${path}`, () => client.archiveFile(path)),
    restore: (id: string) => run(`res:${id}`, () => client.restoreFile(id)),
    removeActive: (path: string) => run(`del:${path}`, () => client.deleteFile({ path, confirm: true })),
    removeArchived: (id: string) => run(`del:${id}`, () => client.deleteFile({ id, confirm: true })),
  }
}
