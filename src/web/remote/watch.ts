import type { IncomingMessage, ServerResponse } from "node:http"
import { isDeepStrictEqual } from "node:util"
import { watchConfig } from "../../config-watch.ts"
import type { Config } from "../../config.ts"
import { loadRemoteHosts } from "./config.ts"
import { isAllowedRequest } from "./host.ts"

export function attachRemoteWatch(opts: {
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
