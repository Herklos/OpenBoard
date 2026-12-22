import type { ServerResponse } from "node:http"
import { loadInstanceIdentity } from "../instance.ts"
import { handleDeviceRoute } from "../devices/http.ts"
import { removeWebRuntime, startPairSocket, writeWebRuntime } from "../pair-http.ts"
import type { PairingManager } from "../pairing.ts"
import { pairingSandboxError } from "../plugin-sandbox.ts"
import { refreshRemoteConfig } from "../watch.ts"

type Identity = { id: string; fingerprint: string }
type PairSock = { close: () => Promise<void>; error?: string; socketPath?: string }
type Warn = (line: string) => void

export type PairBootOptions = {
  plugin?: Buffer
  version?: string
  spawnedPid?: number
  listOpencodePids?: () => number[] | null
  stateDir?: string
  warn?: Warn
}

type BootInput = {
  root: string
  boardDir: string
  host: string
  boundAddress: string
  actual: number
  shownHost: string
  token: string
  options: PairBootOptions
  pairing: PairingManager
  proxyToken?: string
  json: (res: ServerResponse, status: number, body: unknown, extra?: Record<string, string>) => void
  empty: (res: ServerResponse, status: number, extra?: Record<string, string>) => void
  pairSockError?: string
  yamlStamp: { v: string }
  reloadConfig: () => void
  remoteState: () => { hosts: string[]; invalid: boolean }
  identityOf: () => Identity | undefined
  rememberIdentity: (value: Identity) => void
  checkSandbox: () => string | undefined
  onDeviceRevoke?: (deviceId: string) => void
}

function identityFor(input: BootInput): Identity {
  const have = input.identityOf()
  if (have) return have
  try {
    const loaded = loadInstanceIdentity(input.root, { stateDir: input.options.stateDir })
    input.rememberIdentity(loaded)
    return loaded
  } catch (error) {
    if (!(error instanceof Error) || !/not registered/.test(error.message)) throw error
    return { id: "unavailable", fingerprint: "0".repeat(64) }
  }
}

export async function openPairSocket(input: BootInput): Promise<{ pairSock: PairSock; pairSockError?: string; url: string }> {
  let pairSockError = input.pairSockError
  const sandboxErr = input.options.plugin
    ? pairingSandboxError(input.root, input.boardDir, { version: input.options.version, plugin: input.options.plugin, spawnedPid: input.options.spawnedPid, listOpencodePids: input.options.listOpencodePids })
    : undefined
  if (sandboxErr) {
    pairSockError = sandboxErr
    input.options.warn?.(sandboxErr)
  }
  let pairSock: PairSock
  if (sandboxErr || pairSockError) {
    pairSock = { close: async () => {} }
    removeWebRuntime(input.root, input.pairing.ownerId, { stateDir: input.options.stateDir })
  } else {
    pairSock = await startPairSocket(() => {
      const remote = input.remoteState()
      return {
        root: input.root,
        boundPort: input.actual,
        boundAddress: input.boundAddress,
        listenHost: input.host,
        remoteHosts: remote.hosts,
        remoteInvalid: remote.invalid,
        getTransportState: () => {
          refreshRemoteConfig(input.boardDir, input.yamlStamp, input.reloadConfig)
          const next = input.remoteState()
          return { remoteHosts: next.hosts, remoteInvalid: next.invalid }
        },
        stateDir: input.options.stateDir,
        pairing: input.pairing,
        pairSocketError: input.checkSandbox,
        proxyToken: input.proxyToken,
        getIdentity: () => identityFor(input),
        json: input.json,
        empty: input.empty,
      }
    }, {
      root: input.root, stateDir: input.options.stateDir, runtimeId: input.pairing.ownerId, warn: input.options.warn,
      onRoute: (method, path, req, res) => {
        const ownerRevoke = method === "POST" && /^\/api\/devices\/[^/]+\/revoke$/.test(path) && path !== "/api/devices/self/revoke"
        if (!((method === "GET" && path === "/api/devices") || ownerRevoke)) return false
        return handleDeviceRoute(method, path, req, res, { root: input.root, stateDir: input.options.stateDir, webToken: input.pairing.adminToken, boundPort: input.actual, listenHost: input.host, localAdminSocket: true, json: input.json, empty: input.empty, onRevoke: input.onDeviceRevoke })
      },
    })
    pairSockError = pairSock.error
    input.pairing.setOwnerSocket(pairSock.socketPath)
  }
  return { pairSock, pairSockError, url: `http://${input.shownHost}:${input.actual}/#t=${input.token}` }
}

export function publishWebRuntime(input: { root: string; boundAddress: string; actual: number; pingMs: number; options: PairBootOptions; pairing: PairingManager; pairSock: PairSock; checkSandbox: () => string | undefined }): ReturnType<typeof setInterval> | undefined {
  if (input.checkSandbox()) return
  let beat: ReturnType<typeof setInterval> | undefined
  if (input.options.plugin) {
    beat = setInterval(() => { input.checkSandbox() }, Math.min(input.pingMs, 2000))
    beat.unref()
  }
  writeWebRuntime(input.root, {
    runtime_id: input.pairing.ownerId,
    pid: process.pid,
    host: input.boundAddress,
    port: input.actual,
    token: input.pairing.adminToken,
    ...(input.pairSock.socketPath ? { socket: input.pairSock.socketPath } : {}),
    ...(input.pairSock.error ? { socket_error: input.pairSock.error } : {}),
  }, { stateDir: input.options.stateDir, warn: input.options.warn })
  return beat
}
