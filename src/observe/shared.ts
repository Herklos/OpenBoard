import { sanitizeProviderText } from "../cause.ts"
import type { BoardEvent } from "../events.ts"

export type JournalEvent = Pick<BoardEvent, "ts" | "type" | "data"> & { seq?: number }

export const clip = (value: unknown, max = 200) => typeof value === "string" && value ? sanitizeProviderText(value, max) : undefined

export const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)
