import { useState } from "react"
import { Button, Card, Dialog, EmptyState, ErrorState, Input, Page, SegmentedControl, SkeletonList } from "../components/ui"
import { isOfflineStatus, offlinePageCopy } from "../components/ui/feedback/offline"
import { useInstances } from "../instances/context"
import { filterActiveFiles, filterArchivedFiles, formatBytes, splitFilePath, type FilesTab } from "./model"
import { useFilesData } from "./use-files-data"

type DeleteTarget = { kind: "active"; path: string } | { kind: "archived"; id: string; path: string }

export function FilesView() {
  const { status } = useInstances()
  const offline = isOfflineStatus(status)
  const { data, loading, error, busyKey, refresh, archive, restore, removeActive, removeArchived } = useFilesData()
  const [tab, setTab] = useState<FilesTab>("active")
  const [q, setQ] = useState("")
  const [confirm, setConfirm] = useState<DeleteTarget | null>(null)
  const write = data?.write === true
  const active = filterActiveFiles(data?.files ?? [], q)
  const archived = filterArchivedFiles(data?.archived ?? [], q)

  const doDelete = async () => {
    if (!confirm) return
    const ok = confirm.kind === "active" ? await removeActive(confirm.path) : await removeArchived(confirm.id)
    if (ok) setConfirm(null)
  }

  const rows = tab === "active"
    ? active.map((file) => ({ key: file.path, path: file.path, area: file.area, bytes: file.bytes, target: { kind: "active" as const, path: file.path } }))
    : archived.map((file) => ({ key: file.id, path: file.originalPath, area: file.area, bytes: file.bytes, target: { kind: "archived" as const, id: file.id, path: file.originalPath } }))

  return (
    <div data-files="">
      <Page title="Files" width="wide">
        <div className="files-stack">
          <div className="files-toolbar">
            <SegmentedControl
              accessibilityLabel="Files tab"
              value={tab}
              onChange={setTab}
              options={[
                { value: "active", label: `Active (${data?.files.length ?? 0})` },
                { value: "archived", label: `Archived (${data?.archived.length ?? 0})` },
              ]}
            />
            <div className="files-main">
              <Input
                value={q}
                onChangeText={setQ}
                accessibilityLabel="Filter files by path"
                placeholder="Filter files by path"
              />
            </div>
          </div>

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
                <div className="files-list">
                  {rows.map((row) => {
                    const target = row.target
                    const busy = busyKey !== null
                    return (
                      <Card key={row.key} padding="compact">
                        <div className="files-row">
                          <div className="files-pb">
                            <div className="files-path" title={row.path}>{splitFilePath(row.path).map((part, i) => <span key={i}>{part}</span>)}</div>
                            <div className="files-meta">{`${row.area} · ${formatBytes(row.bytes)}`}</div>
                          </div>
                          {write ? (
                            <div className="files-ac">
                              {target.kind === "active" ? (
                                <Button variant="secondary" size="sm" disabled={busy} onPress={() => { void archive(target.path) }}>Archive</Button>
                              ) : (
                                <Button variant="secondary" size="sm" disabled={busy} onPress={() => { void restore(target.id) }}>Restore</Button>
                              )}
                              <Button variant="ghost" size="sm" accessibilityLabel="Delete" disabled={busy} onPress={() => setConfirm(target)}>
                                <span className="files-del">Delete</span>
                              </Button>
                            </div>
                          ) : null}
                        </div>
                      </Card>
                    )
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </Page>
      <Dialog open={confirm !== null} title="Delete file permanently?" onClose={() => setConfirm(null)}>
        <div className="files-dg">
          <div className="files-db">{confirm ? `Permanently delete ${confirm.path}? This cannot be undone.` : ""}</div>
          <div className="files-da">
            <Button variant="secondary" size="sm" onPress={() => setConfirm(null)}>Cancel</Button>
            <Button variant="danger" size="sm" disabled={busyKey !== null} onPress={() => { void doDelete() }}>Delete permanently</Button>
          </div>
        </div>
      </Dialog>
    </div>
  )
}
