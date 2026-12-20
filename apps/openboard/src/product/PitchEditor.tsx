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

export function PitchEditor({ context, writeMode }: { context: ContextPayload | null; writeMode: boolean }) {
  const { theme } = useTheme()
  const { client } = useInstances()
  const [pitch, setPitch] = useState(context?.pitch ?? "")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const version = useRef(context?.version ?? 0)
  const contextRef = useRef(context)
  contextRef.current = context
  useEffect(() => {
    version.current = context?.version ?? 0
    setPitch(context?.pitch ?? "")
  }, [context?.version, context?.pitch])
  const save = async () => {
    if (busy || !writeMode) return
    const current = contextRef.current
    const nextPitch = readPitch(pitch).trim()
    const base = version.current
    setBusy(true)
    setError(null)
    try {
      const result = await client.postAction({
        action: "context_edit",
        baseVersion: base,
        fields: {
          pitch: nextPitch,
          stage: current?.stage ?? "",
          focus: current?.focus ?? "",
          guidance: current?.guidance ?? "",
        },
      })
      if (result.status !== 200 && result.status !== 202) {
        setError(result.sentence || result.outcome || "Could not save")
        setBusy(false)
        return
      }
      const started = Date.now()
      while (Date.now() - started < 12_000) {
        const fresh = await client.getContext()
        if ((fresh.version ?? 0) > base) {
          version.current = fresh.version ?? base
          contextRef.current = fresh
          setPitch(fresh.pitch ?? nextPitch)
          if (Platform.OS === "web") {
            const node = document.getElementById("pitch")
            if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) node.value = fresh.pitch ?? nextPitch
          }
          setBusy(false)
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 200))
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
      {Platform.OS === "web" ? (
        <input id="pitch" aria-label="Pitch" defaultValue={context?.pitch ?? ""} style={fieldStyle as never} onInput={(event) => setPitch((event.target as HTMLInputElement).value)} />
      ) : (
        <TextInput nativeID="pitch" accessibilityLabel="Pitch" value={pitch} onChangeText={setPitch} style={fieldStyle} />
      )}
      {error ? <Text accessibilityRole="alert" style={{ color: theme.colors.danger, fontFamily: theme.fonts.sans }}>{error}</Text> : null}
      {Platform.OS === "web" ? (
        <button type="button" aria-label="Save" disabled={!writeMode || busy} onClick={() => { void save() }}>Save</button>
      ) : (
        <Button accessibilityLabel="Save" disabled={!writeMode || busy} onPress={() => { void save() }}>Save</Button>
      )}
    </View>
  )
}
