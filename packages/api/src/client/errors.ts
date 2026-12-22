export type ApiErrorKind =
  | "unauthorized"
  | "revoked"
  | "expired"
  | "forbidden"
  | "http_read_only"
  | "http_decisions_disabled"
  | "scope"
  | "not_found"
  | "conflict"
  | "server"
  | "rate_limited"
  | "invalid_json"
  | "network"
  | "timeout"
  | "aborted"
  | "http"

export class ApiError extends Error {
  readonly kind: ApiErrorKind
  readonly retryable: boolean
  readonly status?: number

  constructor(kind: ApiErrorKind, retryable: boolean, message: string, status?: number) {
    super(message)
    this.name = "ApiError"
    this.kind = kind
    this.retryable = retryable
    if (status !== undefined) this.status = status
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError"
}

function textField(body: unknown, key: string): string {
  if (!body || typeof body !== "object") return ""
  const value = (body as Record<string, unknown>)[key]
  return typeof value === "string" ? value : ""
}

export function classifyStatus(status: number, body: unknown): { kind: ApiErrorKind; retryable: boolean } {
  const code = textField(body, "code") || textField(body, "error")
  if (status === 401) {
    if (code === "revoked") return { kind: "revoked", retryable: false }
    if (code === "expired") return { kind: "expired", retryable: false }
    return { kind: "unauthorized", retryable: false }
  }
  if (status === 403) {
    if (code === "http_read_only") return { kind: "http_read_only", retryable: false }
    if (code === "http_decisions_disabled") return { kind: "http_decisions_disabled", retryable: false }
    if (code === "scope") return { kind: "scope", retryable: false }
    return { kind: "forbidden", retryable: false }
  }
  if (status === 404) return { kind: "not_found", retryable: false }
  if (status === 409) return { kind: "conflict", retryable: false }
  if (status === 429) return { kind: "rate_limited", retryable: true }
  if (status >= 500) return { kind: "server", retryable: true }
  return { kind: "http", retryable: false }
}

export function classifyError(error: unknown, path?: string): ApiError {
  if (error instanceof ApiError) return error
  if (isAbortError(error)) return new ApiError("aborted", false, "aborted")
  const message = error instanceof Error ? error.message : "network"
  return new ApiError("network", true, path ? `${path}: ${message}` : message)
}

export function httpError(status: number, body: unknown): ApiError {
  const { kind, retryable } = classifyStatus(status, body)
  const message = textField(body, "message") || textField(body, "error") || kind
  return new ApiError(kind, retryable, message, status)
}
