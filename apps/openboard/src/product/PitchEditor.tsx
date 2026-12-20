import { useEffect, useRef, useState } from "react"
import { Platform, Text, TextInput, View } from "react-native"
import type { ContextPayload, InboxItem } from "@openboard/api"
import { Button } from "../components/ui"
import { useInstances } from "../instances/context"
import { useTheme } from "../theme"
import { applyPitchSaveOutcome, reconcilePitchLive, reconcilePitchSave, type PitchDraft } from "./pitch-model"

function readPitch(fallback: string): string {
  if (Platform.OS !== "web") return fallback
  const node = document.getElementById("pitch")
  if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) return node.value
  return fallback
}

function writePitch(value: string) {
  if (Platform.OS !== "web") return
  const node = document.getElementById("pitch")
  if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) node.value = value
}

function inboxMatch(items: InboxItem[] | undefined, requestId: string) {
  const rows = items ?? []
  const waiting = rows.some((item) => item.requestId === requestId && item.state !== "refused")
  const rejected = rows.find((item) => item.requestId === requestId && item.state === "refused")
  return {
    waiting,
    rejected: rejected ? { message: rejected.error?.message || rejected.error?.code || "Could not save" } : null,
  }
}

export function PitchEditor({ context, writeMode, onSaved }: { context: ContextPayload | null; writeMode: boolean; onSaved?: (next: ContextPayload) => void }) {
  const { theme } = useTheme()
  const { client } = useInstances()
  const [pitch, setPitch] = useState(context?.pitch ?? "")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const draft = useRef<PitchDraft>({
    version: context?.version ?? 0,
    saved: context?.pitch ?? "",
    draft: context?.pitch ?? "",
    dirty: false,
    error: null,
  })
  useEffect(() => {
    const next = reconcilePitchLive(draft.current, { version: context?.version, pitch: context?.pitch })
    draft.current = next
    if (next.error) setError(next.error)
    if (!next.dirty) {
      setPitch(next.draft)
      writePitch(next.draft)
    }
  }, [context])
  const markDirty = (value: string) => {
    draft.current = { ...draft.current, draft: value, dirty: value !== draft.current.saved, error: null }
    setError(null)
    setPitch(value)
  }
  const commit = (fresh: ContextPayload, outcome: ReturnType<typeof reconcilePitchSave>) => {
    draft.current = applyPitchSaveOutcome(draft.current, outcome)
    setError(draft.current.error)
    if (outcome.kind === "success" || outcome.kind === "stale") {
      setPitch(draft.current.draft)
      writePitch(draft.current.draft)
      onSaved?.(fresh)
    }
  }
  const save = async () => {
    if (busy || !writeMode) return
    const nextPitch = readPitch(pitch).trim()
    const base = draft.current.version
    setBusy(true)
    setError(null)
    try {
      const result = await client.postAction({ action: "context_edit", baseVersion: base, fields: { pitch: nextPitch } })
      if (result.status !== 200 && result.status !== 202) {
        setError(result.sentence || result.outcome || "Could not save")
        return
      }
      const requestId = result.requestId ?? ""
      const started = Date.now()
      while (Date.now() - started < 12_000) {
        let fresh = await client.getContext()
        const inbox = requestId ? await client.getInbox() : { items: [] as InboxItem[] }
        const match = requestId ? inboxMatch(inbox.items, requestId) : { waiting: false, rejected: null }
        let outcome = reconcilePitchSave({ base, nextPitch, context: fresh, inboxWaiting: match.waiting, rejected: match.rejected })
        if (outcome.kind === "pending") {
          fresh = await client.getContext()
          outcome = reconcilePitchSave({ base, nextPitch, context: fresh, inboxWaiting: false, rejected: match.rejected })
        }
        if (outcome.kind === "wait" || outcome.kind === "pending") {
          await new Promise((resolve) => setTimeout(resolve, 200))
          continue
        }
        commit(fresh, outcome)
        return
      }
      setError("Save is still waiting on the server")
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save")
    } finally {
      setBusy(false)
    }
  }
  const fieldStyle = {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.control,
    padding: theme.space[2],
    color: theme.colors.ink,
    fontFamily: theme.fonts.sans,
  }
  return (
    <View style={{ gap: theme.space[2] }}>
      <Text style={{ color: theme.colors.ink, fontFamily: theme.fonts.sans, fontWeight: "700" }}>Pitch</Text>
      {writeMode ? (Platform.OS === "web" ? (
        <input id="pitch" aria-label="Pitch" defaultValue={pitch} style={fieldStyle as never} onInput={(event) => markDirty((event.target as HTMLInputElement).value)} />
      ) : (
        <TextInput nativeID="pitch" accessibilityLabel="Pitch" value={pitch} onChangeText={markDirty} style={fieldStyle} />
      )) : <Text style={{ color: theme.colors.ink, fontFamily: theme.fonts.sans }}>{context?.pitch || "—"}</Text>}
      {error ? <Text accessibilityRole="alert" style={{ color: theme.colors.danger, fontFamily: theme.fonts.sans }}>{error}</Text> : null}
      {writeMode ? (Platform.OS === "web" ? (
        <button type="button" aria-label="Save" disabled={busy || context === null} onClick={() => { void save() }}>Save</button>
      ) : (
        <Button accessibilityLabel="Save" disabled={busy || context === null} onPress={() => { void save() }}>Save</Button>
      )) : null}
    </View>
  )
}
