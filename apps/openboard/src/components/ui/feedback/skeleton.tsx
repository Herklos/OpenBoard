import type { ReactNode } from "react"
import { View, type DimensionValue } from "react-native"
import { useTheme } from "../../../theme"
import { Card } from "../card"
import { feedbackStyles, textLineWidth } from "./feedback-style"
import { Shimmer } from "./shimmer"

export type SkeletonProps = { width?: DimensionValue; height?: number; radius?: number }

export function Skeleton({ width = "100%", height = 12, radius }: SkeletonProps) {
  const { theme } = useTheme()
  const { block } = feedbackStyles(theme)
  return <Shimmer style={{ ...block, width, height, ...(radius === undefined ? {} : { borderRadius: radius }) }} />
}

function Busy({ children, gap = 0 }: { children: ReactNode; gap?: number }) {
  return (
    <View accessibilityRole="progressbar" accessibilityLabel="Loading" aria-busy accessibilityState={{ busy: true }} style={{ gap, width: "100%" }}>
      {children}
    </View>
  )
}

function Lines({ lines }: { lines: number }) {
  const { theme } = useTheme()
  return (
    <View style={{ gap: theme.space[2] }}>
      {Array.from({ length: lines }, (_, index) => <Skeleton key={index} width={textLineWidth(index, lines)} />)}
    </View>
  )
}

export function SkeletonText({ lines = 3 }: { lines?: number }) {
  return <Busy><Lines lines={lines} /></Busy>
}

export function SkeletonCard({ lines = 2 }: { lines?: number }) {
  const { theme } = useTheme()
  return (
    <Busy>
      <Card>
        <View style={{ gap: theme.space[3] }}>
          <Skeleton width="40%" height={16} />
          <Lines lines={lines} />
        </View>
      </Card>
    </Busy>
  )
}

export function SkeletonList({ rows = 4 }: { rows?: number }) {
  const { theme } = useTheme()
  return (
    <Busy gap={theme.space[3]}>
      {Array.from({ length: rows }, (_, index) => (
        <View key={index} style={{ flexDirection: "row", alignItems: "center", gap: theme.space[3] }}>
          <Skeleton width={32} height={32} radius={16} />
          <View style={{ flex: 1 }}><Lines lines={2} /></View>
        </View>
      ))}
    </Busy>
  )
}

export function SkeletonBoard({ columns = 3, cards = 3 }: { columns?: number; cards?: number }) {
  const { theme } = useTheme()
  return (
    <Busy>
      <View style={{ flexDirection: "row", gap: theme.space[4] }}>
        {Array.from({ length: columns }, (_, column) => (
          <View key={column} style={{ flex: 1, minWidth: 0, gap: theme.space[3] }}>
            <Skeleton width="50%" height={16} />
            {Array.from({ length: cards }, (_, card) => (
              <Card key={card} padding="compact"><Lines lines={2} /></Card>
            ))}
          </View>
        ))}
      </View>
    </Busy>
  )
}
