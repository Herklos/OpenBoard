import { domClass } from "../../../web-attrs"
import type { ReactNode } from "react"
import { ScrollView, Text, View } from "react-native"
import { useTheme, useViewport } from "../../../theme"
import { textStyle } from "../text-style"
import { pageMetrics, pageTitleStyle, type PageWidth } from "./page-style"

export type PageProps = {
  title?: string
  subtitle?: string
  actions?: ReactNode
  width?: PageWidth
  scrollable?: boolean
  testID?: string
  children?: ReactNode
}

export function Page({ title, subtitle, actions, width = "wide", scrollable = true, testID, children }: PageProps) {
  const { theme } = useTheme()
  const { isPhone } = useViewport()
  const m = pageMetrics(theme, { width, isPhone })
  const header = title || actions ? (
    <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space[3], paddingHorizontal: m.padX, paddingBottom: theme.space[4] }} ref={domClass("page-head")}>
      <View style={{ flex: 1, minWidth: 0, gap: theme.space[1] }}>
        {title ? <Text accessibilityRole="header" aria-level={1} style={pageTitleStyle(theme)}>{title}</Text> : null}
        {subtitle ? <Text style={textStyle(theme, "body", theme.colors.ink2)}>{subtitle}</Text> : null}
      </View>
      {actions ? <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space[2], flexShrink: 0 }} ref={domClass("acts")}>{actions}</View> : null}
    </View>
  ) : null
  const body = (
    <View testID={testID} ref={domClass("ob-page-body")} style={{ width: "100%", maxWidth: m.maxWidth, alignSelf: "stretch", flexGrow: 1, paddingTop: m.padTop, paddingBottom: m.padBottom }}>
      {header}
      <View style={{ flexGrow: 1, paddingHorizontal: m.padX }}>{children}</View>
    </View>
  )
  return scrollable ? <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }}>{body}</ScrollView> : <View style={{ flex: 1 }}>{body}</View>
}
