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
  clientHeaders: WeakMap<ServerResponse, IncomingMessage["headers"]>
  publish: (full: boolean) => void
  warn?: (line: string) => void
  setInvalid: (invalid: boolean) => void
}) {
  const apply = (hosts: string[]) => {
    opts.setConfig({ ...opts.getConfig(), remote: { hosts } })
    for (const res of [...opts.clients]) {
      const saved = opts.clientHeaders.get(res)
      if (saved && !isAllowedRequest(saved, opts.port, opts.listenHost, hosts)) {
        opts.clients.delete(res)
        opts.clientHeaders.delete(res)
        res.end()
      }
    }
  }
  return watchConfig(opts.boardDir, opts.getConfig(), {
    initialFailure: opts.initialFailure,
    agentsDir: opts.agentsDir,
    onAgents() { opts.publish(true) },
    onConfig(next, changed) {
      opts.setInvalid(false)
      const hostsChanged = !isDeepStrictEqual(opts.getConfig().remote.hosts, next.remote.hosts)
      opts.setConfig(next)
      if (hostsChanged || next.remote.hosts.length > 0) apply(next.remote.hosts)
      if (changed.length) opts.publish(true)
    },
    onFailed() {
      const hosts = loadRemoteHosts(opts.boardDir)
      if (hosts) { opts.setInvalid(false); apply(hosts); return }
      opts.setInvalid(true)
      apply([])
    },
    onError(message) { opts.warn?.(message) },
  })
}
