import { useEffect, useState } from "react"
import { Text, View } from "react-native"
import type { ContextPayload } from "@openboard/api"
import { useTheme } from "../../theme"
import { DRAFT_LABELS, textOf, type ContextExtra, type ContextFields } from "../context-model"

const EMPTY: ContextFields = { pitch: "", stage: "", focus: "", guidance: "" }
const IDS = ["pitch", "focus", "guidance"] as const
type Ctx = ContextPayload & ContextExtra

export function PitchEditor({ context, writeMode: _writeMode }: { context: Ctx | null; writeMode: boolean; onSaved?: (next: Ctx) => void }) {
  const { theme } = useTheme()
  const [fields, setFields] = useState<ContextFields>(EMPTY)
  const ink = { color: theme.colors.ink }
  useEffect(() => {
    if (!context) return
    setFields({ pitch: textOf(context.pitch), stage: textOf(context.stage), focus: textOf(context.focus), guidance: textOf(context.guidance) })
  }, [context])
  return (
    <View style={{ gap: theme.space[2] }}>
      {IDS.map((id) => (
        <View key={id} style={{ gap: theme.space[1] }}>
          <Text style={{ ...ink, fontWeight: "700" }}>{DRAFT_LABELS[id]}</Text>
          <Text style={ink}>{fields[id] || "—"}</Text>
        </View>
      ))}
      <Text style={{ ...ink, fontWeight: "700" }}>Stage</Text>
      <Text style={ink}>{fields.stage || "—"}</Text>
    </View>
  )
}
