import { domClass } from "../../../web-attrs"
import type { ReactNode } from "react"
import { ScrollView, Text, View } from "react-native"
import type { PageWidth } from "./page-style"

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
  const measure = width === "narrow" ? "measure form" : width === "full" ? "" : "measure"
  const header = title || actions ? (
    <View ref={domClass("page-head")}>
      <View>
        {title ? <Text accessibilityRole="header" aria-level={1}>{title}</Text> : null}
        {subtitle ? <Text>{subtitle}</Text> : null}
      </View>
      {actions ? <View ref={domClass("acts")}>{actions}</View> : null}
    </View>
  ) : null
  const body = (
    <View testID={testID} ref={domClass(["ob-page-body", measure].filter(Boolean).join(" "))}>
      {header}
      <View>{children}</View>
    </View>
  )
  return scrollable ? <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }}>{body}</ScrollView> : <View style={{ flex: 1 }}>{body}</View>
}
