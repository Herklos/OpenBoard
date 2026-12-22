import { useState } from "react"
import { Pressable, ScrollView, Text, View } from "react-native"
import type { SessionLogEntry } from "../activity/model"
import { formatDurationMs } from "../activity/model"
import { useTheme, useViewport } from "../theme"
import { teamStyles } from "./styles"

type Tool = Extract<SessionLogEntry, { kind: "tool" }>
const VERB: Record<string, [done: string, running: string]> = {
  read: ["Read", "Reading"], edit: ["Edited", "Editing"], write: ["Wrote", "Writing"], patch: ["Patched", "Patching"], bash: ["Ran", "Running"],
  grep: ["Searched", "Searching"], glob: ["Found", "Finding"], webfetch: ["Fetched", "Fetching"], task: ["Asked a helper", "Asking a helper"], todowrite: ["Updated plan", "Updating plan"],
}
export type DiffLine = { sign: "+" | "-" | " "; no: number; text: string }

/** Unified diff to rows. Unknown headers are dropped; numbers restart at each hunk. */
export function parseDiff(diff: string): DiffLine[] {
  const out: DiffLine[] = []
  let from = 1, to = 1
  for (const line of diff.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line)
    if (hunk) { from = Number(hunk[1]); to = Number(hunk[2]); continue }
    if (/^(---|\+\+\+|diff |index )/.test(line)) continue
    if (line.startsWith("+")) out.push({ sign: "+", no: to++, text: line.slice(1) })
    else if (line.startsWith("-")) out.push({ sign: "-", no: from++, text: line.slice(1) })
    else if (line.startsWith(" ")) { out.push({ sign: " ", no: to++, text: line.slice(1) }); from++ }
  }
  return out
}

/** Failed and running calls start open; everything else starts closed. */
export function ToolCallCard({ entry, first = false }: { entry: Tool; first?: boolean }) {
  const { theme } = useTheme(), vp = useViewport()
  const s = teamStyles(theme, vp), c = theme.colors
  const running = entry.status === "running", failed = entry.status === "error" || (entry.exit ?? 0) !== 0
  const [picked, setPicked] = useState<boolean | null>(null)
  const open = picked ?? (running || failed)
  const verb = (VERB[entry.tool] ?? [entry.tool, entry.tool])[running ? 1 : 0]
  const target = entry.cmd ?? entry.target ?? "", rows = entry.diff ? parseDiff(entry.diff) : []
  const adds = rows.filter((l) => l.sign === "+").length, dels = rows.filter((l) => l.sign === "-").length
  const body = Boolean(entry.output || rows.length || entry.err)
  const time = typeof entry.ms === "number" ? formatDurationMs(entry.ms) : ""
  const state = running ? "running" : failed ? "failed" : "done"
  return (
    <View style={first ? null : s.toolRule}>
      <Pressable
        accessibilityRole={body ? "button" : undefined} accessibilityLabel={`${verb} ${target}, ${state}`} accessibilityState={body ? { expanded: open } : undefined}
        disabled={!body} onPress={() => setPicked(!open)} style={({ pressed }) => [s.toolRow, pressed && s.toolRowHover]}>
        <Text style={s.toolVerb}>{verb}</Text>
        <Text numberOfLines={1} ellipsizeMode="middle" style={s.toolTarget}>{target}</Text>
        {rows.length ? <Text style={s.toolMeta}><Text style={{ color: c.ok }}>+{adds}</Text>{dels ? <Text style={{ color: c.danger }}> −{dels}</Text> : null}</Text> : null}
        {typeof entry.exit === "number" ? <Text style={[s.toolMeta, failed && { color: c.danger }]}>exit {entry.exit}</Text> : null}
        {vp.isPhone ? null : <Text style={s.toolMeta}>{time}</Text>}
      </Pressable>
      {body && open ? (
        <View style={s.toolPanel}>
          {entry.err ? <Text selectable style={[s.codeText, { color: c.danger }]}>{entry.err}</Text> : null}
          {rows.length ? (
            <ScrollView horizontal style={s.code}><View style={{ minWidth: "100%", paddingVertical: theme.space[2] }}>
              {rows.map((line, i) => (
                <View key={i} accessible accessibilityLabel={`${line.sign === "+" ? "added" : line.sign === "-" ? "removed" : "line"} ${line.no}: ${line.text}`} style={[s.diffLine, line.sign === "+" && s.diffAdd, line.sign === "-" && s.diffDel]}>
                  <Text style={s.diffNo}>{line.no}</Text>
                  <Text style={[s.diffSign, { color: line.sign === "+" ? c.ok : c.danger }]}>{line.sign === "-" ? "−" : line.sign}</Text>
                  <Text selectable style={s.codeText}>{line.text}</Text>
                </View>
              ))}
            </View></ScrollView>
          ) : null}
          {entry.output ? <ScrollView horizontal style={[s.code, { maxHeight: 320 }]}><Text selectable style={[s.codeText, { padding: theme.space[3] }]}>{entry.output}</Text></ScrollView> : null}
        </View>
      ) : null}
    </View>
  )
}
