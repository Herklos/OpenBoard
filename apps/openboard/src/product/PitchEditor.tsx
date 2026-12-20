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
  const savedPitch = useRef(context?.pitch ?? "")
  const dirty = useRef(false)
  useEffect(() => {
    const next = context?.version ?? 0
    const remote = context?.pitch ?? ""
    if (next < version.current) return
    if (dirty.current && next > version.current) {
      setError("Context changed since you loaded it.")
      return
    }
    version.current = next
    savedPitch.current = remote
    dirty.current = false
    setPitch(remote)
    if (Platform.OS === "web") {
      const node = document.getElementById("pitch")
      if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) node.value = remote
    }
  }, [context])
  const markDirty = (value: string) => {
    dirty.current = value !== savedPitch.current
    setPitch(value)
  }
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
          savedPitch.current = fresh.pitch ?? nextPitch
          dirty.current = false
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
        savedPitch.current = fresh.pitch ?? ""
        dirty.current = false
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
