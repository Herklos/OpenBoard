import { signal } from "@preact/signals"

export type RefusedFile = {
  id: string
  action: string
  target: string
  message: string
  next: string
  code: string
  path: string
  ageMs: number
  proposal?: unknown
  submitter?: string
  rejectedAt?: string
  createdAt?: string
  ids: string[]
}

export const revealRejected = signal(0)

type Raw = {
  requestId?: string
  action?: string
  targetId?: string
  state?: string
  ageMs?: number
  file?: string
  path?: string
  createdAt?: string
  error?: { code?: string; message?: string; next?: string }
  proposal?: unknown
  submitter?: string
  rejectedAt?: string
  ids?: string[]
}

export function refusedRows(items: Raw[]): RefusedFile[] {
  return items.filter((item) => item.state === "refused" && item.requestId).map((item) => ({
    id: String(item.requestId),
    action: item.action ?? "",
    target: item.targetId ?? "",
    message: item.error?.message ?? "",
    next: item.error?.next ?? "",
    code: item.error?.code ?? "",
    path: item.path ?? (item.file ? `.board/inbox/rejected/${item.file}` : ""),
    ageMs: item.ageMs ?? 0,
    ...(item.proposal !== undefined ? { proposal: item.proposal } : {}),
    ...(item.submitter ? { submitter: item.submitter } : {}),
    ...(item.rejectedAt ? { rejectedAt: item.rejectedAt } : {}),
    ...(item.createdAt ? { createdAt: item.createdAt } : {}),
    ids: item.ids ?? [],
  }))
}
