import { useEffect, useRef, useState } from "react"
import { Platform, Text, TextInput, View } from "react-native"
import type { ContextPayload } from "@openboard/api"
import { Button } from "../components/ui"
import { useInstances } from "../instances/context"
import { useTheme } from "../theme"

function readPitch(fallback: string): string {
  if (Platform.OS !== "web") return fallback
  const node = document.getElementById("pitch")
  if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) return node.value
  return fallback
}

export function PitchEditor({ context, writeMode, onSaved }: { context: ContextPayload | null; writeMode: boolean; onSaved?: (next: ContextPayload) => void }) {
  const { theme } = useTheme()
  const { client } = useInstances()
  const [pitch, setPitch] = useState(context?.pitch ?? "")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const version = useRef(context?.version ?? 0)
  useEffect(() => {
    const next = context?.version ?? 0
    if (next < version.current) return
    version.current = next
    setPitch(context?.pitch ?? "")
  }, [context])
  const save = async () => {
    if (busy || !writeMode) return
    const nextPitch = readPitch(pitch).trim()
    const base = version.current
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
        const fresh = await client.getContext()
        if ((fresh.pitch ?? "") === nextPitch && (fresh.version ?? 0) > base) {
          version.current = fresh.version ?? base
          setPitch(fresh.pitch ?? nextPitch)
          onSaved?.(fresh)
          return
        }
        const inbox = await client.getInbox()
        const waiting = (inbox.items ?? []).some((item) => item.requestId === requestId)
        if (requestId && waiting) {
          await new Promise((resolve) => setTimeout(resolve, 200))
          continue
        }
        setError((fresh.version ?? 0) !== base ? "Context changed since you loaded it." : "Save is still waiting on the server")
        version.current = fresh.version ?? base
        setPitch(fresh.pitch ?? "")
        onSaved?.(fresh)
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
        <input id="pitch" aria-label="Pitch" defaultValue={pitch} style={fieldStyle as never} onInput={(event) => setPitch((event.target as HTMLInputElement).value)} />
      ) : (
        <TextInput nativeID="pitch" accessibilityLabel="Pitch" value={pitch} onChangeText={setPitch} style={fieldStyle} />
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
