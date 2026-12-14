import type { ActivityLine } from "../activity.ts"
import { mergeFeed, type FeedItem } from "./feed.ts"
import { activityBody, type FeedChip } from "./render.ts"

export function renderActivity(
  view: { events?: Record<string, unknown>[]; lines?: ActivityLine[]; feed?: FeedItem[]; truncated?: boolean } | undefined,
  now = 0,
  filter = "all",
  opts?: { newCount?: number; showSystem?: boolean; showText?: boolean; chip?: FeedChip | null; multiDomain?: boolean; domainTitles?: Record<string, string> },
): string {
  const merged = Array.isArray(view?.feed)
    ? view.feed
    : mergeFeed(view?.events ?? [], view?.lines ?? [], { showText: opts?.showText === true })
  return activityBody(merged, view, now, filter, opts)
}
