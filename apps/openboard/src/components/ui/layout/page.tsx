import { domClass } from "../../../web-attrs"
import type { ReactNode } from "react"
import { Platform, ScrollView, Text, View } from "react-native"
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
    <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: theme.space[3], paddingHorizontal: m.padX, paddingBottom: theme.space[4] }} ref={domClass("ob-page-pad")}>
      <View style={{ flex: 1, minWidth: 0, gap: theme.space[1] }}>
        {title ? <Text accessibilityRole="header" aria-level={1} style={pageTitleStyle(theme)}>{title}</Text> : null}
        {subtitle ? <Text style={textStyle(theme, "body", theme.colors.ink2)}>{subtitle}</Text> : null}
      </View>
      {actions ? <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space[2], flexShrink: 0 }}>{actions}</View> : null}
    </View>
  ) : null
  const body = (
    <View testID={testID} ref={domClass("ob-page-body")} style={{ width: "100%", maxWidth: m.maxWidth, alignSelf: "center", flexGrow: 1, ...(Platform.OS === "web" ? null : { paddingTop: m.padTop, paddingBottom: m.padBottom }) }}>
      {header}
      <View ref={m.bodyPadX ? domClass("ob-page-pad") : undefined} style={{ flexGrow: 1, paddingHorizontal: m.bodyPadX }}>{children}</View>
    </View>
  )
  return scrollable ? (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }}>{body}</ScrollView>
  ) : (
    <View style={{ flex: 1 }}>{body}</View>
  )
}
