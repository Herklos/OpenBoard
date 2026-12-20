import { useEffect, useState } from "react"
import { Platform, Pressable, Text, TextInput, View } from "react-native"
import { actionErrorMessage } from "../../board/card-model"
import { Button, Dialog } from "../ui"
import { useInstances } from "../../instances/context"
import { useTheme } from "../../theme"

const KINDS = ["task", "bug", "spec", "epic"] as const

export function NewCardDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { theme } = useTheme()
  const { client } = useInstances()
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")
  const [kind, setKind] = useState<(typeof KINDS)[number]>("task")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!open) return
    setTitle("")
    setBody("")
    setKind("task")
    setError(null)
  }, [open])
  if (!open) return null
  const filedTitle = () => {
    if (Platform.OS === "web") {
      const node = document.getElementById("composer-title")
      if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) return node.value.trim()
    }
    return title.trim()
  }
  const submit = async () => {
    const nextTitle = filedTitle()
    if (busy || !nextTitle) return
    setBusy(true)
    setError(null)
    try {
      const result = await client.postAction({ action: "file", kind, title: nextTitle, ...(body.trim() ? { body: body.trim() } : {}) })
      const failed = actionErrorMessage(result)
      if (failed) setError(`Could not file: ${failed}`)
      else onClose()
    } catch (reason) {
      setError(`Could not file: ${reason instanceof Error ? reason.message : "request failed"}`)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onClose={onClose} title="New card" testID="composer">
      <TextInput
        nativeID="composer-title"
        autoFocus
        value={title}
        onChangeText={setTitle}
        accessibilityLabel="Title"
        placeholder="Title"
        placeholderTextColor={theme.colors.ink3}
        style={{ borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.radius.control, padding: theme.space[2], color: theme.colors.ink, fontFamily: theme.fonts.sans }}
      />
      <View accessibilityLabel="Kind" style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2], marginTop: theme.space[2] }}>
        {KINDS.map((id) => (
          <Pressable key={id} accessibilityRole="button" accessibilityState={{ selected: kind === id }} aria-pressed={kind === id} onPress={() => setKind(id)}>
            <Text style={{ color: kind === id ? theme.colors.accent : theme.colors.ink2, fontFamily: theme.fonts.sans }}>{id}</Text>
          </Pressable>
        ))}
      </View>
      <TextInput
        value={body}
        onChangeText={setBody}
        accessibilityLabel="Details"
        placeholder="Details"
        placeholderTextColor={theme.colors.ink3}
        multiline
        style={{ marginTop: theme.space[2], minHeight: 72, borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.radius.control, padding: theme.space[2], color: theme.colors.ink, fontFamily: theme.fonts.sans }}
      />
      {error ? <Text accessibilityRole="alert" style={{ color: theme.colors.danger, fontFamily: theme.fonts.sans, marginTop: theme.space[2] }}>{error}</Text> : null}
      {Platform.OS === "web" && error ? <p role="alert">{error}</p> : null}
      <View style={{ marginTop: theme.space[3] }}>
        {Platform.OS === "web" ? (
          <button type="button" disabled={busy} onClick={() => { void submit() }}>Create</button>
        ) : (
          <Button disabled={busy} onPress={() => { void submit() }}>Create</Button>
        )}
      </View>
    </Dialog>
  )
}
