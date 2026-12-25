import { useState } from "react"
import { Text, View } from "react-native"
import { Button, Card, Dialog, EmptyState, ErrorState, Input, Page, SegmentedControl, SkeletonList } from "../components/ui"
import { isOfflineStatus, offlinePageCopy } from "../components/ui/feedback/offline"
import { useInstances } from "../instances/context"
import { useTheme, useViewport } from "../theme"
import { filterActiveFiles, filterArchivedFiles, formatBytes, type FilesTab } from "./model"
import { useFilesData } from "./use-files-data"

type DeleteTarget = { kind: "active"; path: string } | { kind: "archived"; id: string; path: string }

export function FilesView() {
  const { theme } = useTheme()
  const { isPhone } = useViewport()
  const { status } = useInstances()
  const offline = isOfflineStatus(status)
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

  const rows = tab === "active"
    ? active.map((file) => ({ key: file.path, path: file.path, area: file.area, bytes: file.bytes, target: { kind: "active" as const, path: file.path } }))
    : archived.map((file) => ({ key: file.id, path: file.originalPath, area: file.area, bytes: file.bytes, target: { kind: "archived" as const, id: file.id, path: file.originalPath } }))

  return (
    <View style={{ flex: 1 }}>
      <Page title="Files" width="wide">
        <View style={{ gap: theme.space[3] }}>
          <View style={{ flexDirection: isPhone ? "column" : "row", alignItems: isPhone ? "stretch" : "center", gap: theme.space[3] }}>
            <SegmentedControl
              accessibilityLabel="Files tab"
              value={tab}
              onChange={setTab}
              options={[
                { value: "active", label: `Active (${data?.files.length ?? 0})` },
                { value: "archived", label: `Archived (${data?.archived.length ?? 0})` },
              ]}
            />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Input
                value={q}
                onChangeText={setQ}
                accessibilityLabel="Filter files by path"
                placeholder="Filter files by path"
              />
            </View>
          </View>

          {error && !data ? (
            offline
              ? ((q) => <EmptyState title={q.title} body={q.body} />)(offlinePageCopy({ hasLoaded: false }))
              : <ErrorState message={error} onRetry={refresh} />
          ) : loading && !data ? (
            <SkeletonList rows={5} />
          ) : (
            <>
              {error && !offline ? <ErrorState message={error} onRetry={refresh} /> : null}
              {rows.length === 0 ? (
                error ? null : (
                  <EmptyState
                    title={tab === "active" ? "No matching files" : "No archived files"}
                    body={q ? "Try adjusting your path filter." : tab === "active" ? "Files tracked by this board will appear here." : "Archived files can be restored here."}
                    action={q ? <Button variant="secondary" size="sm" onPress={() => setQ("")}>Clear filter</Button> : undefined}
                  />
                )
              ) : (
            <View style={{ gap: theme.space[2] }}>
              {rows.map((row) => (
                <Card key={row.key} padding="compact">
                  <View style={{ flexDirection: isPhone ? "column" : "row", alignItems: isPhone ? "stretch" : "center", justifyContent: "space-between", gap: theme.space[2] }}>
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text
                        numberOfLines={1}
                        ellipsizeMode="middle"
                        style={{ ...ink, fontFamily: theme.fonts.mono }}
                      >
                        {row.path}
                      </Text>
                      <Text style={meta}>{`${row.area} · ${formatBytes(row.bytes)}`}</Text>
                    </View>
                    {write ? (
                      <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space[2], alignSelf: isPhone ? "flex-start" : "center", flexShrink: 0 }}>
                        {(() => {
                          const target = row.target
                          return target.kind === "active" ? (
                            <Button variant="secondary" size="sm" disabled={busyKey !== null} onPress={() => { void archive(target.path) }}>Archive</Button>
                          ) : (
                            <Button variant="secondary" size="sm" disabled={busyKey !== null} onPress={() => { void restore(target.id) }}>Restore</Button>
                          )
                        })()}
                        <Button
                          variant="ghost"
                          size="sm"
                          accessibilityLabel="Delete"
                          disabled={busyKey !== null}
                          onPress={() => setConfirm(row.target)}
                        >
                          <Text style={{ color: theme.colors.danger, fontSize: theme.typography.meta.fontSize, fontWeight: "600" }}>Delete</Text>
                        </Button>
                      </View>
                    ) : null}
                  </View>
                </Card>
                ))}
              </View>
              )}
            </>
          )}
        </View>
      </Page>
      <Dialog open={confirm !== null} title="Delete file permanently?" onClose={() => setConfirm(null)}>
        <View style={{ gap: theme.space[3] }}>
          <Text style={ink}>{confirm ? `Permanently delete ${confirm.path}? This cannot be undone.` : ""}</Text>
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: theme.space[2] }}>
            <Button variant="secondary" size="sm" onPress={() => setConfirm(null)}>Cancel</Button>
            <Button variant="danger" size="sm" disabled={busyKey !== null} onPress={() => { void doDelete() }}>Delete permanently</Button>
          </View>
        </View>
      </Dialog>
    </View>
  )
}
