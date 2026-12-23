import { useState } from "react"
import { Pressable, ScrollView, Text, View } from "react-native"
import { Button, Dialog, Pill, SkeletonList } from "../components/ui"
import { useTheme, useViewport } from "../theme"
import { formatCostUsd, formatDurationMs, LEGACY_SESSION_NOTICE, parseSessionLogEntries, sessionGateNotice, type SessionLogEntry } from "./model"
import { useSessionLog } from "./use-activity-data"

const stepBits = (entry: Extract<SessionLogEntry, { kind: "step" }>) =>
  [`Step ${entry.n}`, entry.tokens?.input ? `${entry.tokens.input} in` : "", entry.tokens?.output ? `${entry.tokens.output} out` : "", typeof entry.cost === "number" ? formatCostUsd(entry.cost) : ""].filter(Boolean).join(" · ")

export function SessionLogSheet({ sessionId, onClose }: { sessionId: string | null; onClose: () => void }) {
  const { theme } = useTheme()
  const { detailMode } = useViewport()
  const log = useSessionLog(sessionId)
  const [openFor, setOpenFor] = useState(sessionId)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  if (openFor !== sessionId) { setOpenFor(sessionId); setOpen({}) }
  const ink = { color: theme.colors.ink }
  const muted = { color: theme.colors.ink2, fontSize: theme.typography.meta.fontSize, lineHeight: theme.typography.meta.lineHeight }
  const danger = { color: theme.colors.danger }
  const head = log.page?.head
  const entries = parseSessionLogEntries(log.lines)
  const meta = head ? [head.role, head.model, head.state, head.steps ? `${head.steps} steps` : "", typeof head.cost === "number" ? formatCostUsd(head.cost) : ""].filter(Boolean).join(" · ") : ""
  const notice = log.page ? sessionGateNotice(log.page.gates) : ""
  const toggle = (key: string) => setOpen((prev) => ({ ...prev, [key]: !prev[key] }))

  return (
    <Dialog open={sessionId !== null} asSheet={detailMode === "sheet"} onClose={onClose} title={sessionId ? "Session log" : "Log"} testID="session-log">
      <ScrollView style={{ maxHeight: 480, flexGrow: 0 }} contentContainerStyle={{ gap: theme.space[2] }}>
        {meta ? <Text style={muted}>{meta}</Text> : null}
        {log.page?.readOnly ? <Text style={muted}>Thinking and tool output are hidden on read-only links.</Text> : null}
        {log.page?.legacy ? <Text style={muted}>{LEGACY_SESSION_NOTICE}</Text> : null}
        {notice ? <Text style={muted}>{notice}</Text> : null}
        {log.status === "loading" ? <SkeletonList rows={5} /> : null}
        {log.status === "missing" ? <Text style={ink}>This log is no longer on the board.</Text> : null}
        {log.error ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={danger}>{log.error}</Text> : null}
        {entries.map((entry) => {
          const key = `${entry.kind}:${entry.id}`
          return <LogEntry key={key} entry={entry} opened={open[key] === true} onToggle={() => toggle(key)} ink={ink} muted={muted} danger={danger} />
        })}
        {log.page?.capped || entries.some((entry) => entry.kind === "cap") ? (
          <Text style={muted}>Log capped at 2 MB. Later tool calls are listed without output.</Text>
        ) : null}
        <View style={{ flexDirection: "row", gap: theme.space[2] }}>
          <Button size="sm" variant="secondary" disabled={log.loading || log.loadingMore} onPress={log.refresh}>Refresh</Button>
          {log.more ? <Button size="sm" variant="ghost" disabled={log.loading || log.loadingMore} onPress={log.loadMore}>Load more</Button> : null}
        </View>
      </ScrollView>
    </Dialog>
  )
}

function LogEntry({ entry, opened, onToggle, ink, muted, danger }: {
  entry: SessionLogEntry; opened: boolean; onToggle: () => void
  ink: object; muted: object; danger: object
}) {
  const { theme } = useTheme()
  if (entry.kind === "text") return <Text style={ink}>{entry.text}</Text>
  if (entry.kind === "step") return <Text style={muted}>{stepBits(entry)}</Text>
  if (entry.kind === "cap") return null
  if (entry.kind === "reasoning") {
    return (
      <View>
        <Pressable accessibilityRole="button" accessibilityLabel="Toggle reasoning details" accessibilityState={{ expanded: opened }} onPress={onToggle}><Text style={muted}>{opened ? "Hide thinking" : "Thinking"}{typeof entry.ms === "number" ? ` · ${formatDurationMs(entry.ms)}` : ""}</Text></Pressable>
        {opened ? <Text style={ink}>{entry.text}</Text> : null}
      </View>
    )
  }
  const tone = entry.status === "error" ? "danger" : entry.status === "running" ? "warn" : "ok"
  return (
    <View style={{ gap: 4 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Toggle ${entry.tool} details`} accessibilityState={{ expanded: opened }} onPress={onToggle} style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2], alignItems: "center" }}>
        <Pill tone={tone}>{entry.status}</Pill>
        <Text style={ink}>{entry.tool}</Text>
        {entry.target ? <Text style={muted}>{entry.target}</Text> : null}
        {typeof entry.ms === "number" ? <Text style={muted}>{formatDurationMs(entry.ms)}</Text> : null}
      </Pressable>
      {opened ? (
        <View style={{ gap: 4 }}>
          {typeof entry.exit === "number" ? <Text style={muted}>exit {entry.exit}</Text> : null}
          {entry.err ? <Text style={danger}>{entry.err}</Text> : null}
          {entry.cmd ? <Text style={muted}>{entry.cmd}</Text> : null}
          {entry.input ? <Text style={muted}>{entry.input}</Text> : null}
          {entry.output ? <Text style={ink}>{entry.output}</Text> : null}
          {entry.diff ? <Text style={muted}>{entry.diff}</Text> : null}
        </View>
      ) : null}
    </View>
  )
}
