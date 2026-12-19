export const TEXT_CAP = 16 * 1024
export const REASONING_CAP = 8 * 1024
export const TARGET_CAP = 300
export const INPUT_CAP = 1024
export const OUTPUT_CAP = 4 * 1024
export const OUTPUT_HEAD = 3 * 1024
export const OUTPUT_TAIL = 1024
export const DIFF_CAP = 4 * 1024
export const ERR_CAP = 300
export const FILE_CAP = 2 * 1024 * 1024
export const PAGE_BYTES = 512 * 1024
export const HOLD_BACK = 256
export const FLUSH_MS = 250

export type LogTokenUse = { input?: number; output?: number; reasoning?: number; cache_read?: number; cache_write?: number }

export type LogLine = { ts: string; id: string } & (
  | { type: "text"; add?: string; end?: true; clipped?: true }
  | { type: "reasoning"; add?: string; start?: true; end?: true; ms?: number; clipped?: true }
  | { type: "tool"; tool: string; status: "running" | "completed" | "error"; target?: string; title?: string; meta?: string; add?: number; del?: number; exit?: number; ms?: number; err?: string; input?: string; output?: string; diff?: string; cmd?: string; clipped?: string; child?: string; secret?: true; detail?: true }
  | { type: "step"; n: number; tokens?: LogTokenUse; cost?: number; reason?: string }
  | { type: "cap" }
)

export type TranscriptHead = {
  role?: string
  card?: string
  title?: string
  model?: string
  state?: string
  startedAt?: string
  endedAt?: string
  steps?: number
  tokens?: { input?: number; output?: number }
  cost?: number
}

export type LogGates = { text: boolean; reasoning: boolean; output: boolean }

export type TranscriptPage = {
  id: string
  head: TranscriptHead
  gates: LogGates
  readOnly: boolean
  lines: LogLine[]
  next: number
  legacy: boolean
  capped: boolean
  size: number
  more: boolean
  reset?: boolean
  gen?: string
  fb?: number
}

export type LogSseEvent = { session: string; from: number; next: number; lines: LogLine[]; gen?: string }

export const LOG_TYPES = new Set(["text", "reasoning", "tool", "step", "cap"])
