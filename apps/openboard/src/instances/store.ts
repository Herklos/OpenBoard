import rootPkg from "../../../../package.json" with { type: "json" }
import { ApiError, createApiClient, type ApiClient, type InstanceInfo } from "@openboard/api"
import type { PillTone } from "../components/ui/styles"

export type InstanceStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "unreachable"
  | "read_only_http"
  | "read_only_scope"
  | "revoked"
  | "expired"
  | "version_mismatch"

export type InstanceMeta = {
  id: string
  name: string
  tag: string
  kind: "local" | "remote"
  baseUrl: string
  host: string
  https: boolean
  scope: "read" | "decide"
  allowHttpDecisions: boolean
  version: string
  fingerprint?: string
  misses: number
  ended?: "revoked" | "expired"
}

export type BoardInstance = InstanceMeta & {
  status: InstanceStatus
  error?: string
}

const RETRIES = [2_000, 8_000, 20_000]
const minor = (v: string) => v.split(".").slice(0, 2).join(".")

export function tagForName(name: string): string {
  const words = name.trim().split(/[^A-Za-z0-9]+/).filter(Boolean)
  if (words.length >= 2) return (words[0]![0]! + words[1]![0]!).toUpperCase()
  return (words[0]?.slice(0, 2) || "OB").toUpperCase()
}

export function stateOf(i: InstanceMeta, appVersion: string): InstanceStatus {
  if (i.ended) return i.ended
  if (i.misses > RETRIES.length) return "unreachable"
  if (i.misses > 0) return "reconnecting"
  if (i.version && appVersion && minor(i.version) !== minor(appVersion)) return "version_mismatch"
  if (i.kind !== "local" && i.scope === "read") return "read_only_scope"
  if (i.kind !== "local" && !i.https && !i.allowHttpDecisions) return "read_only_http"
  return "connected"
}

export const canDecide = (s: InstanceStatus): boolean => s === "connected"
export const showsData = (s: InstanceStatus): boolean => s !== "revoked" && s !== "expired"

export function nextTryMs(i: InstanceMeta): number | null {
  if (i.ended) return null
  return i.misses === 0 ? 30_000 : RETRIES[i.misses - 1] ?? 60_000
}

export function onFailure(i: InstanceMeta, status: number, code?: string): InstanceMeta {
  if (status === 401 && (code === "expired" || code === "device_expired")) return { ...i, ended: "expired" }
  if (status === 401 || code === "revoked" || code === "device_revoked") return { ...i, ended: "revoked" }
  if (code === "expired" || code === "device_expired") return { ...i, ended: "expired" }
  if (status === 403 && (code === "scope_read" || code === "scope" || code === "forbidden")) return { ...i, scope: "read" }
  if (status === 0 || status >= 500 || code === "network" || code === "timeout") return { ...i, misses: i.misses + 1 }
  return i
}

const BADGES: Record<InstanceStatus, { label: string; glyph: string; tone: PillTone; action?: string }> = {
  connecting: { label: "Connecting", glyph: "…", tone: "info" },
  connected: { label: "Connected", glyph: "●", tone: "ok" },
  reconnecting: { label: "Reconnecting", glyph: "↻", tone: "warn", action: "Retry now" },
  unreachable: { label: "Unreachable", glyph: "!", tone: "danger", action: "Retry now" },
  read_only_http: { label: "Read-only over HTTP", glyph: "◐", tone: "info", action: "How to connect securely" },
  read_only_scope: { label: "Read-only access", glyph: "◐", tone: "neutral", action: "Pair again to decide" },
  revoked: { label: "Revoked", glyph: "×", tone: "danger", action: "Pair again" },
  expired: { label: "Expired", glyph: "×", tone: "warn", action: "Pair again" },
  version_mismatch: { label: "Version mismatch", glyph: "!", tone: "warn", action: "Copy update command" },
}

const KIND_STATUS: Record<string, InstanceStatus> = {
  revoked: "revoked",
  unauthorized: "revoked",
  expired: "expired",
  http_read_only: "read_only_http",
  http_decisions_disabled: "read_only_http",
  scope: "read_only_scope",
  forbidden: "read_only_scope",
  network: "unreachable",
  timeout: "unreachable",
  version_mismatch: "version_mismatch",
}

export function createLocalInstance(baseUrl: string): BoardInstance {
  const host = baseUrl ? baseUrl.replace(/^https?:\/\//, "") : "localhost"
  return {
    id: "local",
    name: "This board",
    tag: "TB",
    kind: "local",
    baseUrl,
    host,
    https: baseUrl.startsWith("https://"),
    scope: "decide",
    allowHttpDecisions: true,
    version: "",
    misses: 0,
    status: "connecting",
  }
}

export function createLocalClient(baseUrl: string, token: string): ApiClient {
  if (!token) {
    return createApiClient({
      baseUrl,
      fetch: async () => {
        throw new ApiError("expired", false, "This link has expired")
      },
    })
  }
  return createApiClient({ baseUrl, token })
}

export function createRemoteClient(baseUrl: string, token: string): ApiClient {
  return createLocalClient(baseUrl, token)
}

const readKind = (error: unknown): string => {
  if (error instanceof ApiError) return error.kind
  if (!error || typeof error !== "object") return ""
  const kind = (error as { kind?: unknown }).kind
  return typeof kind === "string" ? kind : ""
}

export function mapStatusFromError(error: unknown): InstanceStatus {
  const mapped = KIND_STATUS[readKind(error)]
  if (mapped) return mapped
  const message = error instanceof Error ? error.message : ""
  if (/version/i.test(message)) return "version_mismatch"
  return "unreachable"
}

export function statusBadge(status: InstanceStatus): { label: string; glyph: string; tone: PillTone; action?: string } {
  return BADGES[status]
}

export const APP_VERSION: string = typeof rootPkg.version === "string" && rootPkg.version ? rootPkg.version : "dev"

export function applyInstanceProbe(item: BoardInstance, info: InstanceInfo | null | undefined, appVersion: string): BoardInstance {
  const httpDecisions = info?.capabilities?.http_decisions ?? item.allowHttpDecisions
  const updated: InstanceMeta = {
    ...item,
    name: item.kind === "local" ? item.name : (info?.name || item.name),
    version: info?.version || item.version,
    fingerprint: info?.fingerprint || item.fingerprint,
    allowHttpDecisions: httpDecisions,
    scope: info?.capabilities?.decide === true ? "decide" : info?.capabilities?.decide === false && (item.https || httpDecisions) ? "read" : item.scope,
    misses: 0,
    ended: undefined,
  }
  const nextStatus = item.kind === "local" ? "connected" : stateOf(updated, appVersion)
  return { ...updated, status: nextStatus, error: undefined }
}

export function applyInstanceFailure(item: BoardInstance, error: unknown, appVersion: string): { next: BoardInstance; persist: boolean } {
  const errStatus = error instanceof ApiError ? (error.status ?? 0) : 0
  const errKind = error instanceof ApiError ? error.kind : undefined
  const errMsgText = error instanceof Error ? error.message : undefined
  if (item.kind === "local") {
    return { next: { ...item, status: mapStatusFromError(error), ...(errMsgText ? { error: errMsgText } : {}) }, persist: false }
  }
  if (errKind === "http_read_only" || errKind === "http_decisions_disabled") {
    const updated: InstanceMeta = { ...item, allowHttpDecisions: false }
    return { next: { ...updated, status: stateOf(updated, appVersion), ...(errMsgText ? { error: errMsgText } : {}) }, persist: true }
  }
  const failed = onFailure(item, errStatus, errKind)
  const nextStatus = stateOf(failed, appVersion)
  return {
    next: { ...failed, status: nextStatus, ...(errMsgText ? { error: errMsgText } : {}) },
    persist: failed.ended !== item.ended || failed.scope !== item.scope,
  }
}
