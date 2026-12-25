import { Pressable, Text, View } from "react-native"
import { domClass, webAttrs } from "../web-attrs"

export function AgentsToggle({ open, onPress, dot, count = 0, compact = false }: {
  open: boolean
  onPress: () => void
  dot?: "ok" | "warn" | "danger" | null
  count?: number
  compact?: boolean
}) {
  const label = count > 0 ? `Agents ${count}` : "Agents"
  return (
    <Pressable
      onPress={onPress}
      testID="agents-rail-toggle"
      ref={domClass("agents-pill ob-agents ob-nav")}
      role="button"
      aria-label={label}
      aria-expanded={open}
      aria-controls="agents-rail"
      {...webAttrs({ title: open ? "Hide Agents sidebar (a)" : "Show Agents sidebar (a)" })}
    >
      <Text aria-hidden ref={domClass("agents-pill-mark")}>{"🤖"}</Text>
      {!compact ? <Text numberOfLines={1} ref={domClass("agents-pill-label")}>Agents</Text> : null}
      {dot ? <View ref={domClass("agents-pill-dot")} {...webAttrs({ dataSet: { tone: dot } })} /> : null}
      {count > 0 ? <Text>{count}</Text> : null}
    </Pressable>
  )
}
