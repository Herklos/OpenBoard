import { useState } from "react"
import { Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native"
import { Button, Card, Dialog, Pill } from "../components/ui"
import { useTheme } from "../theme"
import { filterActiveFiles, filterArchivedFiles, formatBytes, type FilesTab } from "./model"
import { useFilesData } from "./use-files-data"

type DeleteTarget = { kind: "active"; path: string } | { kind: "archived"; id: string; path: string }

export function FilesView() {
  const { theme } = useTheme()
  const { data, loading, error, busyKey, refresh, archive, restore, removeActive, removeArchived } = useFilesData()
  const [tab, setTab] = useState<FilesTab>("active")
  const [q, setQ] = useState("")
  const [confirm, setConfirm] = useState<DeleteTarget | null>(null)
  const write = data?.write === true
  const active = filterActiveFiles(data?.files ?? [], q)
  const archived = filterArchivedFiles(data?.archived ?? [], q)
  const ink = { color: theme.colors.ink, fontSize: theme.typography.body.fontSize }
  const meta = { color: theme.colors.ink2, fontSize: theme.typography.meta.fontSize }

  const doDelete = async () => {
    if (!confirm) return
    const ok = confirm.kind === "active" ? await removeActive(confirm.path) : await removeArchived(confirm.id)
    if (ok) setConfirm(null)
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3], maxWidth: 960, width: "100%", alignSelf: "center" }}>
        {Platform.OS === "web" ? <h1 style={{ color: theme.colors.ink, fontSize: 28, margin: 0 }}>Files</h1> : <Text accessibilityRole="header" style={{ color: theme.colors.ink, fontSize: 28, fontWeight: "700" }}>Files</Text>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2], alignItems: "center" }}>
          <Pressable accessibilityRole="button" accessibilityState={{ selected: tab === "active" }} onPress={() => setTab("active")}>
            <Pill tone={tab === "active" ? "accent" : "neutral"}>{`Active (${data?.files.length ?? 0})`}</Pill>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityState={{ selected: tab === "archived" }} onPress={() => setTab("archived")}>
            <Pill tone={tab === "archived" ? "accent" : "neutral"}>{`Archived (${data?.archived.length ?? 0})`}</Pill>
          </Pressable>
        </View>
        <TextInput
          value={q}
          onChangeText={setQ}
          accessibilityLabel="Filter files by path"
          placeholder="Filter files by path"
          placeholderTextColor={theme.colors.ink3}
          style={{ height: theme.layout.controlH, borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.radius.control, paddingHorizontal: theme.space[3], color: theme.colors.ink, backgroundColor: theme.colors.surface1, fontSize: theme.typography.body.fontSize }}
        />
        {error ? (
          <Card tone="danger" padding="compact">
            <View style={{ gap: theme.space[2] }}>
              <Text style={{ color: theme.colors.danger }}>{error}</Text>
              <Button variant="secondary" size="sm" onPress={refresh}>Retry</Button>
            </View>
          </Card>
        ) : null}
        {loading && !data ? <Text style={meta}>Loading files…</Text> : null}
        {tab === "active" ? (
          <View style={{ gap: theme.space[2] }}>
            {!loading && active.length === 0 ? <Text style={meta}>No matching files.</Text> : null}
            {active.map((file) => (
              <Card key={file.path} padding="compact">
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: theme.space[2] }}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ ...ink, fontFamily: theme.fonts.mono }}>{file.path}</Text>
                    <Text style={meta}>{`${file.area} · ${formatBytes(file.bytes)}`}</Text>
                  </View>
                  {write ? (
                    <View style={{ flexDirection: "row", gap: theme.space[2] }}>
                      <Button variant="secondary" size="sm" disabled={busyKey !== null} onPress={() => void archive(file.path)}>Archive</Button>
                      <Button variant="danger" size="sm" disabled={busyKey !== null} onPress={() => setConfirm({ kind: "active", path: file.path })}>Delete</Button>
                    </View>
                  ) : null}
                </View>
              </Card>
            ))}
          </View>
        ) : (
          <View style={{ gap: theme.space[2] }}>
            {!loading && archived.length === 0 ? <Text style={meta}>No archived files.</Text> : null}
            {archived.map((file) => (
              <Card key={file.id} padding="compact">
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: theme.space[2] }}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ ...ink, fontFamily: theme.fonts.mono }}>{file.originalPath}</Text>
                    <Text style={meta}>{`${file.area} · ${formatBytes(file.bytes)}`}</Text>
                  </View>
                  {write ? (
                    <View style={{ flexDirection: "row", gap: theme.space[2] }}>
                      <Button variant="secondary" size="sm" disabled={busyKey !== null} onPress={() => void restore(file.id)}>Restore</Button>
                      <Button variant="danger" size="sm" disabled={busyKey !== null} onPress={() => setConfirm({ kind: "archived", id: file.id, path: file.originalPath })}>Delete</Button>
                    </View>
                  ) : null}
                </View>
              </Card>
            ))}
          </View>
        )}
      </ScrollView>
      <Dialog open={confirm !== null} title="Delete file permanently?" onClose={() => setConfirm(null)}>
        <View style={{ gap: theme.space[3] }}>
          <Text style={ink}>{confirm ? `Permanently delete ${confirm.path}? This cannot be undone.` : ""}</Text>
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: theme.space[2] }}>
            <Button variant="secondary" size="sm" onPress={() => setConfirm(null)}>Cancel</Button>
            <Button variant="danger" size="sm" disabled={busyKey !== null} onPress={() => void doDelete()}>Delete permanently</Button>
          </View>
        </View>
      </Dialog>
    </View>
  )
}
