import type { ReactNode } from "react"
import { Text, View } from "react-native"
import { useTheme } from "../../../theme"
import { Button } from "../button"
import { Card } from "../card"
import { feedbackStyles } from "./feedback-style"

export type EmptyStateProps = { title: string; body?: string; action?: ReactNode; testID?: string }

export function EmptyState({ title, body, action, testID }: EmptyStateProps) {
  const { theme } = useTheme()
  const look = feedbackStyles(theme)
  return (
    <View testID={testID} style={look.state}>
      <Text accessibilityRole="header" aria-level={2} style={look.title}>{title}</Text>
      {body ? <Text style={look.body}>{body}</Text> : null}
      {action}
    </View>
  )
}

export type ErrorStateProps = { title?: string; message: string; onRetry?: () => void; testID?: string }

export function ErrorState({ title = "Something went wrong", message, onRetry, testID }: ErrorStateProps) {
  const { theme } = useTheme()
  const look = feedbackStyles(theme)
  return (
    <Card tone="danger">
      <View testID={testID} accessibilityRole="alert" style={{ ...look.state, paddingVertical: theme.space[4] }}>
        <Text style={look.title}>{title}</Text>
        <Text style={look.body}>{message}</Text>
        {onRetry ? <Button variant="secondary" onPress={onRetry}>Retry</Button> : null}
      </View>
    </Card>
  )
}
