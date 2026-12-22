import type { IncomingMessage, ServerResponse } from "node:http"
import { isDeepStrictEqual } from "node:util"
import { watchConfig } from "../../config-watch.ts"
import { loadConfig, type Config } from "../../config.ts"
import { logText } from "../../tail.ts"
import { configYamlChanged, loadRemoteConfig, type RemoteConfig } from "./config.ts"
import { isAllowedRequest } from "./host.ts"

export function refreshRemoteConfig(boardDir: string, stamp: { v: string }, reload?: () => void) {
  if (!reload) return
  if (configYamlChanged(boardDir, stamp)) reload()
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
  port: number | (() => number)
  listenHost: string
  clients: Set<ServerResponse>
  clientHeaders: WeakMap<ServerResponse, { headers: IncomingMessage["headers"]; remoteAddress?: string }>
  publish: (full: boolean) => void
  warn?: (line: string) => void
  setInvalid: (invalid: boolean) => void
  unixSocket?: boolean
}) {
  let wasWritable = !opts.initialFailure && opts.getConfig().remote.hosts.length === 0
  const apply = (remote: RemoteConfig) => {
    const port = typeof opts.port === "function" ? opts.port() : opts.port
    const prev = opts.getConfig().remote
    opts.setConfig({ ...opts.getConfig(), remote })
    for (const res of [...opts.clients]) {
      const saved = opts.clientHeaders.get(res)
      if (saved && !isAllowedRequest(saved.headers, port, opts.listenHost, remote.hosts, saved.remoteAddress, opts.unixSocket)) {
        opts.clients.delete(res)
        opts.clientHeaders.delete(res)
        res.end()
      }
    }
    return !isDeepStrictEqual(prev.hosts, remote.hosts) || prev.allow_http_decisions !== remote.allow_http_decisions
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
      const prev = opts.getConfig().remote
      const hostsChanged = !isDeepStrictEqual(prev.hosts, next.remote.hosts)
      const httpChanged = prev.allow_http_decisions !== next.remote.allow_http_decisions
      const writeabilityChanged = noteWritable(next.remote.hosts.length === 0)
      opts.setConfig(next)
      if (hostsChanged || next.remote.hosts.length > 0) apply(next.remote)
      if (changed.length || recovered || writeabilityChanged || hostsChanged || httpChanged) opts.publish(true)
    },
    onFailed() {
      const remote = loadRemoteConfig(opts.boardDir)
      const next = { hosts: remote?.hosts ?? [], allow_http_decisions: false }
      const writeabilityChanged = noteWritable(Boolean(remote && remote.hosts.length === 0))
      if (remote) opts.setInvalid(false)
      else opts.setInvalid(true)
      const changed = apply(next)
      if (writeabilityChanged || changed) opts.publish(true)
    },
    onError(message) { opts.warn?.(message) },
  })
}
