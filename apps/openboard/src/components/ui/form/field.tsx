import { createContext, useContext, useId, type ReactNode } from "react"
import { Text, View } from "react-native"
import { useTheme } from "../../../theme"
import { textStyle } from "../text-style"

type FieldContextValue = { labelId: string; messageId: string; invalid: boolean; hasMessage: boolean }

const FieldContext = createContext<FieldContextValue | null>(null)

export function useFieldA11y() {
  const field = useContext(FieldContext)
  if (!field) return {}
  return {
    "aria-labelledby": field.labelId,
    "aria-describedby": field.hasMessage ? field.messageId : undefined,
    "aria-invalid": field.invalid || undefined,
  }
}

export type FieldProps = {
  label: string
  hint?: string
  error?: string
  testID?: string
  children?: ReactNode
}

export function Field({ label, hint, error, testID, children }: FieldProps) {
  const { theme } = useTheme()
  const id = useId()
  const message = error ?? hint
  const value: FieldContextValue = { labelId: `${id}-label`, messageId: `${id}-message`, invalid: Boolean(error), hasMessage: Boolean(message) }
  return (
    <FieldContext.Provider value={value}>
      <View testID={testID} style={{ gap: theme.space[1] }}>
        <Text nativeID={value.labelId} style={textStyle(theme, "meta", theme.colors.ink2, "600")}>{label}</Text>
        {children}
        {message ? (
          <Text nativeID={value.messageId} accessibilityRole={error ? "alert" : undefined} style={textStyle(theme, "meta", error ? theme.colors.danger : theme.colors.ink3)}>{message}</Text>
        ) : null}
      </View>
    </FieldContext.Provider>
  )
}
