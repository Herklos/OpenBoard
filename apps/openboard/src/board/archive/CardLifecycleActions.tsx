import { useState } from "react"
import { Text, View } from "react-native"
import { Button, Dialog } from "../../components/ui"
import { useTheme } from "../../theme"

export function CardLifecycleActions({
  cardId,
  title,
  archived,
  running,
  write,
  busy,
  onAction,
  onDeleted,
}: {
  cardId: string
  title: string
  archived: boolean
  running: boolean
  write: boolean
  busy: boolean
  onAction: (action: "archive_card" | "unarchive_card" | "delete_card", body?: Record<string, unknown>) => Promise<boolean>
  onDeleted?: () => void
}) {
  const { theme } = useTheme()
  const [confirmDelete, setConfirmDelete] = useState(false)
  if (!write) return null
  const disabled = busy || running
  const runDelete = async () => {
    const ok = await onAction("delete_card", { confirm: true })
    if (ok) {
      setConfirmDelete(false)
      onDeleted?.()
    }
  }
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2], alignItems: "center", justifyContent: "space-between" }}>
      <Button
        variant="secondary"
        size="sm"
        disabled={disabled}
        onPress={() => void onAction(archived ? "unarchive_card" : "archive_card")}
      >
        {archived ? "Restore" : "Archive"}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        disabled={disabled}
        onPress={() => setConfirmDelete(true)}
      >
        <Text style={{ color: theme.colors.danger, fontSize: 13, fontWeight: "500" }}>Delete</Text>
      </Button>
      <Dialog open={confirmDelete} title={`Delete ${cardId}?`} onClose={() => setConfirmDelete(false)}>
        <View style={{ gap: theme.space[3] }}>
          <Text style={{ color: theme.colors.ink, fontSize: theme.typography.body.fontSize }}>
            {`Permanently delete ${cardId}${title ? ` (${title})` : ""}? This removes the card and cleans up references to it.`}
          </Text>
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: theme.space[2] }}>
            <Button variant="secondary" size="sm" onPress={() => setConfirmDelete(false)}>Cancel</Button>
            <Button variant="danger" size="sm" disabled={busy} onPress={() => void runDelete()}>Delete permanently</Button>
          </View>
        </View>
      </Dialog>
    </View>
  )
}
