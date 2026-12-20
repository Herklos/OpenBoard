import { useState } from "react"
import { Pressable, ScrollView, Text, View } from "react-native"
import { Button, Dialog, Pill } from "../components/ui"
import { useTheme, useViewport } from "../theme"
import { formatCostUsd, formatDurationMs, parseSessionLogEntries, type SessionLogEntry } from "./model"
import { useSessionLog } from "./use-activity-data"

function gateCopy(gates: { text: boolean; reasoning: boolean; output: boolean }): string {
  const hidden = [
    gates.text ? "" : "agent messages",
    gates.reasoning ? "" : "thinking",
    gates.output ? "" : "tool output",
  ].filter(Boolean)
  return hidden.length ? `Hidden: ${hidden.join(", ")}.` : ""
}

export function SessionLogSheet({ sessionId, onClose }: { sessionId: string | null; onClose: () => void }) {
  const { theme } = useTheme()
  const { detailMode } = useViewport()
  const log = useSessionLog(sessionId)
  const [openFor, setOpenFor] = useState(sessionId)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  if (openFor !== sessionId) {
    setOpenFor(sessionId)
    setOpen({})
  }
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans }
  const muted = { color: theme.colors.ink2, fontFamily: theme.fonts.sans, fontSize: theme.typography.meta.fontSize, lineHeight: theme.typography.meta.lineHeight }
  const head = log.page?.head
  const entries = parseSessionLogEntries(log.lines)
  const meta = head ? [head.role, head.model, head.state, head.steps ? `${head.steps} steps` : "", typeof head.cost === "number" ? formatCostUsd(head.cost) : ""].filter(Boolean).join(" · ") : ""
  const notice = log.page ? gateCopy(log.page.gates) : ""

  return (
    <Dialog open={sessionId !== null} asSheet={detailMode === "sheet"} onClose={onClose} title={sessionId ? "Session log" : "Log"} testID="session-log">
      <ScrollView style={{ maxHeight: 480 }} contentContainerStyle={{ gap: theme.space[2] }}>
        {meta ? <Text style={muted}>{meta}</Text> : null}
        {log.page?.readOnly ? <Text style={muted}>Thinking and tool output are hidden on read-only links.</Text> : null}
        {notice ? <Text style={muted}>{notice}</Text> : null}
        {log.status === "loading" ? <Text style={muted}>Loading…</Text> : null}
        {log.status === "missing" ? <Text style={ink}>This log is no longer on the board.</Text> : null}
        {log.error ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.colors.danger, fontFamily: theme.fonts.sans }}>{log.error}</Text> : null}
        {entries.map((entry) => (
          <LogEntry key={`${entry.kind}:${entry.id}`} entry={entry} opened={open[`${entry.kind}:${entry.id}`] === true} onToggle={() => {
            const key = `${entry.kind}:${entry.id}`
            setOpen((prev) => ({ ...prev, [key]: !prev[key] }))
          }} />
        ))}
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

function LogEntry({ entry, opened, onToggle }: { entry: SessionLogEntry; opened: boolean; onToggle: () => void }) {
  const { theme } = useTheme()
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans }
  const muted = { color: theme.colors.ink2, fontFamily: theme.fonts.sans, fontSize: theme.typography.meta.fontSize, lineHeight: theme.typography.meta.lineHeight }
  if (entry.kind === "text") return <Text style={ink}>{entry.text}</Text>
  if (entry.kind === "step") {
    const tokens = entry.tokens
    const bits = [`Step ${entry.n}`, tokens?.input ? `${tokens.input} in` : "", tokens?.output ? `${tokens.output} out` : "", typeof entry.cost === "number" ? formatCostUsd(entry.cost) : ""].filter(Boolean)
    return <Text style={muted}>{bits.join(" · ")}</Text>
  }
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
          {entry.err ? <Text style={{ color: theme.colors.danger, fontFamily: theme.fonts.sans }}>{entry.err}</Text> : null}
          {entry.input ? <Text style={muted}>{entry.input}</Text> : null}
          {entry.output ? <Text style={ink}>{entry.output}</Text> : null}
          {entry.diff ? <Text style={muted}>{entry.diff}</Text> : null}
        </View>
      ) : null}
    </View>
  )
}
