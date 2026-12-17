import { useEffect, useState } from "preact/hooks"
import { token } from "../data.ts"

let cached: boolean | null = null
const listeners = new Set<(value: boolean | null) => void>()

export function setCommitMode(commit: boolean) {
  cached = commit
  for (const listener of listeners) listener(commit)
}

export function capText(commit: boolean | null): string {
  const where = commit === true ? " · Committed with the repo" : commit === false ? " · Files stay on this machine" : ""
  return `Up to 10 files, 10 MB each${where}`
}

export async function loadCommitMode(): Promise<boolean | null> {
  try {
    const headers = new Headers()
    if (token) headers.set("Authorization", `Bearer ${token}`)
    const res = await fetch("/api/attachments/storage", { headers })
    if (!res.ok) return cached
    const body = await res.json() as { commit?: boolean }
    setCommitMode(body.commit === true)
    return cached
  } catch { return cached }
}

export function useCap(): string {
  const [commit, setCommit] = useState(cached)
  useEffect(() => {
    const on = (value: boolean | null) => setCommit(value)
    listeners.add(on)
    if (cached === null) void loadCommitMode()
    else setCommit(cached)
    return () => { listeners.delete(on) }
  }, [])
  return capText(commit)
}
