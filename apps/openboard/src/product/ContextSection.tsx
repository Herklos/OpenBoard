import { useRef, useState } from "react"
import { Platform, Text, TextInput, View } from "react-native"
import type { ContextNote, ContextPayload, ContextSuggestion, RuleItem } from "@openboard/api"
import { Button, Card, Dialog } from "../components/ui"
import { useTheme } from "../theme"
import { ContextDraftPanels } from "./ContextDraft"
import { PitchEditor } from "./PitchEditor"
import { ruleStatusMark, suggestionSummary } from "./model"
import { contextNoteMode } from "./pitch-model"
import { textOf, type ContextExtra } from "./context-model"

export function ContextSection({ context, rules, ruleSuggestions, ruleRefused, writeMode, busyId, actionError, onDecide, onDeleteNote, onSaved }: {
  context: (ContextPayload & ContextExtra) | null
  rules: RuleItem[]
  ruleSuggestions?: ContextSuggestion[]
  ruleRefused?: ContextSuggestion[]
  writeMode: boolean
  busyId?: string | null
  actionError?: string | null
  onDecide: (id: string, action: "suggestion.approve" | "suggestion.refuse") => void
  onDeleteNote?: (id: string) => void
  onSaved?: () => void
}) {
  const { theme } = useTheme()
  const [draftError, setDraftError] = useState("")
  const [pending, setPending] = useState<ContextNote | null>(null)
  const deleteOpener = useRef<HTMLButtonElement | null>(null)
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans }
  const muted = { color: theme.colors.ink2, fontFamily: theme.fonts.sans }
  const pendingRows = (context?.suggestions ?? []).filter((row) => row.status === "pending" || row.status === "revising")
  const loaded = context !== null
  const empty = !textOf(context?.pitch) && !textOf(context?.stage) && !textOf(context?.focus) && !textOf(context?.guidance)
  const draft = context?.draft ?? null
  const stale = context?.stale && typeof context.stale.reason === "string" ? context.stale : null
  const scan = context?.scan ?? { state: "idle" }
  const scanPending = scan.state === "queued" || scan.state === "running" || draft?.status === "generating"
  const noteField = {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.control,
    padding: theme.space[2],
    color: theme.colors.ink,
    fontFamily: theme.fonts.sans,
    minHeight: 64,
  }
  const notes = context?.notes ?? []
  const remove = () => {
    if (!pending) return
    const id = pending.id
    setPending(null)
    onDeleteNote?.(id)
  }

  return (
    <View style={{ gap: theme.space[2] }} {...{ dataSet: { context: "1" } }}>
      {Platform.OS === "web" ? (
        <div data-context>
          {writeMode ? null : (
            <p className="callout context-banner" role="note">
              <span className="callout-title"><strong>Read-only link</strong></span>
              <span>Read-only link: this page was opened with --read-only.</span>
            </p>
          )}
          <ContextDraftPanels
            write={writeMode}
            empty={empty}
            loaded={loaded}
            stale={stale}
            draft={draft}
            scan={scan}
            pending={scanPending && draft?.status !== "ready"}
            onError={setDraftError}
            onSettled={() => onSaved?.()}
          />
          {draftError ? <p role="alert">{draftError}</p> : null}
          <PitchEditor context={context} writeMode={writeMode} onSaved={() => onSaved?.()} />
          <section className="card context-notes">
            <div className="note-head"><h2>Agent notes</h2><span className="count">{notes.length} of 5</span></div>
            {notes.length >= 5 ? <p className="callout callout-warn">5 of 5 notes. Agents are told to ask you to delete one before they write a new note.</p> : null}
            {notes.length === 0 ? <p className="empty">No agent notes yet.</p> : (
              <ul className="note-list">
                {notes.map((note) => (
                  <li className="note-row" key={note.id} data-note={note.id}>
                    <div>
                      <strong>{note.title}</strong>
                      <div className="meta">{note.author} · {note.date}</div>
                      {contextNoteMode(writeMode) === "edit" ? (
                        <textarea aria-label={`Note ${note.title}`} data-note-edit={note.id} defaultValue={note.text} style={noteField as never} />
                      ) : <p className="clamp">{note.text}</p>}
                      {contextNoteMode(writeMode) === "edit" ? (
                        <span data-note-delete={note.id}>
                          <button type="button" aria-label={`Delete note ${note.title}`} disabled={Boolean(busyId)} onClick={(event) => { if (!busyId) { deleteOpener.current = event.currentTarget; event.currentTarget.focus(); setPending(note) } }}>Delete</button>
                        </span>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <Dialog open={Boolean(pending)} onClose={() => { const node = deleteOpener.current; setPending(null); queueMicrotask(() => node?.focus()) }} title="Delete note?" className="dialog" focusSelector='[aria-label="Cancel"]'>
            <p>{pending ? `“${pending.title}” by ${pending.author}, ${pending.date}. Agents will no longer read it. This cannot be undone.` : ""}</p>
            <div className="dialog-actions">
              <button type="button" aria-label="Cancel" onClick={() => { const node = deleteOpener.current; setPending(null); queueMicrotask(() => node?.focus()) }}>Cancel</button>
              <button type="button" className="btn btn-danger" aria-label="Delete note" onClick={remove}>Delete note</button>
            </div>
          </Dialog>
        </div>
      ) : (
        <>
          {writeMode ? null : <Text style={muted}>Read-only link: this page was opened with --read-only.</Text>}
          <Card><PitchEditor context={context} writeMode={writeMode} onSaved={() => onSaved?.()} /></Card>
          <Card>
            <Text style={{ ...ink, fontWeight: "700" }}>Notes</Text>
            {notes.map((note) => (
              <View key={note.id} {...{ dataSet: { note: note.id } }} style={{ gap: theme.space[1] }}>
                <Text style={ink}>{`${note.title} · ${note.author ?? ""} · ${note.date ?? ""}`}</Text>
                {contextNoteMode(writeMode) === "edit" ? (
                  <TextInput accessibilityLabel={`Note ${note.title}`} editable multiline defaultValue={note.text} style={noteField} />
                ) : <Text style={ink}>{note.text}</Text>}
                {contextNoteMode(writeMode) === "edit" ? (
                  <View {...{ dataSet: { noteDelete: note.id } }}>
                    <Button size="sm" variant="secondary" disabled={Boolean(busyId)} accessibilityLabel={`Delete note ${note.title}`} onPress={() => { if (!busyId) onDeleteNote?.(note.id) }}>Delete</Button>
                  </View>
                ) : null}
              </View>
            ))}
            {notes.length ? null : <Text style={muted}>No notes.</Text>}
          </Card>
        </>
      )}
      <Card>
        <Text style={{ ...ink, fontWeight: "700" }}>Pending suggestions</Text>
        {actionError ? <Text accessibilityRole="alert" style={{ color: theme.colors.danger }}>{actionError}</Text> : null}
        {pendingRows.map((row) => {
          const busy = Boolean(busyId)
          return (
            <View key={row.id}>
              <Text style={ink}>{suggestionSummary(row)}</Text>
              {writeMode ? <View style={{ flexDirection: "row", gap: 8 }}><Button size="sm" disabled={busy} onPress={() => { if (!busy) onDecide(row.id, "suggestion.approve") }}>Accept</Button><Button size="sm" variant="secondary" disabled={busy} onPress={() => { if (!busy) onDecide(row.id, "suggestion.refuse") }}>Refuse</Button></View> : <Text style={muted}>Read-only.</Text>}
            </View>
          )
        })}
        {pendingRows.length ? null : <Text style={muted}>No pending suggestions.</Text>}
      </Card>
      {(context?.refused ?? []).length ? <Card><Text style={{ ...ink, fontWeight: "700" }}>Refused</Text>{context?.refused?.map((row) => <Text key={row.id} style={muted}>{suggestionSummary(row)}</Text>)}</Card> : null}
      <Card>
        <Text style={{ ...ink, fontWeight: "700" }}>Rule suggestions</Text>
        {(ruleSuggestions ?? []).map((row) => {
          const busy = Boolean(busyId)
          return (
            <View key={row.id}>
              <Text style={ink}>{suggestionSummary(row)}</Text>
              {writeMode ? <View style={{ flexDirection: "row", gap: 8 }}><Button size="sm" disabled={busy} onPress={() => { if (!busy) onDecide(row.id, "suggestion.approve") }}>Accept</Button><Button size="sm" variant="secondary" disabled={busy} onPress={() => { if (!busy) onDecide(row.id, "suggestion.refuse") }}>Refuse</Button></View> : <Text style={muted}>Read-only.</Text>}
            </View>
          )
        })}
        {(ruleSuggestions ?? []).length ? null : <Text style={muted}>No rule suggestions.</Text>}
      </Card>
      {(ruleRefused ?? []).length ? <Card><Text style={{ ...ink, fontWeight: "700" }}>Refused rules</Text>{ruleRefused?.map((row) => <Text key={row.id} style={muted}>{suggestionSummary(row)}</Text>)}</Card> : null}
      <Card>
        <Text style={{ ...ink, fontWeight: "700" }}>Rules</Text>
        {rules.map((rule) => (
          <Text key={rule.id} style={ink}>{`${rule.id} ${rule.text} ${ruleStatusMark(rule.status)}${rule.note ? ` · ${rule.note}` : ""}`}</Text>
        ))}
        {rules.length ? null : <Text style={muted}>No rules.</Text>}
      </Card>
    </View>
  )
}
