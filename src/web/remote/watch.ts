import type { IncomingMessage, ServerResponse } from "node:http"
import { isDeepStrictEqual } from "node:util"
import { watchConfig } from "../../config-watch.ts"
import { loadConfig, type Config } from "../../config.ts"
import { logText } from "../../tail.ts"
import { configYamlChanged, loadRemoteHosts } from "./config.ts"
import { isAllowedRequest } from "./host.ts"

export function refreshRemoteConfig(boardDir: string, stamp: { v: string }, reload?: () => void) {
  if (configYamlChanged(boardDir, stamp)) reload?.()
}

export function openBoardConfig(boardDir: string, warn?: (line: string) => void): { config: Config; remoteInvalid: boolean; error?: string } {
  let error: string | undefined
  const config = loadConfig(boardDir, { onRemoteError(err) { error = logText(err.message) } })
  if (!error) return { config, remoteInvalid: false }
  warn?.(error)
  return { config, remoteInvalid: true, error }
}

export function attachRemoteWatch(opts: {
  initialFailure?: string
  boardDir: string
  agentsDir: string
  getConfig: () => Config
  setConfig: (config: Config) => void
  port: number
  listenHost: string
  clients: Set<ServerResponse>
  clientHeaders: WeakMap<ServerResponse, { headers: IncomingMessage["headers"]; remoteAddress?: string }>
  publish: (full: boolean) => void
  warn?: (line: string) => void
  setInvalid: (invalid: boolean) => void
}) {
  let wasWritable = !opts.initialFailure && opts.getConfig().remote.hosts.length === 0
  const apply = (hosts: string[]) => {
    opts.setConfig({ ...opts.getConfig(), remote: { hosts } })
    for (const res of [...opts.clients]) {
      const saved = opts.clientHeaders.get(res)
      if (saved && !isAllowedRequest(saved.headers, opts.port, opts.listenHost, hosts, saved.remoteAddress)) {
        opts.clients.delete(res)
        opts.clientHeaders.delete(res)
        res.end()
      }
    }
  }
  const noteWritable = (writable: boolean) => {
    const changed = writable !== wasWritable
    wasWritable = writable
    return changed
  }
  return watchConfig(opts.boardDir, opts.getConfig(), {
    initialFailure: opts.initialFailure,
    agentsDir: opts.agentsDir,
    onAgents() { opts.publish(true) },
    onConfig(next, changed, recovered) {
      opts.setInvalid(false)
      const hostsChanged = !isDeepStrictEqual(opts.getConfig().remote.hosts, next.remote.hosts)
      const writeabilityChanged = noteWritable(next.remote.hosts.length === 0)
      opts.setConfig(next)
      if (hostsChanged || next.remote.hosts.length > 0) apply(next.remote.hosts)
      if (changed.length || recovered || writeabilityChanged) opts.publish(true)
    },
    onFailed() {
      const hosts = loadRemoteHosts(opts.boardDir)
      const writeabilityChanged = noteWritable(Boolean(hosts && hosts.length === 0))
      if (hosts) { opts.setInvalid(false); apply(hosts); if (writeabilityChanged) opts.publish(true); return }
      opts.setInvalid(true)
      apply([])
      if (writeabilityChanged) opts.publish(true)
    },
    onError(message) { opts.warn?.(message) },
  })
}
