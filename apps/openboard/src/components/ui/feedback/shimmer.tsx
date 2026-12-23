import type { ReactNode } from "react"
import { View, type ViewStyle } from "react-native"
import { webAttrs } from "../../../web-attrs"
import { shimmerWeb } from "./feedback-style"

export function Shimmer({ style, children }: { style?: ViewStyle | ViewStyle[]; children?: ReactNode }) {
  return <View {...webAttrs({ dataSet: { skeleton: "" } })} aria-hidden style={[shimmerWeb as ViewStyle, style]}>{children}</View>
}
