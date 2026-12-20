import { ApiError, createApiClient, type ApiClient } from "@openboard/api"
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

export type BoardInstance = {
  id: string
  name: string
  kind: "local"
  baseUrl: string
  status: InstanceStatus
  version?: string
  error?: string
}

const BADGES: Record<InstanceStatus, { label: string; glyph: string; tone: PillTone }> = {
  connecting: { label: "Connecting", glyph: "…", tone: "info" },
  connected: { label: "Connected", glyph: "●", tone: "ok" },
  reconnecting: { label: "Reconnecting", glyph: "↻", tone: "warn" },
  unreachable: { label: "Unreachable", glyph: "!", tone: "danger" },
  read_only_http: { label: "Read-only", glyph: "◐", tone: "warn" },
  read_only_scope: { label: "Limited", glyph: "◐", tone: "warn" },
  revoked: { label: "Revoked", glyph: "×", tone: "danger" },
  expired: { label: "Expired", glyph: "×", tone: "danger" },
  version_mismatch: { label: "Version", glyph: "!", tone: "warn" },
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
  return { id: "local", name: "This board", kind: "local", baseUrl, status: "connecting" }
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

export function statusBadge(status: InstanceStatus): { label: string; glyph: string; tone: PillTone } {
  return BADGES[status]
}
