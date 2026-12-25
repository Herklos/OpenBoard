export type OfflinePageCopy = { title: string; body: string; retry: false; bannerNote?: string }

export function offlinePageCopy(input: { hasLoaded: boolean; error?: string | null; at?: Date | null }): OfflinePageCopy {
  if (!input.hasLoaded) {
    return { title: "Nothing loaded yet", body: "This page fills in when the board server answers. The banner above retries on its own.", retry: false }
  }
  const at = input.at ?? new Date()
  const hh = String(at.getHours()).padStart(2, "0")
  const mm = String(at.getMinutes()).padStart(2, "0")
  return {
    title: "Still connected to what we have",
    body: "The board server is unreachable right now. The banner above retries on its own.",
    retry: false,
    bannerNote: `Showing what was true at ${hh}:${mm}`,
  }
}

export function isOfflineStatus(status: string): boolean {
  return status === "unreachable" || status === "reconnecting"
}
