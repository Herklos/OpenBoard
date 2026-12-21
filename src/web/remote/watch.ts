import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { parse, stringify } from "yaml"
import { watchConfig } from "../../config-watch.ts"
import { loadConfig, type Config } from "../../config.ts"
import { logText } from "../../tail.ts"
import { configYamlChanged, loadRemoteHosts } from "./config.ts"
import { isAllowedRequest } from "./host.ts"

export function refreshRemoteConfig(boardDir: string, stamp: { v: string }, reload?: () => void) {
  if (configYamlChanged(boardDir, stamp)) reload?.()
}

function loadWithoutRemote(boardDir: string): Config {
  const temp = mkdtempSync(join(tmpdir(), "openboard-cfg-"))
  try {
    for (const name of readdirSync(boardDir)) {
      if (name === "config.yaml") continue
      symlinkSync(join(boardDir, name), join(temp, name))
    }
    const raw = parse(readFileSync(join(boardDir, "config.yaml"), "utf8"), { prettyErrors: false })
    const body = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...raw } : {}
    delete (body as { remote?: unknown }).remote
    writeFileSync(join(temp, "config.yaml"), stringify(body))
    return loadConfig(temp)
  } finally { rmSync(temp, { recursive: true, force: true }) }
}

export function openBoardConfig(boardDir: string, warn?: (line: string) => void): { config: Config; remoteInvalid: boolean; error?: string } {
  try { return { config: loadConfig(boardDir), remoteInvalid: false } }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!message.startsWith("remote")) throw error
    const text = logText(message)
    warn?.(text)
    return { config: loadWithoutRemote(boardDir), remoteInvalid: true, error: text }
  }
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
