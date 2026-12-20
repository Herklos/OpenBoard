import { useState } from "react"
import { Pressable, ScrollView, Text, View } from "react-native"
import { Button, Dialog, Pill } from "../components/ui"
import { useTheme } from "../theme"

type Option = { id: string; label: string; meta?: string }

function Rows({ options, selected, onApply, onClose }: {
  options: Option[]
  selected: string[]
  onApply: (next: string[]) => void
  onClose: () => void
}) {
  const { theme } = useTheme()
  const [draft, setDraft] = useState(selected)
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans, fontSize: theme.typography.body.fontSize }
  const meta = { color: theme.colors.ink3, fontFamily: theme.fonts.sans, fontSize: theme.typography.meta.fontSize }
  return (
    <View style={{ gap: theme.space[3], maxHeight: 420 }}>
      <ScrollView>
        {options.map((option) => {
          const checked = draft.includes(option.id)
          return (
            <Pressable
              key={option.id}
              accessibilityRole="checkbox"
              accessibilityState={{ checked }}
              accessibilityLabel={option.label}
              aria-checked={checked}
              {...{ dataSet: { option: option.id } }}
              onPress={() => setDraft(checked ? draft.filter((id) => id !== option.id) : [...draft, option.id])}
              style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: theme.space[2], gap: theme.space[2] }}
            >
              <Text style={{ ...ink, flex: 1 }}>{option.label}</Text>
              {option.meta ? <Text style={meta}>{option.meta}</Text> : null}
              <Pill tone={checked ? "accent" : "neutral"}>{checked ? "On" : "Off"}</Pill>
            </Pressable>
          )
        })}
      </ScrollView>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: theme.space[2] }}>
        <Button variant="secondary" size="sm" onPress={() => setDraft([])}>Clear</Button>
        <Pressable accessibilityRole="button" {...{ dataSet: { apply: "1" } }} onPress={() => { onApply(draft); onClose() }}><Text style={ink}>Apply</Text></Pressable>
      </View>
    </View>
  )
}

export function FilterPickerDialog({ open, title, options, selected, onApply, onClose }: {
  open: boolean
  title: string
  options: Option[]
  selected: string[]
  onApply: (next: string[]) => void
  onClose: () => void
}) {
  return (
    <Dialog open={open} title={title} onClose={onClose} testID="filter-dialog">
      {open ? <Rows options={options} selected={selected} onApply={onApply} onClose={onClose} /> : null}
    </Dialog>
  )
}
